import type { CallTerms } from './types.ts';

const MINUTE = 60n;
const HOUR = 60n * MINUTE;
const DAY = 24n * HOUR;

/** Test USDC has 6 decimals: 1.00 test USDC = 1_000_000 base units. */
export const USDC_DECIMALS = 6;
export const ONE_USDC = 1_000_000n;

/**
 * Demo defaults. These are the proposals from docs/PLAN.md section 6 (open questions 5 and 11), not decisions:
 * change them here once Patrick answers.
 */
export const DEFAULT_TERMS: Readonly<CallTerms> = Object.freeze({
  amount: ONE_USDC,
  horizon: 30n * MINUTE,
  sealWindow: 10n * MINUTE,
  maxGap: HOUR,
  revealWindow: HOUR,
  settleWindow: DAY,
  flatBandBps: 10n,
});

/** Inclusive bounds every call's terms must satisfy. The escrow contract checks the same bounds. */
export const TERMS_BOUNDS = Object.freeze({
  amount: { min: ONE_USDC / 100n, max: 100n * ONE_USDC },
  horizon: { min: 5n * MINUTE, max: 30n * DAY },
  sealWindow: { min: MINUTE, max: DAY },
  maxGap: { min: MINUTE, max: 7n * DAY },
  revealWindow: { min: MINUTE, max: 30n * DAY },
  settleWindow: { min: HOUR, max: 30n * DAY },
  flatBandBps: { min: 0n, max: 1000n },
});

/** Every bound the terms break, as readable messages. Empty means valid. */
export function termsErrors(terms: CallTerms): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(TERMS_BOUNDS) as (keyof typeof TERMS_BOUNDS)[]) {
    const { min, max } = TERMS_BOUNDS[key];
    const value = terms[key];
    if (value < min || value > max) errors.push(`${key} must be between ${min} and ${max}, got ${value}`);
  }
  return errors;
}

export function assertValidTerms(terms: CallTerms): void {
  const errors = termsErrors(terms);
  if (errors.length > 0) throw new Error(`invalid terms: ${errors.join('; ')}`);
}

/** Last second at which the seller may seal. */
export function sealDeadline(paidAt: bigint, terms: CallTerms): bigint {
  return paidAt + terms.sealWindow;
}

/** The exit reference time. */
export function targetTime(sealedAt: bigint, terms: CallTerms): bigint {
  return sealedAt + terms.horizon;
}

/** Last second at which the call may be revealed. */
export function revealBy(sealedAt: bigint, terms: CallTerms): bigint {
  return targetTime(sealedAt, terms) + terms.maxGap + terms.revealWindow;
}

/** Last second at which a revealed call may be settled. */
export function settleBy(sealedAt: bigint, terms: CallTerms): bigint {
  return revealBy(sealedAt, terms) + terms.settleWindow;
}
