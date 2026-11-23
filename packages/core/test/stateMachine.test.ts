import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERMS,
  DOWN,
  UP,
  computeCommitment,
  revealBy,
  sealDeadline,
  settleBy,
  targetTime,
  transition,
  type EscrowEvent,
  type EscrowRecord,
  type Hex,
  type Opening,
  type PriceCheck,
  type TransitionContext,
} from '../src/index.ts';

const CHAIN_ID = 84532n;
const CONTRACT: Hex = `0x${'c0'.repeat(20)}`;
const BUYER: Hex = `0x${'b0'.repeat(20)}`;
const SELLER: Hex = `0x${'5e'.repeat(20)}`;
const STRANGER: Hex = `0x${'99'.repeat(20)}`;
const CALL_ID: Hex = `0x${'01'.repeat(32)}`;
const FEED: Hex = `0x${'fe'.repeat(20)}`;
const SALT: Hex = `0x${'5a'.repeat(32)}`;
const T = DEFAULT_TERMS;
const PAID_AT = 1_000_000n;
const SEALED_AT = PAID_AT + 60n;

const opening = (direction: 1 | 2 = UP, patch: Partial<Opening> = {}): Opening => ({
  chainId: CHAIN_ID,
  contract: CONTRACT,
  publisher: SELLER,
  callId: CALL_ID,
  feed: FEED,
  direction,
  salt: SALT,
  ...patch,
});

const deposit: EscrowEvent = {
  type: 'Deposit',
  callId: CALL_ID,
  chainId: CHAIN_ID,
  contract: CONTRACT,
  buyer: BUYER,
  seller: SELLER,
  terms: T,
};
const sealEvent = (direction: 1 | 2 = UP): EscrowEvent => ({
  type: 'Seal',
  sender: SELLER,
  commitment: computeCommitment(opening(direction)),
});
const price = (p: bigint): PriceCheck => ({ ok: true, price: p });

const ctx = (now: bigint, extra: Partial<TransitionContext> = {}): TransitionContext => ({
  now,
  isFeedAllowed: () => true,
  ...extra,
});

function step(
  record: EscrowRecord | undefined,
  event: EscrowEvent,
  now: bigint,
  extra: Partial<TransitionContext> = {},
): EscrowRecord {
  const r = transition(record, event, ctx(now, extra));
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.record;
}

function errorCode(
  record: EscrowRecord | undefined,
  event: EscrowEvent,
  now: bigint,
  extra: Partial<TransitionContext> = {},
): string {
  const r = transition(record, event, ctx(now, extra));
  return r.ok ? 'ok' : r.error.code;
}

const paid = () => step(undefined, deposit, PAID_AT);
const sealed = (direction: 1 | 2 = UP) => step(paid(), sealEvent(direction), SEALED_AT);
const TARGET = targetTime(SEALED_AT, T);
const REVEAL_BY = revealBy(SEALED_AT, T);
const SETTLE_BY = settleBy(SEALED_AT, T);
const revealed = (direction: 1 | 2 = UP) =>
  step(sealed(direction), { type: 'Reveal', opening: opening(direction) }, TARGET);

describe('happy paths', () => {
  it.each([
    ['HIT pays the seller', UP, 10_000n, 10_200n, 'PaidToSeller', 'Hit'],
    ['MISS refunds the buyer', UP, 10_000n, 9_800n, 'Refunded', 'Miss'],
    ['FLAT refunds the buyer (default policy)', DOWN, 10_000n, 10_005n, 'Refunded', 'Flat'],
  ] as const)('%s', (_name, direction, entry, exit, settlement, reason) => {
    const r = step(revealed(direction), { type: 'Settle', entry: price(entry), exit: price(exit) }, TARGET + 120n);
    expect(r).toMatchObject({ status: 'Settled', settlement, reason, settledAt: TARGET + 120n });
  });

  it('VOID (bad oracle data) refunds the buyer', () => {
    const r = step(
      revealed(),
      { type: 'Settle', entry: price(10_000n), exit: { ok: false, reason: 'Stalled' } },
      TARGET + 120n,
    );
    expect(r).toMatchObject({ status: 'Settled', settlement: 'Refunded', reason: 'Void', outcome: 'VOID' });
  });

  it('FLAT follows a changed payout policy', () => {
    const r = step(revealed(), { type: 'Settle', entry: price(10_000n), exit: price(10_000n) }, TARGET, {
      payoutPolicy: { flat: 'seller' },
    });
    expect(r).toMatchObject({ settlement: 'PaidToSeller', reason: 'Flat' });
  });

  it('records the plaintext only at reveal', () => {
    const s = sealed();
    expect('plaintext' in s).toBe(false);
    const r = revealed();
    expect(r).toMatchObject({ status: 'Revealed', plaintext: { feed: FEED, direction: UP }, revealedAt: TARGET });
  });
});

