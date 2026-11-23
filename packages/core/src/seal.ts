import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  bytes32Word,
  bytesToHex,
  concatBytes,
  equalBytes,
  hexToBytes,
  idWord,
  requireBytes32,
  requireId,
  uintWord,
  type Hex,
} from './bytes.ts';
import { DOWN, UP, type ChainRef, type Direction, type Opening } from './types.ts';

export const SEAL_TYPE = 'refund-if-wrong-seal';
export const OPENING_TYPE = 'refund-if-wrong-opening';
export const SEAL_VERSION = 1;

/**
 * Seal format v1.
 *
 * commitment = keccak256(word(chainId) ‖ word(contract) ‖ word(publisher) ‖ callId ‖ word(feed) ‖ word(direction) ‖ salt)
 *
 * Every field is one 32-byte ABI word in Proof of Call's field order. For EVM values (20-byte addresses, left-padded)
 * the bytes are identical to `abi.encode(uint256, address, address, bytes32, address, uint8, bytes32)`, so a seal can
 * be checked with Proof of Call's `computeCommitment`. 32-byte ids from non-EVM chains fit the same layout.
 */
export function computeCommitment(opening: Opening): Hex {
  const encoded = concatBytes(
    uintWord(opening.chainId, 'chainId'),
    idWord(opening.contract, 'contract'),
    idWord(opening.publisher, 'publisher'),
    bytes32Word(opening.callId, 'callId'),
    idWord(opening.feed, 'feed'),
    uintWord(BigInt(requireDirection(opening.direction)), 'direction'),
    bytes32Word(opening.salt, 'salt'),
  );
  return bytesToHex(keccak_256(encoded));
}

/** True if the opening hashes to the commitment. */
export function verifyOpening(commitment: Hex, opening: Opening): boolean {
  const expected = hexToBytes(requireBytes32(commitment, 'commitment'), 'commitment');
  return equalBytes(hexToBytes(computeCommitment(opening)), expected);
}

export function requireDirection(value: unknown): Direction {
  if (value === UP || value === DOWN) return value;
  throw new Error('direction: expected 1 (UP) or 2 (DOWN)');
}

interface WebCrypto {
  getRandomValues(array: Uint8Array): Uint8Array;
}

/** 32 bytes from the platform CSPRNG (Web Crypto, in browsers and Node). Never derive a salt from anything else. */
export function randomSalt(): Hex {
  const webCrypto = (globalThis as { crypto?: Partial<WebCrypto> }).crypto;
  if (typeof webCrypto?.getRandomValues !== 'function') throw new Error('Web Crypto getRandomValues is not available');
  const bytes = new Uint8Array(32);
  webCrypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** Public part of a sealed call: safe to publish and to hand to the buyer before reveal. */
export interface SealEnvelope {
  chain: ChainRef;
  chainId: bigint;
  contract: Hex;
  publisher: Hex;
  callId: Hex;
  commitment: Hex;
}

export function encodeSealEnvelope(envelope: SealEnvelope): string {
  return JSON.stringify({
    type: SEAL_TYPE,
    version: SEAL_VERSION,
    chain: requireChainRef(envelope.chain),
    chainId: envelope.chainId.toString(),
    contract: requireId(envelope.contract, 'contract'),
    publisher: requireId(envelope.publisher, 'publisher'),
    callId: requireBytes32(envelope.callId, 'callId'),
    commitment: requireBytes32(envelope.commitment, 'commitment'),
  });
}

export function decodeSealEnvelope(json: string): SealEnvelope {
  const obj = parseStrict(json, SEAL_TYPE, ['chain', 'chainId', 'contract', 'publisher', 'callId', 'commitment']);
  return {
    chain: requireChainRef(obj.chain),
    chainId: requireDecimal(obj.chainId, 'chainId'),
    contract: requireId(obj.contract, 'contract'),
    publisher: requireId(obj.publisher, 'publisher'),
    callId: requireBytes32(obj.callId, 'callId'),
    commitment: requireBytes32(obj.commitment, 'commitment'),
  };
}

/** The private opening file. Keep it out of logs and API responses until reveal. */
export function encodeOpening(chain: ChainRef, opening: Opening): string {
  return JSON.stringify({
    type: OPENING_TYPE,
    version: SEAL_VERSION,
    chain: requireChainRef(chain),
    chainId: opening.chainId.toString(),
    contract: requireId(opening.contract, 'contract'),
    publisher: requireId(opening.publisher, 'publisher'),
    callId: requireBytes32(opening.callId, 'callId'),
    feed: requireId(opening.feed, 'feed'),
    direction: requireDirection(opening.direction) === UP ? 'up' : 'down',
    salt: requireBytes32(opening.salt, 'salt'),
  });
}

export function decodeOpening(json: string): { chain: ChainRef; opening: Opening } {
  const obj = parseStrict(json, OPENING_TYPE, [
    'chain',
    'chainId',
    'contract',
    'publisher',
    'callId',
    'feed',
    'direction',
    'salt',
  ]);
  if (obj.direction !== 'up' && obj.direction !== 'down') throw new Error('direction: expected "up" or "down"');
  return {
    chain: requireChainRef(obj.chain),
    opening: {
      chainId: requireDecimal(obj.chainId, 'chainId'),
      contract: requireId(obj.contract, 'contract'),
      publisher: requireId(obj.publisher, 'publisher'),
      callId: requireBytes32(obj.callId, 'callId'),
      feed: requireId(obj.feed, 'feed'),
      direction: obj.direction === 'up' ? UP : DOWN,
      salt: requireBytes32(obj.salt, 'salt'),
    },
  };
}

const CHAIN_REF = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;

export function requireChainRef(value: unknown): ChainRef {
  if (typeof value !== 'string' || !CHAIN_REF.test(value))
    throw new Error('chain: expected a CAIP-2 id like eip155:84532');
  return value as ChainRef;
}

function requireDecimal(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(value))
    throw new Error(`${label}: expected a decimal string`);
  return BigInt(value);
}

/** Parses a versioned JSON object and rejects unknown, missing or mistyped header fields. */
function parseStrict(json: string, type: string, fields: readonly string[]): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(`${type}: not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`${type}: expected an object`);
  const obj = parsed as Record<string, unknown>;
  if (obj.type !== type) throw new Error(`${type}: wrong type field`);
  if (obj.version !== SEAL_VERSION) throw new Error(`${type}: unsupported version`);
  const allowed = new Set(['type', 'version', ...fields]);
  for (const key of Object.keys(obj)) if (!allowed.has(key)) throw new Error(`${type}: unknown field "${key}"`);
  for (const key of fields) if (!(key in obj)) throw new Error(`${type}: missing field "${key}"`);
  return obj;
}
