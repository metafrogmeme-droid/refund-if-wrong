import { type PriceBounds, type PriceCheck, type PriceRound, type RoundProof, checkPrice, checkStall } from '@riw/core';

/** Reads one AggregatorV3-style feed. The viem implementation is `feedReader` in adapter.ts. */
export interface FeedReader {
  /** The latest round, or null if the feed has no rounds yet. */
  latestRound(): Promise<PriceRound | null>;
  round(roundId: bigint): Promise<PriceRound>;
}

/** Why a price cannot be proven at all. The call is then refunded once `settleBy` passes. */
export type Unprovable =
  | 'NoRounds' // the feed has never reported, so not even a stall proof exists
  | 'PhaseBoundary'; // the first round after the reference time opens a new aggregator phase (see below)

export type ProofResult =
  | {
      status: 'ready';
      proof: RoundProof;
      /** The proven round (for a stall proof: the latest round, older than the reference time). */
      round: PriceRound;
      /** The core's verdict on it: a usable price, or the VOID reason the contract will record. */
      check: PriceCheck;
    }
  | {
      /** No round at or after the reference time yet, and a stall proof is not allowed yet. */
      status: 'wait';
      /** The first time a stall proof becomes valid, unless the feed reports first. */
      stallProofFrom: bigint;
    }
  | { status: 'unprovable'; reason: Unprovable };

const PHASE_SHIFT = 64n;

/**
 * Finds the proof `settle` needs for one reference time (the seal time for entry, the target time for exit), and
 * previews it with the core's rules, which the contract applies identically.
 *
 * - If a round at or after `referenceTime` exists, the proof names the first one. Rounds are searched by binary search,
 *   which assumes `updatedAt` never decreases between rounds. MockPriceFeed guarantees that; Chainlink feeds do within
 *   a phase. A feed that breaks it makes the contract reject the proof (`NotFirstRound`), never pick a wrong price.
 * - If the feed has been silent since `referenceTime` and `now > referenceTime + maxGap`, it is a stall proof (VOID).
 * - Chainlink proxies number rounds `phaseId << 64 | n`. The contract proves a round by reading `roundId - 1`, so the
 *   first round of a later phase cannot be proven (`PhaseBoundary`). MockPriceFeed has one phase, starting at 1.
 *
 * @param now Use the chain's latest block timestamp, not the local clock: the contract checks `block.timestamp`.
 */
export async function findRoundProof(
  reader: FeedReader,
  referenceTime: bigint,
  maxGap: bigint,
  now: bigint,
  bounds: PriceBounds,
): Promise<ProofResult> {
  const latest = await reader.latestRound();
  if (latest === null) return { status: 'unprovable', reason: 'NoRounds' };

  if (latest.updatedAt < referenceTime) {
    if (now <= referenceTime + maxGap) return { status: 'wait', stallProofFrom: referenceTime + maxGap + 1n };
    return {
      status: 'ready',
      proof: { roundId: latest.roundId, type: 'stall' },
      round: latest,
      check: checkStall(latest.updatedAt, referenceTime, maxGap, now),
    };
  }

  // Lowest round in the latest round's phase whose updatedAt is at or after the reference time.
  const phaseFirst = ((latest.roundId >> PHASE_SHIFT) << PHASE_SHIFT) + 1n;
  // Invariant: `found` is round `hi`, and its updatedAt is at or after the reference time.
  let lo = phaseFirst;
  let hi = latest.roundId;
  let found = latest;
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n;
    const r = await reader.round(mid);
    if (r.updatedAt >= referenceTime) {
      hi = mid;
      found = r;
    } else {
      lo = mid + 1n;
    }
  }
  if (lo === phaseFirst && phaseFirst > 1n) return { status: 'unprovable', reason: 'PhaseBoundary' };

  return {
    status: 'ready',
    proof: { roundId: lo, type: 'firstAfter' },
    round: found,
    check: checkPrice(found, referenceTime, maxGap, now, bounds),
  };
}