describe('timeouts refund the buyer', () => {
  it('not sealed: refund only after the seal deadline', () => {
    const deadline = sealDeadline(PAID_AT, T);
    expect(errorCode(paid(), { type: 'Refund' }, deadline)).toBe('TooEarly');
    expect(step(paid(), { type: 'Refund' }, deadline + 1n)).toMatchObject({
      settlement: 'Refunded',
      reason: 'NotSealed',
    });
    expect(errorCode(paid(), sealEvent(), deadline + 1n)).toBe('TooLate');
    expect(errorCode(paid(), sealEvent(), deadline)).toBe('ok');
  });

  it('not revealed: refund only after revealBy', () => {
    expect(errorCode(sealed(), { type: 'Refund' }, REVEAL_BY)).toBe('TooEarly');
    expect(step(sealed(), { type: 'Refund' }, REVEAL_BY + 1n)).toMatchObject({
      settlement: 'Refunded',
      reason: 'NotRevealed',
    });
    expect(errorCode(sealed(), { type: 'Reveal', opening: opening() }, REVEAL_BY + 1n)).toBe('TooLate');
    expect(errorCode(sealed(), { type: 'Reveal', opening: opening() }, REVEAL_BY)).toBe('ok');
  });

  it('not settled: refund only after settleBy', () => {
    expect(errorCode(revealed(), { type: 'Refund' }, SETTLE_BY)).toBe('TooEarly');
    expect(step(revealed(), { type: 'Refund' }, SETTLE_BY + 1n)).toMatchObject({
      settlement: 'Refunded',
      reason: 'NotSettled',
    });
    const settle: EscrowEvent = { type: 'Settle', entry: price(1n), exit: price(2n) };
    expect(errorCode(revealed(), settle, SETTLE_BY + 1n)).toBe('TooLate');
    expect(errorCode(revealed(), settle, SETTLE_BY)).toBe('ok');
  });
});

describe('rejections', () => {
  it('only the seller may seal', () => {
    expect(
      errorCode(paid(), { type: 'Seal', sender: STRANGER, commitment: computeCommitment(opening()) }, SEALED_AT),
    ).toBe('NotSeller');
  });

  it('cannot reveal before the target time', () => {
    expect(errorCode(sealed(), { type: 'Reveal', opening: opening() }, TARGET - 1n)).toBe('TooEarly');
  });

  it.each([
    ['wrong direction', opening(DOWN)],
    ['wrong salt', opening(UP, { salt: `0x${'00'.repeat(32)}` })],
    ['wrong call id', opening(UP, { callId: `0x${'02'.repeat(32)}` })],
    ['wrong contract', opening(UP, { contract: STRANGER })],
    ['wrong publisher', opening(UP, { publisher: STRANGER })],
    ['wrong chain', opening(UP, { chainId: 1n })],
  ])('rejects an opening with the %s', (_name, o) => {
    expect(errorCode(sealed(), { type: 'Reveal', opening: o }, TARGET)).toBe('BadOpening');
  });

  it('rejects a feed that was not allowlisted at seal time', () => {
    const seen: [Hex, bigint][] = [];
    const code = errorCode(sealed(), { type: 'Reveal', opening: opening() }, TARGET, {
      isFeedAllowed: (feed, at) => {
        seen.push([feed, at]);
        return false;
      },
    });
    expect(code).toBe('FeedNotAllowed');
    expect(seen).toEqual([[FEED, SEALED_AT]]);
  });

  it('rejects wrong events for the state', () => {
    expect(errorCode(undefined, { type: 'Refund' }, PAID_AT)).toBe('NotFound');
    expect(errorCode(paid(), deposit, PAID_AT)).toBe('AlreadyExists');
    expect(errorCode(paid(), { type: 'Reveal', opening: opening() }, TARGET)).toBe('WrongState');
    expect(errorCode(paid(), { type: 'Settle', entry: price(1n), exit: price(1n) }, TARGET)).toBe('WrongState');
    expect(errorCode(sealed(), sealEvent(), SEALED_AT)).toBe('WrongState');
    expect(errorCode(sealed(), { type: 'Settle', entry: price(1n), exit: price(1n) }, TARGET)).toBe('WrongState');
    expect(errorCode(revealed(), sealEvent(), TARGET)).toBe('WrongState');
    expect(errorCode(revealed(), { type: 'Reveal', opening: opening() }, TARGET)).toBe('WrongState');
  });

  it('rejects invalid terms and malformed input without throwing', () => {
    expect(errorCode(undefined, { ...deposit, terms: { ...T, horizon: 1n } }, PAID_AT)).toBe('InvalidTerms');
    expect(errorCode(undefined, { ...deposit, buyer: '0x12' }, PAID_AT)).toBe('BadInput');
    expect(errorCode(paid(), { type: 'Seal', sender: SELLER, commitment: '0x12' }, SEALED_AT)).toBe('BadInput');
    expect(errorCode(sealed(), { type: 'Reveal', opening: opening(UP, { salt: '0x12' }) }, TARGET)).toBe('BadOpening');
  });

  it('a settled call rejects every further event', () => {
    const done = step(paid(), { type: 'Refund' }, sealDeadline(PAID_AT, T) + 1n);
    for (const e of [
      deposit,
      sealEvent(),
      { type: 'Refund' } as const,
      { type: 'Reveal', opening: opening() } as const,
    ]) {
      expect(errorCode(done, e, SETTLE_BY + 10n)).toBe('AlreadySettled');
    }
  });
});

