import { bytesToHex as nobleBytesToHex, concatBytes, hexToBytes as nobleHexToBytes } from '@noble/hashes/utils.js';

/** A 0x-prefixed hex string. */
export type Hex = `0x${string}`;

const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UINT256_LIMIT = 1n << 256n;

export { concatBytes };

export function isHex(value: unknown): value is Hex {
  return typeof value === 'string' && HEX.test(value);
}

export function hexToBytes(value: string, label = 'value'): Uint8Array {
  if (!isHex(value)) throw new Error(`${label}: expected 0x-prefixed hex with an even number of digits`);
  return nobleHexToBytes(value.slice(2));
}

/** Lowercase 0x-prefixed hex. */
export function bytesToHex(bytes: Uint8Array): Hex {
  return `0x${nobleBytesToHex(bytes)}`;
}

/** A 32-byte value (call id, salt, commitment, 32-byte chain id), normalised to lowercase. */
export function requireBytes32(value: unknown, label: string): Hex {
  if (typeof value !== 'string' || !BYTES32.test(value))
    throw new Error(`${label}: expected 32 bytes as 0x + 64 hex digits`);
  return value.toLowerCase() as Hex;
}

/** A 20-byte EVM address, normalised to lowercase. No checksum is required or checked. */
export function requireAddress(value: unknown, label: string): Hex {
  if (typeof value !== 'string' || !ADDRESS.test(value))
    throw new Error(`${label}: expected an address as 0x + 40 hex digits`);
  return value.toLowerCase() as Hex;
}

/**
 * An account, contract or asset identifier on any chain: a 20-byte EVM address or a 32-byte id (e.g. a Solana or
 * NEAR key, or a bytes32 asset id). Normalised to lowercase.
 */
export function requireId(value: unknown, label: string): Hex {
  if (typeof value === 'string' && (ADDRESS.test(value) || BYTES32.test(value))) return value.toLowerCase() as Hex;
  throw new Error(`${label}: expected a 20-byte address or a 32-byte id`);
}

/** One 32-byte big-endian ABI word for an unsigned integer, as `abi.encode(uint256)` writes it. */
export function uintWord(value: bigint, label: string): Uint8Array {
  if (value < 0n || value >= UINT256_LIMIT) throw new Error(`${label}: out of uint256 range`);
  const word = new Uint8Array(32);
  let rest = value;
  for (let i = 31; i >= 0 && rest > 0n; i--) {
    word[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return word;
}

/**
 * One 32-byte ABI word for an identifier. A 20-byte address is left-padded with zeros, exactly like
 * `abi.encode(address)`; a 32-byte id is used as is.
 */
export function idWord(value: Hex, label: string): Uint8Array {
  const bytes = hexToBytes(requireId(value, label), label);
  if (bytes.length === 32) return bytes;
  const word = new Uint8Array(32);
  word.set(bytes, 12);
  return word;
}

export function bytes32Word(value: Hex, label: string): Uint8Array {
  return hexToBytes(requireBytes32(value, label), label);
}

/** Constant-time-style equality for two byte strings of public data (commitments). */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
