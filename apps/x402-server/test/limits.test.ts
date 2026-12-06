// The limits on the demo signing key (decided 6 Dec 2026): a pause switch, a cap per quote, a cap per UTC day, and
// Base Sepolia only. Pure logic: no key, no chain and no clock but the injected one.
import { ONE_USDC } from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED,
  type Check,
  DEFAULT_LIMITS,
  RefusedError,
  type SigningLimits,
  blocked,
  checkChain,
  createSigningGuard,
  formatUsdc,
  needsOk,
  parseUsdc,
} from '../src/limits.ts';

/** The only wordings a check may use. */
const WORDING = /^(?:Allowed: within your limits|Needs your OK: \S.*|Blocked by your rule: \S.*)$/;
/** Words a check never uses: it says what a rule or a limit decided, not what something is. */
const NEVER = /\bsafe|scam/i;

const DAY = 86_400_000;
/** 12:00 UTC on some day. */
const NOON = 20_000 * DAY + DAY / 2;

function guard(overrides: { limits?: SigningLimits; paused?: () => boolean; clock?: () => number } = {}) {
  const onChange = vi.fn<(check: Check) => void>();
  const made = createSigningGuard({
    limits: overrides.limits ?? DEFAULT_LIMITS,
    isPaused: overrides.paused ?? (() => false),
    clock: overrides.clock ?? (() => NOON),
    onChange,
  });
  return { guard: made, onChange };
}

describe('check wording', () => {
  it('uses exactly three wordings', () => {
    expect(ALLOWED).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
    expect(needsOk('the pause switch is on')).toEqual({
      verdict: 'needs_ok',
      text: 'Needs your OK: the pause switch is on',
    });
    expect(blocked('no chain but Base Sepolia')).toEqual({
      verdict: 'blocked',
      text: 'Blocked by your rule: no chain but Base Sepolia',
    });
  });

  it('every answer the limits can give keeps to that wording, and none says "safe" or "scam"', () => {
    let paused = false;
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: 2n * ONE_USDC }, paused: () => paused });
    const answers: Check[] = [
      g.status(),
      g.admitQuote(ONE_USDC),
      g.admitQuote(5n * ONE_USDC),
      g.admitQuote(0n),
      g.admitQuote(ONE_USDC),
      g.admitQuote(ONE_USDC),
      g.admitRelay(ONE_USDC),
      g.admitRelay(5n * ONE_USDC),
      checkChain(84532),
      checkChain(8453),
      checkChain(31337),
    ];
    paused = true;
    answers.push(g.status(), g.admitQuote(ONE_USDC), g.admitRelay(ONE_USDC));

    expect(new Set(answers.map((a) => a.verdict))).toEqual(new Set(['allowed', 'needs_ok', 'blocked']));
    for (const answer of answers) {
      expect(answer.text).toMatch(WORDING);
      expect(answer.text).not.toMatch(NEVER);
      expect(answer.text.startsWith('Allowed:')).toBe(answer.verdict === 'allowed');
      expect(answer.text.startsWith('Needs your OK:')).toBe(answer.verdict === 'needs_ok');
      expect(answer.text.startsWith('Blocked by your rule:')).toBe(answer.verdict === 'blocked');
    }
  });

  it('a refusal is thrown with the check as its message', () => {
    const error = new RefusedError(blocked('the daily cap'));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Blocked by your rule: the daily cap');
    expect(error.check.verdict).toBe('blocked');
  });
});

describe('test USDC amounts', () => {
  it.each([
    ['1', 1_000_000n],
    ['1.00', 1_000_000n],
    ['0.5', 500_000n],
    ['0.01', 10_000n],
    ['25', 25_000_000n],
    ['0.000001', 1n],
  ])('parses %j', (text, units) => {
    expect(parseUsdc(text, 'CAP')).toBe(units);
  });

  it.each(['', ' 1', '1.', '.5', '-1', '1e3', '0x10', '1,5', '1.0000001', 'one', '1 USDC'])('refuses %j', (text) => {
    expect(() => parseUsdc(text, 'CAP')).toThrow(/CAP/);
  });

  it.each([
    [1_000_000n, '1.00'],
    [10_000n, '0.01'],
    [25_000_000n, '25.00'],
    [1_500_000n, '1.50'],
    [123_456_789n, '123.456789'],
    [0n, '0.00'],
  ])('formats %i as %j', (units, text) => {
    expect(formatUsdc(units)).toBe(text);
  });
});

describe('the default limits', () => {
  it('are small: 1.00 test USDC per quote, 25.00 test USDC per UTC day', () => {
    expect(DEFAULT_LIMITS).toEqual({ perQuoteCap: ONE_USDC, dailyCap: 25n * ONE_USDC });
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });
});