describe('exactly one terminal state (exhaustive)', () => {
  // Every sequence of up to 6 events from a small alphabet, at times chosen around each deadline.
  const deadlineTimes = [
    PAID_AT,
    SEALED_AT,
    sealDeadline(PAID_AT, T),
    sealDeadline(PAID_AT, T) + 1n,
    TARGET - 1n,
    TARGET,
    REVEAL_BY,
    REVEAL_BY + 1n,
    SETTLE_BY,
    SETTLE_BY + 1n,
  ];
  const events: EscrowEvent[] = [
    deposit,
    sealEvent(),
    { type: 'Seal', sender: STRANGER, commitment: computeCommitment(opening()) },
    { type: 'Reveal', opening: opening() },
    { type: 'Reveal', opening: opening(DOWN) },
    { type: 'Settle', entry: price(10_000n), exit: price(10_500n) },
    { type: 'Settle', entry: price(10_000n), exit: price(9_000n) },
    { type: 'Refund' },
  ];

  it('never leaves Settled, never settles twice, and reaches every kind of terminal state', () => {
    let attempts = 0;
    const reasons = new Set<string>();
    const visit = (record: EscrowRecord | undefined, depth: number, timeIndex: number, settledOnce: boolean) => {
      if (depth === 6) return;
      for (const event of events) {
        // Time never goes backwards: try the same time and every later grid time.
        for (let ti = timeIndex; ti < deadlineTimes.length; ti++) {
          const now = deadlineTimes[ti] ?? 0n;
          attempts++;
          const r = transition(record, event, { now, isFeedAllowed: () => true });
          if (!r.ok) continue;
          if (record?.status === 'Settled') throw new Error('a settled call accepted an event');
          const nowSettled = r.record.status === 'Settled';
          if (settledOnce && nowSettled) throw new Error('settled twice');
          if (r.record.status === 'Settled') {
            expect(['PaidToSeller', 'Refunded']).toContain(r.record.settlement);
            expect(r.record.settlement === 'PaidToSeller').toBe(r.record.reason === 'Hit');
            reasons.add(r.record.reason);
          }
          visit(r.record, depth + 1, ti, settledOnce || nowSettled);
        }
      }
    };
    visit(undefined, 0, 0, false);
    expect(attempts).toBeGreaterThan(1_000); // sanity: the search ran (7,080 attempts with this grid)
    expect([...reasons].sort()).toEqual(['Hit', 'Miss', 'NotRevealed', 'NotSealed', 'NotSettled']);
  });

  it('any open call can be refunded after its last deadline', () => {
    const after = SETTLE_BY + 1n;
    for (const record of [paid(), sealed(), revealed()]) {
      expect(step(record, { type: 'Refund' }, after)).toMatchObject({ status: 'Settled', settlement: 'Refunded' });
    }
  });
});
