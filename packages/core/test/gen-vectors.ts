/**
 * Known-answer vectors for seal format v1 and the call id, computed with viem's ABI encoder (an implementation
 * independent of packages/core). The escrow contract's forge tests read the same files in M2.
 *
 * Regenerate: pnpm vectors   (the vectors test fails if the committed files are out of date)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, keccak256, stringToHex, type Hex } from 'viem';
import { DEFAULT_TERMS, TERMS_BOUNDS } from '../src/terms.ts';

const SEAL_EVM_TYPES = [
  { type: 'uint256' },
  { type: 'address' },
  { type: 'address' },
  { type: 'bytes32' },
  { type: 'address' },
  { type: 'uint8' },
  { type: 'bytes32' },
] as const;

const SEAL_ID32_TYPES = [
  { type: 'uint256' },
  { type: 'bytes32' },
  { type: 'bytes32' },
  { type: 'bytes32' },
  { type: 'bytes32' },
  { type: 'uint8' },
  { type: 'bytes32' },
] as const;

const CALLID_TYPES = [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }] as const;

/** Deterministic test bytes: keccak256 of a label. Not secret, never used as a real salt. */
function det(label: string): Hex {
  return keccak256(stringToHex(label));
}

function detAddress(label: string): Hex {
  return `0x${det(label).slice(26)}`;
}

export interface SealVector {
  name: string;
  chainId: string;
  contract: Hex;
  publisher: Hex;
  callId: Hex;
  feed: Hex;
  direction: 1 | 2;
  salt: Hex;
  commitment: Hex;
}

export interface CallIdVector {
  name: string;
  chainId: string;
  escrow: Hex;
  buyer: Hex;
  quoteId: Hex;
  callId: Hex;
}

export function buildSealVectors(): SealVector[] {
  const out: SealVector[] = [];
  const chains = [84532n, 1983n, 421614n, 1n];
  for (let i = 0; i < 8; i++) {
    const chainId = chains[i % chains.length] ?? 84532n;
    const contract = detAddress(`contract-${i}`);
    const publisher = detAddress(`publisher-${i}`);
    const callId = det(`callId-${i}`);
    const feed = detAddress(`feed-${i}`);
    const direction = i % 2 === 0 ? 1 : 2;
    const salt = det(`salt-${i}`);
    const commitment = keccak256(
      encodeAbiParameters(SEAL_EVM_TYPES, [chainId, contract, publisher, callId, feed, direction, salt]),
    );
    out.push({
      name: `evm-${i}`,
      chainId: chainId.toString(),
      contract,
      publisher,
      callId,
      feed,
      direction,
      salt,
      commitment,
    });
  }
  // Edge values: zero addresses and ids, max chain id.
  const zero32: Hex = `0x${'00'.repeat(32)}`;
  const zero20: Hex = `0x${'00'.repeat(20)}`;
  const maxChain = (1n << 256n) - 1n;
  out.push({
    name: 'evm-edge-zero',
    chainId: maxChain.toString(),
    contract: zero20,
    publisher: zero20,
    callId: zero32,
    feed: zero20,
    direction: 2,
    salt: zero32,
    commitment: keccak256(encodeAbiParameters(SEAL_EVM_TYPES, [maxChain, zero20, zero20, zero32, zero20, 2, zero32])),
  });
  // A non-EVM style call: 32-byte ids for contract, publisher and feed.
  const id32 = { contract: det('program-x'), publisher: det('seller-key-x'), feed: det('asset-x') };
  out.push({
    name: 'id32-0',
    chainId: '900001',
    ...id32,
    callId: det('callId-x'),
    direction: 1,
    salt: det('salt-x'),
    commitment: keccak256(
      encodeAbiParameters(SEAL_ID32_TYPES, [
        900001n,
        id32.contract,
        id32.publisher,
        det('callId-x'),
        id32.feed,
        1,
        det('salt-x'),
      ]),
    ),
  });
  return out;
}

export function buildCallIdVectors(): CallIdVector[] {
  const out: CallIdVector[] = [];
  for (let i = 0; i < 6; i++) {
    const chainId = i % 2 === 0 ? 84532n : 1983n;
    const escrow = detAddress(`escrow-${i}`);
    const buyer = detAddress(`buyer-${i}`);
    const quoteId = det(`quote-${i}`);
    out.push({
      name: `callid-${i}`,
      chainId: chainId.toString(),
      escrow,
      buyer,
      quoteId,
      callId: keccak256(encodeAbiParameters(CALLID_TYPES, [chainId, escrow, buyer, quoteId])),
    });
  }
  return out;
}

export function sealVectorsFile(): string {
  return `${JSON.stringify(
    {
      description:
        'Seal format v1 known-answer vectors. commitment = keccak256(abi.encode(uint256 chainId, contract, publisher, bytes32 callId, feed, uint8 direction, bytes32 salt)); EVM ids are addresses, id32 vectors use bytes32 ids. Generated with viem by packages/core/test/gen-vectors.ts. Test data only.',
      vectors: buildSealVectors(),
    },
    null,
    2,
  )}\n`;
}

export function callIdVectorsFile(): string {
  return `${JSON.stringify(
    {
      description:
        'Call id known-answer vectors. callId = keccak256(abi.encode(uint256 chainId, address escrow, address buyer, bytes32 quoteId)). Generated with viem by packages/core/test/gen-vectors.ts. Test data only.',
      vectors: buildCallIdVectors(),
    },
    null,
    2,
  )}\n`;
}

/** The core's default terms and bounds, so the escrow contract's constants can be checked against them. */
export function termsVectorsFile(): string {
  const num = (v: bigint) => Number(v);
  const defaults = Object.fromEntries(Object.entries(DEFAULT_TERMS).map(([k, v]) => [k, num(v)]));
  const bounds = Object.fromEntries(
    Object.entries(TERMS_BOUNDS).map(([k, b]) => [k, { min: num(b.min), max: num(b.max) }]),
  );
  return `${JSON.stringify(
    {
      description:
        'Call terms v1: the defaults and inclusive bounds from packages/core/src/terms.ts (seconds; amounts in 6-decimal test USDC base units). The escrow contract must enforce the same bounds. Generated by packages/core/test/gen-vectors.ts.',
      defaults,
      bounds,
    },
    null,
    2,
  )}\n`;
}

export const SEAL_VECTORS_PATH = fileURLToPath(new URL('./vectors/seal-v1.json', import.meta.url));
export const CALLID_VECTORS_PATH = fileURLToPath(new URL('./vectors/callid-v1.json', import.meta.url));
export const TERMS_VECTORS_PATH = fileURLToPath(new URL('./vectors/terms-v1.json', import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(SEAL_VECTORS_PATH, sealVectorsFile());
  writeFileSync(CALLID_VECTORS_PATH, callIdVectorsFile());
  writeFileSync(TERMS_VECTORS_PATH, termsVectorsFile());
  console.log(`wrote ${SEAL_VECTORS_PATH}\nwrote ${CALLID_VECTORS_PATH}\nwrote ${TERMS_VECTORS_PATH}`);
}
