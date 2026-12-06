import { DISCLAIMER as CORE_DISCLAIMER, NO_US_NOTICE as CORE_NO_US_NOTICE } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { initialState, type State } from '../src/flow.ts';
import { DBIP_ATTRIBUTION, DISCLAIMER, MOCK_FEED_NOTICE, NO_US_NOTICE } from '../src/notice.ts';
import { renderApp, renderStatus } from '../src/view.ts';
import { checkPageNotice } from '../../x402-server/src/noticeCheck.ts';
import { BUYER, CALL_ID, serverRequirements } from './fixtures.ts';

const FEED = '0x00000000000000000000000000000000000000fe';
const state = (patch: Partial<State>): State => ({ ...initialState(), ...patch });

describe('notice constants', () => {
  it('match the core text verbatim', () => {
    expect(DISCLAIMER).toBe(CORE_DISCLAIMER);
    expect(NO_US_NOTICE).toBe(CORE_NO_US_NOTICE);
  });
});

describe('renderApp: on every screen', () => {
  const screens: [string, State][] = [
    ['start', initialState()],
    ['connected', state({ step: 'connected', account: BUYER, chainId: 84532 })],
    ['blocked', state({ step: 'blocked' })],
  ];

  it.each(screens)('%s shows the disclaimer, the no-US notice, the MOCK FEED notice and the DB-IP credit', (_n, s) => {
    const html = renderApp(s);
    expect(html).toContain(DISCLAIMER);
    expect(html).toContain(NO_US_NOTICE);
    expect(html).toContain(MOCK_FEED_NOTICE);
    expect(html).toContain('MOCK FEED');
    expect(html).toContain(DBIP_ATTRIBUTION);
  });
});

