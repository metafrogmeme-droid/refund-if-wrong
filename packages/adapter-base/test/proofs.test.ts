import { DEFAULT_BOUNDS, type PriceRound } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { type FeedReader, findRoundProof } from '../src/proofs.ts';

/** An in-memory feed. `reads` counts round lookups, to check the search stays logarithmic. */
function memoryFeed(rounds: PriceRound[]): FeedReader & { reads: number } {
  const byId = new Map(rounds.map((r) => [r.roundId, r]));
  const feed = {
    reads: 0,
    latestRound() {
      return Promise.resolve(rounds.at(-1) ?? null);
    },
    round(roundId: bigint) {
      feed.reads++;
      const r = byId.get(roundId);
      if (r === undefined) return Promise.reject(new Error(`no round ${roundId}`));
      return Promise.resolve(r);
    },
  };
  return feed;
}

function series(times: bigint[], firstId = 1n, answer = 100_00000000n): PriceRound[] {
  return times.map((updatedAt, i) => {
    const roundId = firstId + BigInt(i);
    return { roundId, answer, updatedAt, answeredInRound: roundId };
  });
}

const MAX_GAP = 3600n;

describe('findRoundProof', () => {
  it('cannot prove anything on a feed with no rounds', async () => {
    expect(await findRoundProof(memoryFeed([]), 1000n, MAX_GAP, 5000n, DEFAULT_BOUNDS)).toEqual({
      status: 'unprovable',
      reason: 'NoRounds',
    });
  });

  it('waits while the feed is silent but maxGap has not passed', async () => {
    const feed = memoryFeed(series([100n, 200n]));
    const ref = 1000n;
    expect(await findRoundProof(feed, ref, MAX_GAP, ref + MAX_GAP, DEFAULT_BOUNDS)).toEqual({
      status: 'wait',
      stallProofFrom: ref + MAX_GAP + 1n,
    });
  });

  it('gives a stall proof on the latest round once maxGap has passed (VOID, Stalled)', async () => {
    const rounds = series([100n, 200n]);
    const ref = 1000n;
    const result = await findRoundProof(memoryFeed(rounds), ref, MAX_GAP, ref + MAX_GAP + 1n, DEFAULT_BOUNDS);
    expect(result).toEqual({
      status: 'ready',
      proof: { roundId: 2n, type: 'stall' },
      round: rounds[1],
      check: { ok: false, reason: 'Stalled' },
    });
  });

  it('names the first round at or after the reference time, for every reference time', async () => {
    const times = [10n, 20n, 20n, 35n, 50n, 51n, 80n, 200n, 201n, 202n, 300n];
    const rounds = series(times);
    for (let ref = 0n; ref <= 300n; ref++) {
      const expected = rounds.find((r) => r.updatedAt >= ref);
      if (expected === undefined) throw new Error('test data');
      const result = await findRoundProof(memoryFeed(rounds), ref, 10_000n, 1000n, DEFAULT_BOUNDS);
      expect(result).toEqual({
        status: 'ready',
        proof: { roundId: expected.roundId, type: 'firstAfter' },
        round: expected,
        check: { ok: true, price: expected.answer },
      });
    }
  });

  it('reads a logarithmic number of rounds', async () => {
    const times = Array.from({ length: 10_000 }, (_, i) => BigInt(i * 10));
    const feed = memoryFeed(series(times));
    const result = await findRoundProof(feed, 51_235n, MAX_GAP, 200_000n, DEFAULT_BOUNDS);
    expect(result.status === 'ready' && result.proof.roundId).toBe(5125n);
    expect(feed.reads).toBeLessThanOrEqual(14);
  });

  it('applies the core price checks: a late round is VOID (Stalled)', async () => {
    const rounds = series([100n, 5000n]);
    const result = await findRoundProof(memoryFeed(rounds), 1000n, MAX_GAP, 6000n, DEFAULT_BOUNDS);
    expect(result).toMatchObject({ status: 'ready', proof: { roundId: 2n }, check: { ok: false, reason: 'Stalled' } });
  });

  it('applies the core price checks: out of bounds is VOID', async () => {
    const rounds = series([100n, 1000n], 1n, 5n);
    const result = await findRoundProof(memoryFeed(rounds), 1000n, MAX_GAP, 2000n, { min: 10n, max: 100n });
    expect(result).toMatchObject({ status: 'ready', check: { ok: false, reason: 'OutOfBounds' } });
  });

  it('proves the very first round, which has no predecessor', async () => {
    const result = await findRoundProof(memoryFeed(series([500n, 600n])), 400n, MAX_GAP, 700n, DEFAULT_BOUNDS);
    expect(result).toMatchObject({ status: 'ready', proof: { roundId: 1n, type: 'firstAfter' } });
  });

  describe('Chainlink-style phase ids (phaseId << 64 | n)', () => {
    const phase2 = 2n << 64n;

    it('searches within the latest phase', async () => {
      const rounds = series([100n, 200n, 300n, 400n], phase2 + 1n);
      const result = await findRoundProof(memoryFeed(rounds), 250n, MAX_GAP, 500n, DEFAULT_BOUNDS);
      expect(result).toMatchObject({ status: 'ready', proof: { roundId: phase2 + 3n } });
    });

    it('refuses the first round of a later phase: its predecessor id does not exist', async () => {
      const rounds = series([100n, 200n], phase2 + 1n);
      expect(await findRoundProof(memoryFeed(rounds), 50n, MAX_GAP, 500n, DEFAULT_BOUNDS)).toEqual({
        status: 'unprovable',
        reason: 'PhaseBoundary',
      });
    });
  });
});
