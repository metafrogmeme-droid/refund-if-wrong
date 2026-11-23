import { requireBytes32, requireId, type Hex } from './bytes.ts';
import { DEFAULT_PAYOUT_POLICY, payout, scoreCall, type PayoutPolicy, type PriceCheck } from './rules.ts';
import { verifyOpening } from './seal.ts';
import { revealBy, sealDeadline, settleBy, targetTime, termsErrors } from './terms.ts';
import type { CallTerms, EscrowRecord, Opening, SettleReason, SettledRecord } from './types.ts';

/**
 * The escrow state machine: Paid -> Sealed -> Revealed -> Settled{PaidToSeller | Refunded}.
 * This is the specification the escrow contract and every adapter must match. It is pure: no I/O, no clock;
 * the caller passes `now` (seconds) and any chain facts it needs.
 */
export type EscrowEvent =
  | { type: 'Deposit'; callId: Hex; chainId: bigint; contract: Hex; buyer: Hex; seller: Hex; terms: CallTerms }
  | { type: 'Seal'; sender: Hex; commitment: Hex }
  | { type: 'Reveal'; opening: Opening }
  | { type: 'Settle'; entry: PriceCheck; exit: PriceCheck }
  | { type: 'Refund' };

export type TransitionErrorCode =
  | 'NotFound'
  | 'AlreadyExists'
  | 'AlreadySettled'
  | 'WrongState'
  | 'InvalidTerms'
  | 'NotSeller'
  | 'TooEarly'
  | 'TooLate'
  | 'BadOpening'
  | 'FeedNotAllowed'
  | 'BadInput';

export interface TransitionError {
  code: TransitionErrorCode;
  message: string;
}

export type TransitionResult = { ok: true; record: EscrowRecord } | { ok: false; error: TransitionError };

export interface TransitionContext {
  /** Current time in seconds (on chain: `block.timestamp`). */
  now: bigint;
  /** Whether `feed` was on the allowlist at time `at` (the seal time). Supplied by the caller. */
  isFeedAllowed: (feed: Hex, at: bigint) => boolean;
  payoutPolicy?: PayoutPolicy;
}

/** True only if the opening belongs to this call and hashes to its commitment. A malformed opening is a mismatch. */
function openingMatches(commitment: Hex, record: EscrowRecord, o: Opening): boolean {
  try {
    return (
      o.callId.toLowerCase() === record.callId &&
      o.chainId === record.chainId &&
      o.contract.toLowerCase() === record.contract &&
      o.publisher.toLowerCase() === record.seller &&
      verifyOpening(commitment, o)
    );
  } catch {
    return false;
  }
}

function fail(code: TransitionErrorCode, message: string): TransitionResult {
  return { ok: false, error: { code, message } };
}

function settled(
  record: EscrowRecord,
  now: bigint,
  reason: SettleReason,
  settlement: SettledRecord['settlement'],
  extra: Partial<Pick<SettledRecord, 'seal' | 'reveal' | 'outcome'>> = {},
): TransitionResult {
  const { callId, chainId, contract, buyer, seller, terms, paidAt } = record;
  return {
    ok: true,
    record: {
      callId,
      chainId,
      contract,
      buyer,
      seller,
      terms,
      paidAt,
      status: 'Settled',
      settlement,
      reason,
      settledAt: now,
      ...extra,
    },
  };
}

/** Applies one event. Never throws: malformed input becomes a `BadInput` error. */
export function transition(
  record: EscrowRecord | undefined,
  event: EscrowEvent,
  ctx: TransitionContext,
): TransitionResult {
  try {
    return apply(record, event, ctx);
  } catch (err) {
    return fail('BadInput', err instanceof Error ? err.message : 'malformed input');
  }
}

