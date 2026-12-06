import { BASE_SEPOLIA_CHAIN_ID } from '@riw/adapter-base';
import { ONE_USDC } from '@riw/core';

/**
 * What a check answers, in the three wordings this project uses and no others. A check says what a limit or a rule
 * decided. It never says what something "is": the limits are the operator's, and so is the rule.
 */
export type Check =
  | { readonly verdict: 'allowed'; readonly text: 'Allowed: within your limits' }
  | { readonly verdict: 'needs_ok'; readonly text: `Needs your OK: ${string}` }
  | { readonly verdict: 'blocked'; readonly text: `Blocked by your rule: ${string}` };

export const ALLOWED: Check = Object.freeze({ verdict: 'allowed', text: 'Allowed: within your limits' });

/** Nothing happens until the operator says so (here: until the pause switch is off). */
export function needsOk(what: string): Check {
  return { verdict: 'needs_ok', text: `Needs your OK: ${what}` };
}

/** A rule the operator set says no. */
export function blocked(rule: string): Check {
  return { verdict: 'blocked', text: `Blocked by your rule: ${rule}` };
}

/** Thrown where a check that did not allow something has to stop the work. Its message is the check's text. */
export class RefusedError extends Error {
  override readonly name = 'RefusedError';
  readonly check: Check;
  constructor(check: Check) {
    super(check.text);
    this.check = check;
  }
}

const USDC_AMOUNT = /^(\d+)(?:\.(\d{1,6}))?$/;

/** Parses a test USDC amount written in decimal ("1", "0.5", "25.00") into 6-decimal base units. */
export function parseUsdc(text: string, label: string): bigint {
  const match = USDC_AMOUNT.exec(text);
  if (match === null) throw new Error(`${label} must be a test USDC amount such as 1 or 0.50 (up to 6 decimals)`);
  return BigInt(match[1] ?? '0') * ONE_USDC + BigInt((match[2] ?? '').padEnd(6, '0'));
}

/** 6-decimal base units as a decimal with at least two places: 1000000 is "1.00", 1 is "0.000001". */
export function formatUsdc(units: bigint): string {
  const sign = units < 0n ? '-' : '';
  const abs = units < 0n ? -units : units;
  const fraction = (abs % ONE_USDC)
    .toString()
    .padStart(6, '0')
    .replace(/0{1,4}$/, '');
  return `${sign}${abs / ONE_USDC}.${fraction}`;
}

export interface SigningLimits {
  /** The most one quote may be for, in test USDC base units. */
  perQuoteCap: bigint;
  /** The most all quotes signed in one UTC day may add up to, in test USDC base units. */
  dailyCap: bigint;
}

/** The demo signing key's limits unless the settings lower them: 1.00 test USDC per quote, 25.00 per UTC day. */
export const DEFAULT_LIMITS: SigningLimits = Object.freeze({ perQuoteCap: ONE_USDC, dailyCap: 25n * ONE_USDC });

export interface SigningGuardDeps {
  limits: SigningLimits;
  /** The pause switch, read on every check so that it works while the server runs. */
  isPaused: () => boolean;
  /** Milliseconds since the epoch (Date.now), for the UTC day of the daily cap. */
  clock: () => number;
  /** Told each answer once, when it differs from the one before. It never gets anything about a request. */
  onChange?: (check: Check) => void;
}

export interface SigningGuard {
  /** Before a quote is signed. An allowed quote counts towards the day's total. */
  admitQuote(amount: bigint): Check;
  /** Before a deposit is relayed. The quote it pays for was counted when it was signed. */
  admitRelay(amount: bigint): Check;
  /** The pause switch alone. */
  status(): Check;
}

const DAY_MS = 86_400_000;
const PAUSED = needsOk('the pause switch is on, so nothing is signed or relayed');

/**
 * The limits on a signing key held by the server process: a pause switch, a cap per quote and a cap per UTC day.
 * The day's total lives in memory, so it starts again when the server restarts; the caps bound what one run can
 * sign, they are not an audit trail.
 */
export function createSigningGuard(deps: SigningGuardDeps): SigningGuard {
  const { limits } = deps;
  let day = Number.NaN;
  let total = 0n;
  let last: string | undefined;

  const answer = (check: Check): Check => {
    if (check.text !== last) {
      last = check.text;
      deps.onChange?.(check);
    }
    return check;
  };

  /** The pause switch and the per-quote cap: what a quote and a relay have in common. */
  const single = (amount: bigint): Check => {
    if (deps.isPaused()) return PAUSED;
    if (amount <= 0n) return blocked('an amount of zero or less is never signed or relayed');
    if (amount > limits.perQuoteCap) {
      return blocked(
        `${formatUsdc(amount)} test USDC is above the per-quote cap of ${formatUsdc(limits.perQuoteCap)} test USDC`,
      );
    }
    return ALLOWED;
  };

  return {
    admitQuote(amount) {
      const check = single(amount);
      if (check.verdict !== 'allowed') return answer(check);
      const today = Math.floor(deps.clock() / DAY_MS);
      if (today !== day) {
        day = today;
        total = 0n;
      }
      if (total + amount > limits.dailyCap) {
        return answer(
          blocked(
            `this quote would take today's total above the daily cap of ${formatUsdc(limits.dailyCap)} test USDC; the count starts again at 00:00 UTC`,
          ),
        );
      }
      total += amount;
      return answer(ALLOWED);
    },
    admitRelay: (amount) => answer(single(amount)),
    status: () => (deps.isPaused() ? PAUSED : ALLOWED),
  };
}

/** The chain rule for the demo signing key: Base Sepolia, and nothing else (not even a local test chain). */
export function checkChain(chainId: number): Check {
  if (chainId === BASE_SEPOLIA_CHAIN_ID) return ALLOWED;
  return blocked(`the demo signing key runs on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}) only, not on chain ${chainId}`);
}
