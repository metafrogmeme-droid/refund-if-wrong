import { readFileSync } from 'node:fs';
import { DEFAULT_TERMS, type CallTerms, type Hex } from '@riw/core';
import { concat, domainSeparator, encodeAbiParameters, hashTypedData, keccak256, toBytes } from 'viem';
import { describe, expect, it } from 'vitest';
import { BASE_SEPOLIA_USDC, BASE_SEPOLIA_USDC_DOMAIN } from '../src/chains.ts';
import {
  RECEIVE_WITH_AUTHORIZATION_TYPES,
  quoteDigest,
  quoteTypedData,
  receiveAuthorizationTypedData,
  splitSignature,
} from '../src/typedData.ts';

const QUOTE_ID: Hex = `0x${'11'.repeat(32)}`;
const NONCE: Hex = `0x${'42'.repeat(32)}`;

interface QuoteVectors {
  domain: { chainId: string; verifyingContract: Hex };
  vectors: {
    name: string;
    buyer: Hex;
    quoteId: Hex;
    expiry: string;
    terms: Record<keyof CallTerms, string>;
    digest: Hex;
  }[];
}

const vectors = JSON.parse(
  readFileSync(new URL('../../core/test/vectors/quote-eip712-v1.json', import.meta.url), 'utf8'),
) as QuoteVectors;

const terms = (t: Record<keyof CallTerms, string>): CallTerms => ({
  amount: BigInt(t.amount),
  horizon: BigInt(t.horizon),
  sealWindow: BigInt(t.sealWindow),
  maxGap: BigInt(t.maxGap),
  revealWindow: BigInt(t.revealWindow),
  settleWindow: BigInt(t.settleWindow),
  flatBandBps: BigInt(t.flatBandBps),
});

describe('quote typed data', () => {
  it('matches every EIP-712 quote vector that the escrow contract tests also check', () => {
    expect(vectors.vectors.length).toBeGreaterThan(0);
    for (const v of vectors.vectors) {
      const digest = quoteDigest(Number(vectors.domain.chainId), vectors.domain.verifyingContract, {
        buyer: v.buyer,
        quoteId: v.quoteId,
        expiry: BigInt(v.expiry),
        terms: terms(v.terms),
      });
      expect(digest, v.name).toBe(v.digest);
    }
  });

  it('refuses terms outside the core bounds and expiries beyond uint64', () => {
    const quote = {
      buyer: '0x00000000000000000000000000000000000000bb' as Hex,
      quoteId: QUOTE_ID,
      expiry: 1n,
      terms: DEFAULT_TERMS,
    };
    expect(() => quoteTypedData(84532, '0x00000000000000000000000000000000000000e5', quote)).not.toThrow();
    expect(() =>
      quoteTypedData(84532, '0x00000000000000000000000000000000000000e5', {
        ...quote,
        terms: { ...DEFAULT_TERMS, horizon: 1n },
      }),
    ).toThrow(/horizon/);
    expect(() =>
      quoteTypedData(84532, '0x00000000000000000000000000000000000000e5', { ...quote, expiry: 1n << 64n }),
    ).toThrow(/uint64/);
  });
});

describe('EIP-3009 receiveWithAuthorization typed data', () => {
  it('hashes exactly as the EIP-3009 specification encodes it (computed independently here)', () => {
    const m = {
      tokenName: 'USDC',
      tokenVersion: '2',
      chainId: 84532,
      token: BASE_SEPOLIA_USDC,
      from: '0x00000000000000000000000000000000000000bb' as Hex,
      to: '0x00000000000000000000000000000000000000e5' as Hex,
      value: 1_000_000n,
      validAfter: 0n,
      validBefore: 2_000_000_000n,
      nonce: NONCE,
    };
    const typeHash = keccak256(
      toBytes(
        'ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)',
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'address' },
          { type: 'address' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'bytes32' },
        ],
        [typeHash, m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce],
      ),
    );
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
        [
          keccak256(toBytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),
          keccak256(toBytes('USDC')),
          keccak256(toBytes('2')),
          84532n,
          m.token,
        ],
      ),
    );
    const expected = keccak256(concat(['0x1901', domainSeparator, structHash]));
    expect(hashTypedData(receiveAuthorizationTypedData(m))).toBe(expected);
  });
});

describe('Base Sepolia test USDC, as recorded from the chain', () => {
  // Read with eth_call only, on 25 Nov 2026 at block 63430788 (docs/DEPLOY.md, step 0). Nothing was signed or sent.
  const RECORDED_DOMAIN_SEPARATOR = '0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818';
  const RECORDED_RECEIVE_TYPEHASH = '0xd099cc98ef71107a616c4f0f941f04c322d8e254fe26b3c6668db87aae413de8';

  it('the adapter builds the domain whose separator the token reports', () => {
    const domain = {
      name: BASE_SEPOLIA_USDC_DOMAIN.name,
      version: BASE_SEPOLIA_USDC_DOMAIN.version,
      chainId: 84532,
      verifyingContract: BASE_SEPOLIA_USDC,
    };
    expect(domainSeparator({ domain })).toBe(RECORDED_DOMAIN_SEPARATOR);
  });

  it("the adapter's ReceiveWithAuthorization type hashes to the token's type hash", () => {
    const fields = RECEIVE_WITH_AUTHORIZATION_TYPES.ReceiveWithAuthorization;
    const encoded = `ReceiveWithAuthorization(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
    expect(keccak256(toBytes(encoded))).toBe(RECORDED_RECEIVE_TYPEHASH);
  });
});

describe('splitSignature', () => {
  const r: Hex = `0x${'12'.repeat(32)}`;
  const s: Hex = `0x${'34'.repeat(32)}`;

  it('keeps v = 27 or 28', () => {
    expect(splitSignature(`${r}${s.slice(2)}1b`)).toEqual({ r, s, v: 27 });
    expect(splitSignature(`${r}${s.slice(2)}1c`)).toEqual({ r, s, v: 28 });
  });

  it('turns a y-parity byte (0 or 1) into v = 27 or 28', () => {
    expect(splitSignature(`${r}${s.slice(2)}00`)).toEqual({ r, s, v: 27 });
    expect(splitSignature(`${r}${s.slice(2)}01`)).toEqual({ r, s, v: 28 });
  });
});