// The no-US-users notice check on the page: every step of the flow, with and without an error or a looked-up call,
// passes the same check the server runs before it serves the page shell (apps/x402-server/src/noticeCheck.ts).
describe('renderApp: the no-US notice check on every step', () => {
  const RECEIPT = { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid' };

  async function everyStep(): Promise<[string, State][]> {
    const requirements = await serverRequirements();
    const connected = { account: BUYER, chainId: 84532, attested: true };
    return [
      ['start', initialState()],
      ['start, with an error', state({ error: 'No wallet found.' })],
      ['connected', state({ step: 'connected', ...connected })],
      ['quoted', state({ step: 'quoted', ...connected, requirements, problems: [] })],
      ['quoted, with problems', state({ step: 'quoted', ...connected, requirements, problems: ['wrong chain'] })],
      ['quoted, the server not taking payments', state({ step: 'quoted', ...connected, requirements, error: 'x' })],
      ['paid', state({ step: 'paid', ...connected, receipt: RECEIPT })],
      ['paid, with its status', state({ step: 'paid', ...connected, receipt: RECEIPT, status: RECEIPT })],
      ['blocked', state({ step: 'blocked' })],
      ['a looked-up call', state({ lookup: { callId: CALL_ID, status: RECEIPT, error: null } })],
      ['busy', state({ busy: true })],
    ];
  }

  it('covers all five steps of the flow', async () => {
    const steps = new Set((await everyStep()).map(([, s]) => s.step));
    expect([...steps].sort()).toEqual(['blocked', 'connected', 'paid', 'quoted', 'start']);
  });

  it('every step passes the check: the no-US notice on its own, and the disclaimer verbatim', async () => {
    for (const [name, s] of await everyStep()) {
      const html = renderApp(s);
      expect(checkPageNotice(html), name).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
      expect(html, name).toContain(`<strong>${NO_US_NOTICE}</strong>`);
      expect(html, name).toContain(MOCK_FEED_NOTICE);
    }
  });

  it('the blocked step says so again in its own words, and offers nothing to buy', () => {
    const html = renderApp(state({ step: 'blocked' }));
    expect(html.split(NO_US_NOTICE).length - 1).toBeGreaterThanOrEqual(3);
    expect(html).not.toMatch(/data-action="(?:connect|quote|pay)"/);
  });
});

describe('renderApp: the buy flow', () => {
  it('start: connect button and the attestation checkbox with the exact sentence', () => {
    const html = renderApp(initialState());
    expect(html).toContain('data-action="connect"');
    expect(html).toContain('I am not a US person');
    expect(html).toMatch(/type="checkbox"[^>]*data-action="attest"/);
  });

  it('connected: the quote button is disabled until the attestation is ticked', () => {
    expect(renderApp(state({ step: 'connected', account: BUYER, chainId: 84532 }))).toMatch(
      /data-action="quote"[^>]*disabled/,
    );
    expect(renderApp(state({ step: 'connected', account: BUYER, chainId: 84532, attested: true }))).not.toMatch(
      /data-action="quote"[^>]*disabled/,
    );
  });

  it('quoted: shows what will be signed (amount, escrow, call id) and a pay button', async () => {
    const req = await serverRequirements();
    const html = renderApp(
      state({ step: 'quoted', account: BUYER, chainId: 84532, attested: true, requirements: req, problems: [] }),
    );
    expect(html).toContain('1.00 test USDC');
    expect(html).toContain(req.payTo);
    expect(html).toContain(CALL_ID);
    expect(html).toContain('data-action="pay"');
  });

  it('quoted with problems: lists them and offers no pay button', async () => {
    const req = await serverRequirements();
    const html = renderApp(
      state({ step: 'quoted', account: BUYER, requirements: req, problems: ['the payee is not the escrow'] }),
    );
    expect(html).toContain('the payee is not the escrow');
    expect(html).not.toContain('data-action="pay"');
  });

  it('paid: shows the receipt', () => {
    const html = renderApp(
      state({
        step: 'paid',
        account: BUYER,
        receipt: { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid' },
      }),
    );
    expect(html).toContain(CALL_ID);
    expect(html).toContain(`0x${'44'.repeat(32)}`);
    expect(html).toContain('data-action="refresh"');
  });

  it('blocked: no buy flow at all', () => {
    const html = renderApp(state({ step: 'blocked' }));
    expect(html).not.toContain('data-action="connect"');
    expect(html).not.toContain('data-action="quote"');
  });

  it('escapes everything that comes from outside (no HTML injection)', () => {
    const html = renderApp(
      state({ step: 'connected', account: '<img src=x onerror=alert(1)>', error: '<script>x</script>' }),
    );
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>x');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });
});

describe('renderStatus', () => {
  const base = {
    callId: CALL_ID,
    chain: 'eip155:84532',
    deadlines: { sealBy: '1700000600' },
    seal: null,
    reveal: null,
    settlement: null,
  };

  it('Paid: waiting for the seal; nothing about the call itself', () => {
    const html = renderStatus({ ...base, status: 'Paid' });
    expect(html).toContain('Paid');
    expect(html).toContain('2023-11-14T22:23:20Z');
    expect(html).not.toContain(FEED);
  });

  it('Sealed: the commitment, the target and revealBy', () => {
    const html = renderStatus({
      ...base,
      status: 'Sealed',
      seal: { commitment: `0x${'cd'.repeat(32)}`, sealedAt: '1700000100' },
      deadlines: { sealBy: '1700000600', target: '1700001900', revealBy: '1700009100', settleBy: '1700095500' },
    });
    expect(html).toContain(`0x${'cd'.repeat(32)}`);
    expect(html).toContain('2023-11-14T22:45:00Z');
  });

  it('Revealed: the feed with the MOCK FEED label and the direction', () => {
    const html = renderStatus({
      ...base,
      status: 'Revealed',
      reveal: { feed: FEED, direction: 'UP', revealedAt: '1700002000' },
    });
    expect(html).toContain(FEED);
    expect(html).toContain('MOCK FEED');
    expect(html).toContain('UP');
  });

  it.each([
    ['PaidToSeller', 'Hit', 'HIT', /paid to the seller/i],
    ['Refunded', 'Miss', 'MISS', /refunded to the buyer/i],
    ['Refunded', 'Flat', 'FLAT', /flat band/i],
    ['Refunded', 'Void', 'VOID', /no usable price/i],
    ['Refunded', 'NotSealed', null, /did not seal/i],
    ['Refunded', 'NotRevealed', null, /not revealed/i],
    ['Refunded', 'NotSettled', null, /not settled/i],
  ])('Settled %s / %s explains the result plainly', (result, reason, outcome, text) => {
    const html = renderStatus({
      ...base,
      status: 'Settled',
      settlement: { result, reason, outcome, settledAt: '1700003000' },
    });
    expect(html).toMatch(text);
  });
});

describe('renderApp: details', () => {
  it('disables buttons while a request is running', () => {
    expect(renderApp(state({ busy: true }))).toMatch(/data-action="connect"[^>]*disabled/);
  });

  it('shows a looked-up call, or why it could not be shown', () => {
    const withStatus = renderApp(
      state({ lookup: { callId: CALL_ID, status: { callId: CALL_ID, status: 'Paid' }, error: null } }),
    );
    expect(withStatus).toContain('class="status"');
    expect(withStatus).toContain(`value="${CALL_ID}"`);
    expect(renderApp(state({ lookup: { callId: 'x', status: null, error: 'No call with this id.' } }))).toContain(
      'No call with this id.',
    );
  });

  it('shows the status under the receipt once refreshed', () => {
    const html = renderApp(
      state({
        step: 'paid',
        receipt: { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid' },
        status: { callId: CALL_ID, status: 'Paid' },
      }),
    );
    expect(html).toContain('class="status"');
  });

  it('falls back to the raw result for an unknown settlement reason', () => {
    expect(
      renderStatus({
        callId: CALL_ID,
        status: 'Settled',
        settlement: { result: 'Refunded', reason: 'Other', outcome: null, settledAt: '1' },
      }),
    ).toContain('Refunded (Other)');
  });
});
