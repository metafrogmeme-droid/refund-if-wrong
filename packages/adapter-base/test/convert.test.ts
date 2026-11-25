import { DEFAULT_TERMS, DOWN, type Hex, UP } from '@riw/core';
import { describe, expect, it } from 'vitest';
import {
  type ContractEscrow,
  escrowViewFromContract,
  fromContractTerms,
  outcomeFromContract,
  toContractTerms,
  voidReasonFromContract,
} from '../src/convert.ts';

const CALL_ID: Hex = `0x${'AB'.repeat(32)}`;
const ESCROW: Hex = '0x00000000000000000000000000000000000000E5';
const SELLER: Hex = '0x00000000000000000000000000000000000000Aa';
const BUYER: Hex = '0x00000000000000000000000000000000000000Bb';
const FEED: Hex = '0x00000000000000000000000000000000000000Fe';
const COMMITMENT: Hex = `0x${'CD'.repeat(32)}`;
const ZERO: Hex = '0x0000000000000000000000000000000000000000';

function record(overrides: Partial<ContractEscrow>): ContractEscrow {
  return {
    buyer: BUYER,
    status: 1,
    settlement: 0,
    reason: 0,
    direction: 0,
    paidAt: 1000n,
    sealedAt: 0n,
    revealedAt: 0n,
    settledAt: 0n,
    feed: ZERO,
    commitment: `0x${'00'.repeat(32)}`,
    terms: toContractTerms(DEFAULT_TERMS),
    ...overrides,
  };
}

const view = (e: ContractEscrow) => escrowViewFromContract(CALL_ID, 84532n, ESCROW, SELLER, e);

describe('terms', () => {
  it('round-trips the default terms', () => {
    expect(fromContractTerms(toContractTerms(DEFAULT_TERMS))).toEqual(DEFAULT_TERMS);
  });

  it('refuses values the contract fields cannot hold', () => {
    expect(() => toContractTerms({ ...DEFAULT_TERMS, horizon: 1n << 32n })).toThrow(/horizon/);
    expect(() => toContractTerms({ ...DEFAULT_TERMS, flatBandBps: 1n << 16n })).toThrow(/flatBandBps/);
    expect(() => toContractTerms({ ...DEFAULT_TERMS, maxGap: -1n })).toThrow(/maxGap/);
    expect(() => toContractTerms({ ...DEFAULT_TERMS, amount: 1n << 128n })).toThrow(/uint128/);
    expect(() => toContractTerms({ ...DEFAULT_TERMS, amount: -1n })).toThrow(/uint128/);
  });
});

describe('escrowViewFromContract', () => {
  it('maps a paid call and lowercases hex', () => {
    expect(view(record({}))).toEqual({
      callId: CALL_ID.toLowerCase(),
      chainId: 84532n,
      contract: ESCROW.toLowerCase(),
      buyer: BUYER.toLowerCase(),
      seller: SELLER.toLowerCase(),
      terms: DEFAULT_TERMS,
      paidAt: 1000n,
      status: 'Paid',
    });
  });

  it('maps a sealed call', () => {
    expect(view(record({ status: 2, sealedAt: 1100n, commitment: COMMITMENT }))).toMatchObject({
      status: 'Sealed',
      commitment: COMMITMENT.toLowerCase(),
      sealedAt: 1100n,
    });
  });

  it('maps a revealed call with its plaintext', () => {
    const e = record({ status: 3, sealedAt: 1100n, revealedAt: 3000n, feed: FEED, direction: DOWN });
    expect(view(e)).toMatchObject({
      status: 'Revealed',
      plaintext: { feed: FEED.toLowerCase(), direction: DOWN },
      revealedAt: 3000n,
    });
  });

  it('maps a settled HIT with its seal, reveal and outcome', () => {
    const e = record({
      status: 4,
      settlement: 1,
      reason: 1,
      sealedAt: 1100n,
      revealedAt: 3000n,
      settledAt: 3100n,
      feed: FEED,
      direction: UP,
      commitment: COMMITMENT,
    });
    expect(view(e)).toEqual({
      callId: CALL_ID.toLowerCase(),
      chainId: 84532n,
      contract: ESCROW.toLowerCase(),
      buyer: BUYER.toLowerCase(),
      seller: SELLER.toLowerCase(),
      terms: DEFAULT_TERMS,
      paidAt: 1000n,
      status: 'Settled',
      settlement: 'PaidToSeller',
      reason: 'Hit',
      settledAt: 3100n,
      seal: { commitment: COMMITMENT.toLowerCase(), sealedAt: 1100n },
      reveal: { plaintext: { feed: FEED.toLowerCase(), direction: UP }, revealedAt: 3000n },
      outcome: 'HIT',
    });
  });

  it('maps every scored reason to its outcome', () => {
    const scored = { status: 4, settlement: 2, sealedAt: 1n, revealedAt: 2n, settledAt: 3n, feed: FEED, direction: 1 };
    expect(view(record({ ...scored, reason: 2 }))).toMatchObject({ outcome: 'MISS', settlement: 'Refunded' });
    expect(view(record({ ...scored, reason: 3 }))).toMatchObject({ outcome: 'FLAT' });
    expect(view(record({ ...scored, reason: 4 }))).toMatchObject({ outcome: 'VOID' });
  });

  it('gives a timeout refund no seal, reveal or outcome', () => {
    const v = view(record({ status: 4, settlement: 2, reason: 5, settledAt: 2000n }));
    expect(v).toMatchObject({ status: 'Settled', settlement: 'Refunded', reason: 'NotSealed' });
    expect(v).not.toHaveProperty('seal');
    expect(v).not.toHaveProperty('reveal');
    expect(v).not.toHaveProperty('outcome');
  });

  it('rejects records the contract cannot produce', () => {
    expect(() => view(record({ status: 0 }))).toThrow(/status 0/);
    expect(() => view(record({ status: 9 }))).toThrow(/status 9/);
    expect(() => view(record({ status: 2 }))).toThrow(/sealed call without/);
    expect(() => view(record({ status: 3, sealedAt: 1n }))).toThrow(/revealed call without/);
    expect(() => view(record({ status: 3, sealedAt: 1n, revealedAt: 2n, feed: FEED, direction: 3 }))).toThrow(
      /direction 3/,
    );
    expect(() => view(record({ status: 4, settlement: 0, reason: 1 }))).toThrow(/settlement 0/);
    expect(() => view(record({ status: 4, settlement: 1, reason: 0 }))).toThrow(/reason 0/);
  });
});

describe('enums from events', () => {
  it('maps outcomes and void reasons', () => {
    expect([1, 2, 3, 4].map(outcomeFromContract)).toEqual(['HIT', 'MISS', 'FLAT', 'VOID']);
    expect(() => outcomeFromContract(0)).toThrow();
    expect(voidReasonFromContract(0)).toBeNull();
    expect([1, 2, 3, 4, 5, 6].map(voidReasonFromContract)).toEqual([
      'NonPositive',
      'Overflow',
      'StaleRound',
      'FutureTimestamp',
      'Stalled',
      'OutOfBounds',
    ]);
    expect(() => voidReasonFromContract(7)).toThrow();
  });
});