describe('the signing guard: quotes', () => {
  it('allows a quote within the limits', () => {
    expect(guard().guard.admitQuote(ONE_USDC)).toBe(ALLOWED);
  });

  it('blocks a quote above the per-quote cap, and does not count it', () => {
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: 2n * ONE_USDC } });
    expect(g.admitQuote(ONE_USDC + 1n)).toEqual(
      blocked('1.000001 test USDC is above the per-quote cap of 1.00 test USDC'),
    );
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
  });

  it.each([0n, -1n, -ONE_USDC])('blocks a quote of %i: it could not be counted', (amount) => {
    const { guard: g } = guard();
    expect(g.admitQuote(amount).verdict).toBe('blocked');
    expect(g.admitRelay(amount).verdict).toBe('blocked');
  });

  it('allows quotes up to exactly the daily cap, then blocks', () => {
    const { guard: g } = guard();
    for (let i = 0; i < 25; i++) expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
    expect(g.admitQuote(ONE_USDC)).toEqual(
      blocked(
        "this quote would take today's total above the daily cap of 25.00 test USDC; the count starts again at 00:00 UTC",
      ),
    );
    // A smaller quote that still fits is not there to be had either: the day's total is used up.
    expect(g.admitQuote(1n).verdict).toBe('blocked');
  });

  it('counts by amount, not by the number of quotes', () => {
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: ONE_USDC } });
    expect(g.admitQuote(600_000n)).toBe(ALLOWED);
    expect(g.admitQuote(600_000n).verdict).toBe('blocked');
    expect(g.admitQuote(400_000n)).toBe(ALLOWED);
    expect(g.admitQuote(1n).verdict).toBe('blocked');
  });

  it('starts the count again at 00:00 UTC, and not before', () => {
    let now = NOON;
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: ONE_USDC }, clock: () => now });
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
    now = NOON + DAY / 2 - 1; // 23:59:59.999 UTC, the same day
    expect(g.admitQuote(ONE_USDC).verdict).toBe('blocked');
    now = NOON + DAY / 2; // 00:00 UTC, the next day
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
    expect(g.admitQuote(ONE_USDC).verdict).toBe('blocked');
  });
});

describe('the signing guard: the pause switch', () => {
  it('while on, nothing is signed or relayed, and nothing is counted', () => {
    let paused = true;
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: ONE_USDC }, paused: () => paused });
    const waiting = needsOk('the pause switch is on, so nothing is signed or relayed');
    expect(g.status()).toEqual(waiting);
    expect(g.admitQuote(ONE_USDC)).toEqual(waiting);
    expect(g.admitRelay(ONE_USDC)).toEqual(waiting);

    paused = false;
    expect(g.status()).toBe(ALLOWED);
    // The quote refused while paused did not use up the day's total.
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
  });

  it('is read on every check, so it works while the server runs', () => {
    const isPaused = vi.fn(() => false);
    const { guard: g } = guard({ paused: isPaused });
    g.admitQuote(ONE_USDC);
    g.admitRelay(ONE_USDC);
    g.status();
    expect(isPaused).toHaveBeenCalledTimes(3);
  });
});

describe('the signing guard: relaying a payment', () => {
  it('checks the pause switch and the per-quote cap, and leaves the daily count alone', () => {
    const { guard: g } = guard({ limits: { perQuoteCap: ONE_USDC, dailyCap: ONE_USDC } });
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
    // The day's total is used up, but paying for the quote already counted is still within the limits.
    expect(g.admitQuote(ONE_USDC).verdict).toBe('blocked');
    expect(g.admitRelay(ONE_USDC)).toBe(ALLOWED);
    expect(g.admitRelay(ONE_USDC)).toBe(ALLOWED);
    expect(g.admitRelay(ONE_USDC + 1n).verdict).toBe('blocked');
  });
});

describe('the signing guard: telling the operator', () => {
  it('reports an answer once when it changes, and never anything about a request', () => {
    let paused = false;
    const { guard: g, onChange } = guard({
      limits: { perQuoteCap: ONE_USDC, dailyCap: 2n * ONE_USDC },
      paused: () => paused,
    });
    g.admitQuote(ONE_USDC);
    g.admitQuote(ONE_USDC);
    expect(onChange.mock.calls).toEqual([[ALLOWED]]);

    g.admitQuote(ONE_USDC);
    g.admitQuote(ONE_USDC);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]?.[0].verdict).toBe('blocked');

    paused = true;
    g.admitQuote(ONE_USDC);
    g.admitRelay(ONE_USDC);
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange.mock.calls[2]?.[0].verdict).toBe('needs_ok');
    for (const [check] of onChange.mock.calls) expect(Object.keys(check).sort()).toEqual(['text', 'verdict']);
  });

  it('needs no listener', () => {
    const g = createSigningGuard({ limits: DEFAULT_LIMITS, isPaused: () => false, clock: () => NOON });
    expect(g.admitQuote(ONE_USDC)).toBe(ALLOWED);
  });
});

describe('the chain rule', () => {
  it('allows Base Sepolia (84532)', () => {
    expect(checkChain(84532)).toBe(ALLOWED);
  });

  it.each([
    [31337, 'a local anvil chain'],
    [8453, 'Base mainnet'],
    [1, 'Ethereum mainnet'],
    [84531, 'the retired Base Goerli'],
    [11155111, 'Sepolia'],
    [10, 'OP mainnet'],
    [42161, 'Arbitrum One'],
    [0, 'no chain'],
  ])('blocks chain %i (%s)', (chainId) => {
    expect(checkChain(chainId)).toEqual(
      blocked(`the demo signing key runs on Base Sepolia (84532) only, not on chain ${chainId}`),
    );
  });
});
