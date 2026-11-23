import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { encodeAbiParameters, keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  DOWN,
  UP,
  computeCommitment,
  decodeOpening,
  decodeSealEnvelope,
  encodeOpening,
  encodeSealEnvelope,
  randomSalt,
  requireChainRef,
  verifyOpening,
  type Hex,
  type Opening,
} from '../src/index.ts';
import { SEAL_VECTORS_PATH, sealVectorsFile, type SealVector } from './gen-vectors.ts';

const hex = (n: number): Hex => `0x${randomBytes(n).toString('hex')}`;

const POC_TYPES = [
  { type: 'uint256' },
  { type: 'address' },
  { type: 'address' },
  { type: 'bytes32' },
  { type: 'address' },
  { type: 'uint8' },
  { type: 'bytes32' },
] as const;

function toOpening(v: SealVector): Opening {
  return {
    chainId: BigInt(v.chainId),
    contract: v.contract,
    publisher: v.publisher,
    callId: v.callId,
    feed: v.feed,
    direction: v.direction,
    salt: v.salt,
  };
}

function sampleOpening(): Opening {
  return {
    chainId: 84532n,
    contract: hex(20),
    publisher: hex(20),
    callId: hex(32),
    feed: hex(20),
    direction: UP,
    salt: randomSalt(),
  };
}

describe('seal format v1', () => {
  const file = readFileSync(SEAL_VECTORS_PATH, 'utf8');
  const vectors = (JSON.parse(file) as { vectors: SealVector[] }).vectors;

  it('committed vector file is up to date with the generator', () => {
    expect(file).toBe(sealVectorsFile());
  });

  it.each(vectors.map((v) => [v.name, v] as const))('matches known-answer vector %s', (_name, v) => {
    expect(computeCommitment(toOpening(v))).toBe(v.commitment);
    expect(verifyOpening(v.commitment, toOpening(v))).toBe(true);
  });

  it('is byte-identical to abi.encode of the Proof of Call layout for 500 random EVM inputs', () => {
    for (let i = 0; i < 500; i++) {
      const o: Opening = {
        chainId: BigInt(`0x${randomBytes(1 + (i % 32)).toString('hex')}`),
        contract: hex(20),
        publisher: hex(20),
        callId: hex(32),
        feed: hex(20),
        direction: i % 2 === 0 ? UP : DOWN,
        salt: hex(32),
      };
      const reference = keccak256(
        encodeAbiParameters(POC_TYPES, [o.chainId, o.contract, o.publisher, o.callId, o.feed, o.direction, o.salt]),
      );
      expect(computeCommitment(o)).toBe(reference);
    }
  });

  it('accepts upper-case hex and gives the same commitment', () => {
    const o = sampleOpening();
    const upper: Opening = { ...o, contract: `0x${o.contract.slice(2).toUpperCase()}` };
    expect(computeCommitment(upper)).toBe(computeCommitment(o));
  });

  it('changes when any field changes', () => {
    const o = sampleOpening();
    const base = computeCommitment(o);
    const variants: Opening[] = [
      { ...o, chainId: o.chainId + 1n },
      { ...o, contract: hex(20) },
      { ...o, publisher: hex(20) },
      { ...o, callId: hex(32) },
      { ...o, feed: hex(20) },
      { ...o, direction: DOWN },
      { ...o, salt: hex(32) },
    ];
    for (const v of variants) expect(computeCommitment(v)).not.toBe(base);
  });

  it('rejects a wrong opening and malformed fields', () => {
    const o = sampleOpening();
    const c = computeCommitment(o);
    expect(verifyOpening(c, { ...o, direction: DOWN })).toBe(false);
    expect(() => computeCommitment({ ...o, direction: 3 as unknown as typeof UP })).toThrow(/direction/);
    expect(() => computeCommitment({ ...o, salt: hex(31) })).toThrow(/salt/);
    expect(() => computeCommitment({ ...o, feed: hex(21) })).toThrow(/feed/);
    expect(() => computeCommitment({ ...o, chainId: -1n })).toThrow(/chainId/);
    expect(() => computeCommitment({ ...o, chainId: 1n << 256n })).toThrow(/chainId/);
    expect(() => verifyOpening('0x1234', o)).toThrow(/commitment/);
  });
});

describe('randomSalt', () => {
  it('returns 32 random bytes', () => {
    const a = randomSalt();
    const b = randomSalt();
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('fails when Web Crypto is missing', () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(() => randomSalt()).toThrow(/Web Crypto/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });
});

describe('seal envelope and opening codecs', () => {
  const o = sampleOpening();
  const envelope = {
    chain: 'eip155:84532' as const,
    chainId: o.chainId,
    contract: o.contract,
    publisher: o.publisher,
    callId: o.callId,
    commitment: computeCommitment(o),
  };

  it('round-trips the public envelope, which carries no feed, direction or salt', () => {
    const json = encodeSealEnvelope(envelope);
    expect(decodeSealEnvelope(json)).toEqual(envelope);
    const keys = Object.keys(JSON.parse(json) as object);
    expect(keys).not.toContain('feed');
    expect(keys).not.toContain('direction');
    expect(keys).not.toContain('salt');
    expect(JSON.parse(json)).toMatchObject({ type: 'refund-if-wrong-seal', version: 1 });
  });

  it('round-trips the private opening', () => {
    for (const direction of [UP, DOWN] as const) {
      const json = encodeOpening('eip155:84532', { ...o, direction });
      expect(decodeOpening(json)).toEqual({ chain: 'eip155:84532', opening: { ...o, direction } });
    }
  });

  it('rejects malformed documents', () => {
    const good = JSON.parse(encodeSealEnvelope(envelope)) as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>) => JSON.stringify({ ...good, ...patch });
    expect(() => decodeSealEnvelope('not json')).toThrow(/valid JSON/);
    expect(() => decodeSealEnvelope('[]')).toThrow(/object/);
    expect(() => decodeSealEnvelope(bad({ type: 'other' }))).toThrow(/type/);
    expect(() => decodeSealEnvelope(bad({ version: 2 }))).toThrow(/version/);
    expect(() => decodeSealEnvelope(bad({ extra: 1 }))).toThrow(/unknown field/);
    expect(() => decodeSealEnvelope(bad({ chainId: 84532 }))).toThrow(/chainId/);
    expect(() => decodeSealEnvelope(bad({ chainId: '0123' }))).toThrow(/chainId/);
    expect(() => decodeSealEnvelope(bad({ commitment: '0x12' }))).toThrow(/commitment/);
    expect(() => decodeSealEnvelope(bad({ chain: 'base' }))).toThrow(/CAIP-2/);
    const missing = { ...good };
    delete missing.callId;
    expect(() => decodeSealEnvelope(JSON.stringify(missing))).toThrow(/missing field/);
    const opening = JSON.parse(encodeOpening('eip155:84532', o)) as Record<string, unknown>;
    expect(() => decodeOpening(JSON.stringify({ ...opening, direction: 'sideways' }))).toThrow(/direction/);
    expect(() => decodeOpening(JSON.stringify({ ...opening, salt: '0x00' }))).toThrow(/salt/);
  });

  it('validates CAIP-2 chain references', () => {
    expect(requireChainRef('eip155:84532')).toBe('eip155:84532');
    expect(requireChainRef('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1')).toBe('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1');
    expect(() => requireChainRef('84532')).toThrow();
    expect(() => requireChainRef(42)).toThrow();
  });
});
