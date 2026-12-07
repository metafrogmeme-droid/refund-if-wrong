import { DISCLAIMER as CORE_DISCLAIMER, NO_US_NOTICE as CORE_NO_US_NOTICE } from '@riw/core';
import { describe, expect, it } from 'vitest';
import type { ReferenceJson, StatusJson } from '../src/api.ts';
import { initialState, type State } from '../src/flow.ts';
import { DBIP_ATTRIBUTION, DISCLAIMER, MOCK_FEED_NOTICE, NO_US_NOTICE, REFERENCE_LABEL } from '../src/notice.ts';
import { renderApp, renderStatus } from '../src/view.ts';
import { checkPageNotice } from '../../x402-server/src/noticeCheck.ts';
import { REFERENCE_LABEL as SERVER_REFERENCE_LABEL } from '../../x402-server/src/reference/service.ts';
import { BUYER, CALL_ID, serverReference, serverRequirements } from './fixtures.ts';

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

// R2: reference data from Base mainnet (read-only) next to each call. The call still settles on its mock feed, and the
// page still says so.
describe('renderStatus: reference data next to a call (R2, Base mainnet, read-only)', () => {
  const TSLA_TOKEN = '0xb2000000000000000000001e800a7f5189430cD0';
  const TSLA_NAV_FEED = '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4';
  const RKT_FEED = '0x00000000000000000000000000000000000000fc';
  const revealed = (feed = FEED): StatusJson => ({
    callId: CALL_ID,
    status: 'Revealed',
    reveal: { feed, direction: 'UP', revealedAt: '1700002000' },
  });
  const paid: StatusJson = { callId: CALL_ID, status: 'Paid', deadlines: { sealBy: '1700000600' } };
  const block = (html: string) => html.slice(html.indexOf('<section class="reference">'));

  it("the label is the server's, word for word", () => {
    expect(REFERENCE_LABEL).toBe('Reference data (Base mainnet, read-only)');
    expect(REFERENCE_LABEL).toBe(SERVER_REFERENCE_LABEL);
  });

  it('a revealed call: the reference token of its mock feed and its NAV value, labelled; the call stays on the mock feed', async () => {
    const html = renderStatus(revealed(), await serverReference());
    expect(html).toContain(`<h3>${REFERENCE_LABEL}</h3>`);
    expect(html).toContain('MOCK FEED (synthetic prices, not market data)');
    for (const part of [
      'TSLAc',
      'Tesla Inc.',
      TSLA_TOKEN,
      'multiplier 1',
      '371.335',
      '2026-12-07T13:58:35Z',
      TSLA_NAV_FEED,
    ]) {
      expect(html).toContain(part);
    }
    expect(html).toContain('read on-chain with eth_call');
    expect(html).toContain('Read at 2026-12-07T14:02:23Z');
    expect(html).toContain('For reference only: the call settles on its mock feed, not on this value.');
    expect(html).toContain('not a bid, ask or execution price');
    expect(html).toContain('Not affiliated with or endorsed by Base, Coinbase or the issuer.');
    expect(html.indexOf('MOCK FEED (synthetic prices')).toBeLessThan(html.indexOf(REFERENCE_LABEL));
    expect(html).not.toContain('GOOGLc');
    expect(html).not.toContain('RKTc');
    expect(html).not.toMatch(/STALE/);
  });

  it('matches the revealed feed whatever its letter case', async () => {
    expect(renderStatus(revealed(FEED.toUpperCase().replace('0X', '0x')), await serverReference())).toContain('TSLAc');
  });

  it('a revealed mock feed without a reference token: no reference block', async () => {
    const html = renderStatus(revealed('0x00000000000000000000000000000000000000aa'), await serverReference());
    expect(html).not.toContain(REFERENCE_LABEL);
    expect(html).toContain('MOCK FEED (synthetic prices, not market data)');
  });

  it("before reveal the call's feed is hidden (T7): every mock feed with a reference token, the same for every call", async () => {
    const reference = await serverReference();
    const sealed: StatusJson = {
      callId: `0x${'99'.repeat(32)}`,
      status: 'Sealed',
      seal: { commitment: `0x${'cd'.repeat(32)}`, sealedAt: '1700000100' },
    };
    const a = renderStatus(paid, reference);
    for (const part of ['TSLAc', 'GOOGLc', 'RKTc', 'stays hidden until reveal']) expect(a).toContain(part);
    expect(block(a)).toBe(block(renderStatus(sealed, reference)));
  });

  it('stale: marked STALE, with the time the data was read', async () => {
    const html = renderStatus(revealed(), await serverReference('stale'));
    expect(html).toContain('<strong>STALE:</strong>');
    expect(html).toContain('This is the data read at 2026-12-07T14:02:23Z.');
    expect(html).toContain('371.335');
  });

  it('the NAV value from the API when the RPC does not answer', async () => {
    const html = renderStatus(revealed(), await serverReference('rpc down'));
    expect(html).toContain('371.335');
    expect(html).toContain('from the Tokenized Stocks API');
    expect(html).not.toContain('eth_call');
  });

  it('unavailable: says so, and nothing else', async () => {
    const html = block(renderStatus(revealed(), await serverReference('unavailable')));
    expect(html).toContain(REFERENCE_LABEL);
    expect(html).toContain('Reference data is unavailable right now.');
    expect(html).not.toContain('Read at');
  });

  it('a token without a NAV feed, a NAV feed without a value, and a token the API does not list', async () => {
    const reference = await serverReference();
    expect(renderStatus(revealed(RKT_FEED), reference)).toContain('No NAV feed for this token.');
    const tsla = reference.entries[0];
    if (tsla === undefined || tsla.token === null) throw new Error('fixture');
    const token = tsla.token;
    const change = (patch: Partial<typeof tsla>): ReferenceJson => ({ ...reference, entries: [{ ...tsla, ...patch }] });
    const noValue = renderStatus(revealed(), change({ nav: null }));
    expect(noValue).toContain(`No NAV value from the feed <code>${TSLA_NAV_FEED}</code>.`);
    const unlisted = renderStatus(revealed(), change({ token: null, nav: null }));
    expect(unlisted).toContain('Its reference token is not listed by the Tokenized Stocks API.');
    expect(unlisted).not.toContain('TSLAc');
    const noMultiplier = renderStatus(revealed(), change({ token: { ...token, multiplier: null } }));
    expect(noMultiplier).toContain('TSLAc');
    expect(noMultiplier).not.toContain('multiplier');
  });

  it('escapes everything that comes from the reference data', async () => {
    const reference = await serverReference();
    const x = '<img src=x onerror=alert(1)>';
    const tsla = reference.entries[0];
    if (tsla === undefined) throw new Error('fixture');
    const hostile: ReferenceJson = {
      ...reference,
      state: 'stale',
      fetchedAt: x,
      entries: [
        {
          ...tsla,
          token: { address: x, symbol: x, name: x, multiplier: x },
          navFeed: x,
          nav: { value: x, updatedAt: x, from: 'eth_call' },
        },
        { ...tsla, feed: x },
      ],
    };
    for (const html of [renderStatus(revealed(), hostile), renderStatus(paid, hostile)]) {
      expect(html).not.toContain('<img');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    }
  });

  it('without reference data the status is exactly as before', () => {
    expect(renderStatus(revealed(), null)).toBe(renderStatus(revealed()));
    expect(renderStatus(paid, null)).not.toContain(REFERENCE_LABEL);
  });
});

describe('renderApp: reference data next to each call shown', () => {
  const RECEIPT = { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid' };
  const REVEALED = { callId: CALL_ID, status: 'Revealed', reveal: { feed: FEED, direction: 'UP', revealedAt: '1' } };

  it('beside the paid call and a looked-up call; every notice is still there and the page check passes', async () => {
    const reference = await serverReference();
    const html = renderApp(
      state({
        step: 'paid',
        receipt: RECEIPT,
        status: REVEALED,
        lookup: { callId: CALL_ID, status: REVEALED, error: null },
        reference,
      }),
    );
    expect(html.split(`<h3>${REFERENCE_LABEL}</h3>`).length - 1).toBe(2);
    expect(checkPageNotice(html)).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
    expect(html).toContain(MOCK_FEED_NOTICE);
    expect(html).toContain(DISCLAIMER);
  });

  it('no call on screen: no reference data either', async () => {
    const reference = await serverReference();
    expect(renderApp(state({ reference }))).not.toContain(REFERENCE_LABEL);
    expect(renderApp(state({ step: 'blocked', reference }))).not.toContain(REFERENCE_LABEL);
  });
});
