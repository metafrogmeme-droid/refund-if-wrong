/**
 * Known-answer vectors for seal format v1 and the call id, computed with viem's ABI encoder (an implementation
 * independent of packages/core). The escrow contract's forge tests read the same files in M2.
 *
 * Regenerate: pnpm vectors   (the vectors test fails if the committed files are out of date)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, hashTypedData, keccak256, stringToHex, type Hex } from 'viem';
import { DOWN, UP } from '../src/types.ts';
import { INT128_MAX, ProofError, checkPrice, score, type PriceRound } from '../src/rules.ts';
import { DEFAULT_TERMS, TERMS_BOUNDS } from '../src/terms.ts';
import type { CallTerms } from '../src/types.ts';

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

/** EIP-712 types of the escrow's quote (EVM only). The Base adapter (M4) signs with exactly these. */
export const QUOTE_EIP712_TYPES = {
  Quote: [
    { name: 'buyer', type: 'address' },
    { name: 'quoteId', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
    { name: 'terms', type: 'Terms' },
  ],
  Terms: [
    { name: 'amount', type: 'uint128' },
    { name: 'horizon', type: 'uint32' },
    { name: 'sealWindow', type: 'uint32' },
    { name: 'maxGap', type: 'uint32' },
    { name: 'revealWindow', type: 'uint32' },
    { name: 'settleWindow', type: 'uint32' },
    { name: 'flatBandBps', type: 'uint16' },
  ],
} as const;

/** EIP-712 quote digests computed with viem, checked against the escrow contract's quoteDigest. No keys involved. */
export function quoteVectorsFile(): string {
  const domain = {
    name: 'RefundIfWrongEscrow',
    version: '1',
    chainId: 84532,
    verifyingContract: detAddress('quote-escrow'),
  } as const;
  const pick = (side: 'min' | 'max'): CallTerms => ({
    amount: TERMS_BOUNDS.amount[side],
    horizon: TERMS_BOUNDS.horizon[side],
    sealWindow: TERMS_BOUNDS.sealWindow[side],
    maxGap: TERMS_BOUNDS.maxGap[side],
    revealWindow: TERMS_BOUNDS.revealWindow[side],
    settleWindow: TERMS_BOUNDS.settleWindow[side],
    flatBandBps: TERMS_BOUNDS.flatBandBps[side],
  });
  const cases: { name: string; buyer: Hex; quoteId: Hex; expiry: bigint; terms: CallTerms }[] = [
    {
      name: 'default-terms',
      buyer: detAddress('quote-buyer-0'),
      quoteId: det('quote-id-0'),
      expiry: 2_000_000_000n,
      terms: DEFAULT_TERMS,
    },
    {
      name: 'min-bounds',
      buyer: detAddress('quote-buyer-1'),
      quoteId: det('quote-id-1'),
      expiry: 1n,
      terms: pick('min'),
    },
    {
      name: 'max-bounds',
      buyer: detAddress('quote-buyer-2'),
      quoteId: det('quote-id-2'),
      expiry: (1n << 64n) - 1n,
      terms: pick('max'),
    },
  ];
  const vectors = cases.map((c) => {
    const t = c.terms;
    const digest = hashTypedData({
      domain,
      types: QUOTE_EIP712_TYPES,
      primaryType: 'Quote',
      message: {
        buyer: c.buyer,
        quoteId: c.quoteId,
        expiry: c.expiry,
        terms: {
          amount: t.amount,
          horizon: Number(t.horizon),
          sealWindow: Number(t.sealWindow),
          maxGap: Number(t.maxGap),
          revealWindow: Number(t.revealWindow),
          settleWindow: Number(t.settleWindow),
          flatBandBps: Number(t.flatBandBps),
        },
      },
    });
    const str = (v: bigint) => v.toString();
    return {
      name: c.name,
      buyer: c.buyer,
      quoteId: c.quoteId,
      expiry: str(c.expiry),
      terms: {
        amount: str(t.amount),
        horizon: str(t.horizon),
        sealWindow: str(t.sealWindow),
        maxGap: str(t.maxGap),
        revealWindow: str(t.revealWindow),
        settleWindow: str(t.settleWindow),
        flatBandBps: str(t.flatBandBps),
      },
      digest,
    };
  });
  return `${JSON.stringify(
    {
      description:
        'EIP-712 quote digests (EVM only): domain RefundIfWrongEscrow / 1, primary type Quote(address buyer,bytes32 quoteId,uint64 expiry,Terms terms) with Terms(uint128 amount,uint32 horizon,uint32 sealWindow,uint32 maxGap,uint32 revealWindow,uint32 settleWindow,uint16 flatBandBps). Computed with viem hashTypedData by packages/core/test/gen-vectors.ts; the escrow contract tests check quoteDigest against them. Test data only, no keys.',
      domain: { ...domain, chainId: String(domain.chainId) },
      vectors,
    },
    null,
    2,
  )}\n`;
}

/**
 * Rules vectors: outcomes computed by packages/core (the specification). The escrow contract's score and checkPrice
 * must return the same for every case, including every flat-band and deadline boundary.
 */
export function rulesVectorsFile(): string {
  const str = (v: bigint) => v.toString();
  const scoreCases: {
    name: string;
    direction: 1 | 2;
    entry: string;
    exit: string;
    flatBandBps: string;
    outcome: string;
  }[] = [];
  const entries = [1n, 10_000n, 100_00000000n, 123_456_789n, INT128_MAX];
  const bands = [0n, 10n, 1000n];
  for (const entry of entries) {
    for (const band of bands) {
      const t = (entry * band) / 10_000n; // largest move that still counts as FLAT
      const exits = [entry - t - 1n, entry - t, entry, entry + t, entry + t + 1n].filter(
        (x) => x > 0n && x <= INT128_MAX,
      );
      for (const exit of [...new Set(exits)]) {
        for (const direction of [UP, DOWN] as const) {
          scoreCases.push({
            name: `e${entry}-b${band}-x${exit}-${direction === UP ? 'up' : 'down'}`,
            direction,
            entry: str(entry),
            exit: str(exit),
            flatBandBps: str(band),
            outcome: score(direction, entry, exit, band),
          });
        }
      }
    }
  }

  const ref = 1_000n;
  const maxGap = 3_600n;
  const now = 10_000n;
  const base: PriceRound = { roundId: 7n, answer: 100_00000000n, updatedAt: ref + 60n, answeredInRound: 7n };
  const wide = { min: 1n, max: INT128_MAX };
  const narrow = { min: 10n, max: 20n };
  const priceInputs: { name: string; round: PriceRound; bounds: { min: bigint; max: bigint } }[] = [
    { name: 'good', round: base, bounds: wide },
    { name: 'at-reference', round: { ...base, updatedAt: ref }, bounds: wide },
    { name: 'at-max-gap', round: { ...base, updatedAt: ref + maxGap }, bounds: wide },
    { name: 'past-max-gap', round: { ...base, updatedAt: ref + maxGap + 1n }, bounds: wide },
    { name: 'at-now', round: { ...base, updatedAt: now }, bounds: { min: 1n, max: INT128_MAX } },
    { name: 'future', round: { ...base, updatedAt: now + 1n }, bounds: wide },
    { name: 'before-reference', round: { ...base, updatedAt: ref - 1n }, bounds: wide },
    { name: 'zero', round: { ...base, answer: 0n }, bounds: wide },
    { name: 'negative', round: { ...base, answer: -5n }, bounds: wide },
    { name: 'int128-max', round: { ...base, answer: INT128_MAX }, bounds: wide },
    { name: 'over-int128', round: { ...base, answer: INT128_MAX + 1n }, bounds: wide },
    { name: 'stale-round', round: { ...base, answeredInRound: 6n }, bounds: wide },
    { name: 'zero-and-stale', round: { ...base, answer: 0n, answeredInRound: 6n }, bounds: wide },
    { name: 'stale-and-future', round: { ...base, answeredInRound: 6n, updatedAt: now + 1n }, bounds: wide },
    { name: 'at-min', round: { ...base, answer: 10n }, bounds: narrow },
    { name: 'at-max', round: { ...base, answer: 20n }, bounds: narrow },
    { name: 'below-min', round: { ...base, answer: 9n }, bounds: narrow },
    { name: 'above-max', round: { ...base, answer: 21n }, bounds: narrow },
    { name: 'stalled-and-out-of-bounds', round: { ...base, answer: 9n, updatedAt: ref + maxGap + 1n }, bounds: narrow },
  ];
  const priceCases = priceInputs.map(({ name, round, bounds }) => {
    let expected: string;
    let price = '0';
    try {
      const c = checkPrice(round, ref, maxGap, now, bounds);
      expected = c.ok ? 'OK' : c.reason;
      if (c.ok) price = str(c.price);
    } catch (err) {
      if (!(err instanceof ProofError)) throw err;
      expected = 'ProofError';
    }
    return {
      name,
      round: {
        roundId: str(round.roundId),
        answer: str(round.answer),
        updatedAt: str(round.updatedAt),
        answeredInRound: str(round.answeredInRound),
      },
      referenceTime: str(ref),
      maxGap: str(maxGap),
      now: str(now),
      minAnswer: str(bounds.min),
      maxAnswer: str(bounds.max),
      expected,
      price,
    };
  });

  return `${JSON.stringify(
    {
      description:
        'Rules v1: score (FLAT if |exit-entry|*10000 <= entry*flatBandBps, then HIT or MISS by direction) and checkPrice (ProofError if updatedAt < referenceTime; then NonPositive, Overflow, StaleRound, FutureTimestamp, Stalled, OutOfBounds, in that order) as computed by packages/core. Generated by packages/core/test/gen-vectors.ts; the escrow contract tests must agree.',
      score: scoreCases,
      price: priceCases,
    },
    null,
    2,
  )}\n`;
}

export const SEAL_VECTORS_PATH = fileURLToPath(new URL('./vectors/seal-v1.json', import.meta.url));
export const CALLID_VECTORS_PATH = fileURLToPath(new URL('./vectors/callid-v1.json', import.meta.url));
export const TERMS_VECTORS_PATH = fileURLToPath(new URL('./vectors/terms-v1.json', import.meta.url));
export const QUOTE_VECTORS_PATH = fileURLToPath(new URL('./vectors/quote-eip712-v1.json', import.meta.url));
export const RULES_VECTORS_PATH = fileURLToPath(new URL('./vectors/rules-v1.json', import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(SEAL_VECTORS_PATH, sealVectorsFile());
  writeFileSync(CALLID_VECTORS_PATH, callIdVectorsFile());
  writeFileSync(TERMS_VECTORS_PATH, termsVectorsFile());
  writeFileSync(QUOTE_VECTORS_PATH, quoteVectorsFile());
  writeFileSync(RULES_VECTORS_PATH, rulesVectorsFile());
  console.log(
    `wrote ${SEAL_VECTORS_PATH}\nwrote ${CALLID_VECTORS_PATH}\nwrote ${TERMS_VECTORS_PATH}\nwrote ${QUOTE_VECTORS_PATH}\nwrote ${RULES_VECTORS_PATH}`,
  );
}
