import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAYOUT_POLICY,
  DOWN,
  INT128_MAX,
  ProofError,
  UP,
  checkPrice,
  checkStall,
  payout,
  score,
  scoreCall,
  type PriceRound,
} from '../src/index.ts';
import { RULES_VECTORS_PATH, rulesVectorsFile } from './gen-vectors.ts';

const ref = 1_000n;
const maxGap = 3_600n;
const now = 10_000n;
const round = (patch: Partial<PriceRound> = {}): PriceRound => ({
  roundId: 7n,
  answer: 100_00000000n,
  updatedAt: ref + 60n,
  answeredInRound: 7n,
  ...patch,
});

describe('checkPrice', () => {
  it('accepts a good round', () => {
    expect(checkPrice(round(), ref, maxGap, now)).toEqual({ ok: true, price: 100_00000000n });
    expect(checkPrice(round({ updatedAt: ref }), ref, maxGap, now).ok).toBe(true);
    expect(checkPrice(round({ updatedAt: ref + maxGap }), ref, maxGap, now).ok).toBe(true);
  });

  it.each([
    ['NonPositive', { answer: 0n }],
    ['NonPositive', { answer: -5n }],
    ['Overflow', { answer: INT128_MAX + 1n }],
    ['StaleRound', { answeredInRound: 6n }],
    ['FutureTimestamp', { updatedAt: now + 1n }],
    ['Stalled', { updatedAt: ref + maxGap + 1n }],
  ] as const)('gives VOID reason %s', (reason, patch) => {
    expect(checkPrice(round(patch), ref, maxGap, now)).toEqual({ ok: false, reason });
  });

  it('applies feed bounds', () => {
    expect(checkPrice(round({ answer: 5n }), ref, maxGap, now, { min: 10n, max: 20n })).toEqual({
      ok: false,
      reason: 'OutOfBounds',
    });
    expect(checkPrice(round({ answer: 25n }), ref, maxGap, now, { min: 10n, max: 20n })).toEqual({
      ok: false,
      reason: 'OutOfBounds',
    });
    expect(checkPrice(round({ answer: 10n }), ref, maxGap, now, { min: 10n, max: 20n }).ok).toBe(true);
  });

  it('rejects a round older than its reference time as a malformed proof, not VOID', () => {
    expect(() => checkPrice(round({ updatedAt: ref - 1n }), ref, maxGap, now)).toThrow(ProofError);
  });
});

describe('checkStall', () => {
  it('voids when the feed stayed silent past maxGap', () => {
    expect(checkStall(ref - 1n, ref, maxGap, ref + maxGap + 1n)).toEqual({ ok: false, reason: 'Stalled' });
  });

  it('rejects early or false stall proofs', () => {
    expect(() => checkStall(ref - 1n, ref, maxGap, ref + maxGap)).toThrow(ProofError);
    expect(() => checkStall(ref, ref, maxGap, ref + maxGap + 1n)).toThrow(ProofError);
  });
});

describe('score', () => {
  const band = 10n; // 0.10%

  it('scores HIT and MISS in both directions', () => {
    expect(score(UP, 10_000n, 10_100n, band)).toBe('HIT');
    expect(score(UP, 10_000n, 9_900n, band)).toBe('MISS');
    expect(score(DOWN, 10_000n, 9_900n, band)).toBe('HIT');
    expect(score(DOWN, 10_000n, 10_100n, band)).toBe('MISS');
  });

  it('treats a move of exactly the band as FLAT and one unit more as a move', () => {
    // 10 bps of 10_000 is exactly 10.
    expect(score(UP, 10_000n, 10_010n, band)).toBe('FLAT');
    expect(score(UP, 10_000n, 9_990n, band)).toBe('FLAT');
    expect(score(UP, 10_000n, 10_011n, band)).toBe('HIT');
    expect(score(UP, 10_000n, 9_989n, band)).toBe('MISS');
    expect(score(DOWN, 10_000n, 10_000n, 0n)).toBe('FLAT');
    expect(score(DOWN, 10_000n, 9_999n, 0n)).toBe('HIT');
  });

  it('works at the int128 limit without overflow', () => {
    expect(score(UP, INT128_MAX - 1n, INT128_MAX, 0n)).toBe('HIT');
    expect(score(DOWN, INT128_MAX, 1n, 1000n)).toBe('HIT');
  });

  it('rejects non-positive prices', () => {
    expect(() => score(UP, 0n, 1n, band)).toThrow(RangeError);
    expect(() => score(UP, 1n, 0n, band)).toThrow(RangeError);
  });

  it('is VOID if either price check failed', () => {
    const good = { ok: true as const, price: 100n };
    const bad = { ok: false as const, reason: 'Stalled' as const };
    expect(scoreCall(UP, bad, good, band)).toBe('VOID');
    expect(scoreCall(UP, good, bad, band)).toBe('VOID');
    expect(scoreCall(UP, good, { ok: true, price: 200n }, band)).toBe('HIT');
  });
});

describe('payout', () => {
  it('pays the seller only on HIT by default; MISS, VOID and FLAT refund the buyer', () => {
    expect(payout('HIT')).toBe('seller');
    expect(payout('MISS')).toBe('buyer');
    expect(payout('VOID')).toBe('buyer');
    expect(payout('FLAT')).toBe('buyer');
    expect(DEFAULT_PAYOUT_POLICY.flat).toBe('buyer');
  });

  it('lets the FLAT policy change only FLAT; VOID and MISS always refund', () => {
    const policy = { flat: 'seller' as const };
    expect(payout('FLAT', policy)).toBe('seller');
    expect(payout('VOID', policy)).toBe('buyer');
    expect(payout('MISS', policy)).toBe('buyer');
  });
});

describe('rules vectors', () => {
  it('the committed rules vector file (read by the escrow contract tests) is up to date', () => {
    expect(readFileSync(RULES_VECTORS_PATH, 'utf8')).toBe(rulesVectorsFile());
  });
});
