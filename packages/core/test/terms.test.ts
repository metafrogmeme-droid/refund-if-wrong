import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERMS,
  ONE_USDC,
  TERMS_BOUNDS,
  assertValidTerms,
  revealBy,
  sealDeadline,
  settleBy,
  targetTime,
  termsErrors,
  type CallTerms,
} from '../src/index.ts';
import { QUOTE_VECTORS_PATH, TERMS_VECTORS_PATH, quoteVectorsFile, termsVectorsFile } from './gen-vectors.ts';

describe('terms', () => {
  it('default demo terms are valid and use 6-decimal amounts', () => {
    expect(termsErrors(DEFAULT_TERMS)).toEqual([]);
    expect(DEFAULT_TERMS.amount).toBe(1_000_000n);
    expect(ONE_USDC).toBe(10n ** 6n);
    expect(() => {
      assertValidTerms(DEFAULT_TERMS);
    }).not.toThrow();
  });

  it('accepts every bound exactly and rejects one past it', () => {
    for (const key of Object.keys(TERMS_BOUNDS) as (keyof typeof TERMS_BOUNDS)[]) {
      const { min, max } = TERMS_BOUNDS[key];
      expect(termsErrors({ ...DEFAULT_TERMS, [key]: min })).toEqual([]);
      expect(termsErrors({ ...DEFAULT_TERMS, [key]: max })).toEqual([]);
      expect(termsErrors({ ...DEFAULT_TERMS, [key]: max + 1n })).toHaveLength(1);
      if (min > 0n) expect(termsErrors({ ...DEFAULT_TERMS, [key]: min - 1n })).toHaveLength(1);
    }
    const bad: CallTerms = { ...DEFAULT_TERMS, amount: 0n, horizon: 1n };
    expect(() => {
      assertValidTerms(bad);
    }).toThrow(/amount.*horizon/);
  });

  it('computes deadlines from payment and seal time', () => {
    const t = DEFAULT_TERMS;
    expect(sealDeadline(1000n, t)).toBe(1000n + t.sealWindow);
    expect(targetTime(2000n, t)).toBe(2000n + t.horizon);
    expect(revealBy(2000n, t)).toBe(2000n + t.horizon + t.maxGap + t.revealWindow);
    expect(settleBy(2000n, t)).toBe(revealBy(2000n, t) + t.settleWindow);
  });

  it('the committed terms file (read by the escrow contract tests) is up to date', () => {
    expect(readFileSync(TERMS_VECTORS_PATH, 'utf8')).toBe(termsVectorsFile());
  });

  it('the committed EIP-712 quote vector file (read by the escrow contract tests) is up to date', () => {
    expect(readFileSync(QUOTE_VECTORS_PATH, 'utf8')).toBe(quoteVectorsFile());
  });
});