function apply(record: EscrowRecord | undefined, event: EscrowEvent, ctx: TransitionContext): TransitionResult {
  const { now } = ctx;

  if (record === undefined) {
    if (event.type !== 'Deposit') return fail('NotFound', 'no escrow for this call id');
    const errors = termsErrors(event.terms);
    if (errors.length > 0) return fail('InvalidTerms', errors.join('; '));
    return {
      ok: true,
      record: {
        status: 'Paid',
        callId: requireBytes32(event.callId, 'callId'),
        chainId: event.chainId,
        contract: requireId(event.contract, 'contract'),
        buyer: requireId(event.buyer, 'buyer'),
        seller: requireId(event.seller, 'seller'),
        terms: { ...event.terms },
        paidAt: now,
      },
    };
  }

  if (record.status === 'Settled') return fail('AlreadySettled', 'the call is already settled');
  if (event.type === 'Deposit') return fail('AlreadyExists', 'this call id is already used');

  switch (record.status) {
    case 'Paid': {
      const deadline = sealDeadline(record.paidAt, record.terms);
      if (event.type === 'Seal') {
        if (requireId(event.sender, 'sender') !== record.seller) return fail('NotSeller', 'only the seller may seal');
        if (now > deadline) return fail('TooLate', 'the seal window has closed');
        return {
          ok: true,
          record: {
            ...record,
            status: 'Sealed',
            commitment: requireBytes32(event.commitment, 'commitment'),
            sealedAt: now,
          },
        };
      }
      if (event.type === 'Refund') {
        if (now <= deadline) return fail('TooEarly', 'the seal window is still open');
        return settled(record, now, 'NotSealed', 'Refunded');
      }
      return fail('WrongState', `cannot ${event.type} a call that is not sealed`);
    }

    case 'Sealed': {
      const target = targetTime(record.sealedAt, record.terms);
      const deadline = revealBy(record.sealedAt, record.terms);
      const seal = { commitment: record.commitment, sealedAt: record.sealedAt };
      if (event.type === 'Reveal') {
        if (now < target) return fail('TooEarly', 'the call cannot be revealed before its target time');
        if (now > deadline) return fail('TooLate', 'the reveal deadline has passed');
        const o = event.opening;
        if (!openingMatches(record.commitment, record, o))
          return fail('BadOpening', 'the opening does not match the commitment');
        if (!ctx.isFeedAllowed(o.feed.toLowerCase() as Hex, record.sealedAt)) {
          return fail('FeedNotAllowed', 'the feed was not allowlisted at seal time');
        }
        return {
          ok: true,
          record: {
            ...record,
            status: 'Revealed',
            plaintext: { feed: o.feed.toLowerCase() as Hex, direction: o.direction },
            revealedAt: now,
          },
        };
      }
      if (event.type === 'Refund') {
        if (now <= deadline) return fail('TooEarly', 'the reveal window is still open');
        return settled(record, now, 'NotRevealed', 'Refunded', { seal });
      }
      return fail('WrongState', `cannot ${event.type} a sealed call that is not revealed`);
    }

    case 'Revealed': {
      const deadline = settleBy(record.sealedAt, record.terms);
      const seal = { commitment: record.commitment, sealedAt: record.sealedAt };
      const reveal = { plaintext: record.plaintext, revealedAt: record.revealedAt };
      if (event.type === 'Settle') {
        if (now > deadline) return fail('TooLate', 'the settle deadline has passed');
        const outcome = scoreCall(record.plaintext.direction, event.entry, event.exit, record.terms.flatBandBps);
        const payee = payout(outcome, ctx.payoutPolicy ?? DEFAULT_PAYOUT_POLICY);
        const reason: SettleReason =
          outcome === 'HIT' ? 'Hit' : outcome === 'MISS' ? 'Miss' : outcome === 'FLAT' ? 'Flat' : 'Void';
        return settled(record, now, reason, payee === 'seller' ? 'PaidToSeller' : 'Refunded', {
          seal,
          reveal,
          outcome,
        });
      }
      if (event.type === 'Refund') {
        if (now <= deadline) return fail('TooEarly', 'the settle window is still open');
        return settled(record, now, 'NotSettled', 'Refunded', { seal, reveal });
      }
      return fail('WrongState', `cannot ${event.type} a revealed call`);
    }
  }
}
