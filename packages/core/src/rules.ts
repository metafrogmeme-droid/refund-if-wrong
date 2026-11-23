import { UP, type Direction, type Outcome } from './types.ts';

/** Largest price the rules accept (as in Proof of Call), so the scoring arithmetic stays well inside 256 bits. */
export const INT128_MAX = (1n << 127n) - 1n;

/** One AggregatorV3-style price round. */
export interface PriceRound {
  roundId: bigint;
  answer: bigint;
  updatedAt: bigint;
  answeredInRound: bigint;
}

/** Inclusive sanity bounds for a feed's answer. */
export interface PriceBounds {
  min: bigint;
  max: bigint;
}

export const DEFAULT_BOUNDS: Readonly<PriceBounds> = Object.freeze({ min: 1n, max: INT128_MAX });

export type VoidReason = 'NonPositive' | 'Overflow' | 'StaleRound' | 'FutureTimestamp' | 'Stalled' | 'OutOfBounds';

/** A checked price: usable, or a reason the call must be VOID (and refunded). */
export type PriceCheck = { ok: true; price: bigint } | { ok: false; reason: VoidReason };

/**
 * Thrown for a malformed proof (a round before its reference time, a stall proof given too early). Malformed proofs
 * are rejected, never turned into VOID; otherwise anyone could void a call by passing a bad round.
 */
export class ProofError extends Error {
  override readonly name = 'ProofError';
}

/**
 * Checks the round proven to be the first at or after `referenceTime`.
 * Bad data or a round more than `maxGap` after the reference time gives VOID (fail closed).
 */
export function checkPrice(
  round: PriceRound,
  referenceTime: bigint,
  maxGap: bigint,
  now: bigint,
  bounds: PriceBounds = DEFAULT_BOUNDS,
): PriceCheck {
  if (round.updatedAt < referenceTime) throw new ProofError('round is older than its reference time');
  if (round.answer <= 0n) return { ok: false, reason: 'NonPositive' };
  if (round.answer > INT128_MAX) return { ok: false, reason: 'Overflow' };
  if (round.answeredInRound < round.roundId) return { ok: false, reason: 'StaleRound' };
  if (round.updatedAt > now) return { ok: false, reason: 'FutureTimestamp' };
  if (round.updatedAt - referenceTime > maxGap) return { ok: false, reason: 'Stalled' };
  if (round.answer < bounds.min || round.answer > bounds.max) return { ok: false, reason: 'OutOfBounds' };
  return { ok: true, price: round.answer };
}

/**
 * A stall proof: the feed's latest round is still older than the reference time, and more than `maxGap` has passed.
 * The feed stayed silent, so the call is VOID.
 */
export function checkStall(latestUpdatedAt: bigint, referenceTime: bigint, maxGap: bigint, now: bigint): PriceCheck {
  if (latestUpdatedAt >= referenceTime) throw new ProofError('feed has updated since the reference time: not a stall');
  if (now <= referenceTime + maxGap) throw new ProofError('stall proof given before maxGap has passed');
  return { ok: false, reason: 'Stalled' };
}

/** Integer-only scoring, identical to the contract: FLAT inside the band, then HIT or MISS by direction. */
export function score(
  direction: Direction,
  entry: bigint,
  exit: bigint,
  flatBandBps: bigint,
): Exclude<Outcome, 'VOID'> {
  if (entry <= 0n || exit <= 0n) throw new RangeError('prices must be positive');
  const diff = exit > entry ? exit - entry : entry - exit;
  if (diff * 10_000n <= entry * flatBandBps) return 'FLAT';
  const wentUp = exit > entry;
  return (direction === UP) === wentUp ? 'HIT' : 'MISS';
}

/** VOID if either price is unusable; otherwise the score. */
export function scoreCall(direction: Direction, entry: PriceCheck, exit: PriceCheck, flatBandBps: bigint): Outcome {
  if (!entry.ok || !exit.ok) return 'VOID';
  return score(direction, entry.price, exit.price, flatBandBps);
}

export type Payee = 'seller' | 'buyer';

/** Who a FLAT call pays. Open question 9; the proposal is to refund the buyer. */
export interface PayoutPolicy {
  flat: Payee;
}

export const DEFAULT_PAYOUT_POLICY: Readonly<PayoutPolicy> = Object.freeze({ flat: 'buyer' });

/** HIT pays the seller; MISS and VOID always refund the buyer (fail closed); FLAT follows the policy. */
export function payout(outcome: Outcome, policy: PayoutPolicy = DEFAULT_PAYOUT_POLICY): Payee {
  switch (outcome) {
    case 'HIT':
      return 'seller';
    case 'FLAT':
      return policy.flat;
    case 'MISS':
    case 'VOID':
      return 'buyer';
  }
}
