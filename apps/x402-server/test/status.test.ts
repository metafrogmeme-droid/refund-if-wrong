import { describe, expect, it } from 'vitest';
import { statusBody } from '../src/status.ts';
import { CALL_ID, FEED, SALT_LIKE, VIEWS, seal } from './fixtures/views.ts';

describe('statusBody', () => {
  it('shows a paid call with its seal deadline only', () => {
    const body = statusBody(VIEWS.paid, 'eip155:84532');
    expect(body).toMatchObject({
      callId: CALL_ID,
      chain: 'eip155:84532',
      status: 'Paid',
      terms: { amount: '1000000', horizon: '1800', flatBandBps: '10' },
      paidAt: '1000',
      deadlines: { sealBy: '1600' },
      seal: null,
      reveal: null,
      settlement: null,
    });
    expect(body.deadlines).not.toHaveProperty('target');
  });

  it('shows the commitment and every deadline once sealed', () => {
    expect(statusBody(VIEWS.sealed, 'eip155:84532')).toMatchObject({
      status: 'Sealed',
      seal: { commitment: seal.commitment, sealedAt: '1100' },
      deadlines: { sealBy: '1600', target: '2900', revealBy: '10100', settleBy: '96500' },
      reveal: null,
    });
  });

  it('shows the plaintext call only after reveal', () => {
    expect(statusBody(VIEWS.revealed, 'eip155:84532')).toMatchObject({
      status: 'Revealed',
      reveal: { feed: FEED, direction: 'UP', revealedAt: '3000' },
    });
    expect(statusBody(VIEWS.settledHit, 'eip155:84532')).toMatchObject({
      status: 'Settled',
      seal: { commitment: seal.commitment },
      reveal: { feed: FEED, direction: 'DOWN' },
      settlement: { result: 'PaidToSeller', reason: 'Hit', outcome: 'HIT', settledAt: '3100' },
    });
  });

  it('gives a timeout refund no outcome', () => {
    expect(statusBody(VIEWS.refundedUnsealed, 'eip155:84532')).toMatchObject({
      settlement: { result: 'Refunded', reason: 'NotSealed', outcome: null },
      seal: null,
      reveal: null,
    });
  });

  it('never carries the feed, direction or a salt before reveal (threat model T7)', () => {
    for (const key of ['paid', 'sealed'] as const) {
      const text = JSON.stringify(statusBody(VIEWS[key], 'eip155:84532'));
      expect(text).not.toContain(FEED);
      expect(text).not.toMatch(/"direction"|"salt"|"feed"/);
      expect(text).not.toContain(SALT_LIKE);
    }
  });
});
