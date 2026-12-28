import { DISCLAIMER as CORE_DISCLAIMER, NO_US_NOTICE as CORE_NO_US_NOTICE } from '@riw/core';
import { describe, expect, it } from 'vitest';
import type { ReferenceJson, StatusJson } from '../src/api.ts';
import { initialState, type State } from '../src/flow.ts';
import { DBIP_ATTRIBUTION, DISCLAIMER, MOCK_FEED_NOTICE, NO_US_NOTICE, REFERENCE_LABEL } from '../src/notice.ts';
import { STOCK_SYMBOLS, type StockSymbol } from '../src/stocks.ts';
import { renderApp, renderStatus } from '../src/view.ts';
import { checkPageNotice } from '../../x402-server/src/noticeCheck.ts';
import { REFERENCE_LABEL as SERVER_REFERENCE_LABEL } from '../../x402-server/src/reference/service.ts';
import { BASE_MAINNET_STOCKS } from '../../x402-server/src/reference/stocks.ts';
import { BUYER, CALL_ID, QUOTE_ID, callIdFor, quoteIdFor, serverReference, serverRequirements } from './fixtures.ts';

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
  const RECEIPT = {
    callId: CALL_ID,
    txHash: `0x${'44'.repeat(32)}`,
    status: 'Paid',
    stock: 'NVDAc',
    quoteId: QUOTE_ID,
  };

  async function everyStep(): Promise<[string, State][]> {
    const requirements = await serverRequirements();
    const connected = { account: BUYER, chainId: 84532, attested: true };
    return [
      ['start', initialState()],
      ['start, with an error', state({ error: 'No wallet found.' })],
      ['start, MSTRc picked', state({ stock: 'MSTRc' })],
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

  // The stock picker (12 Dec 2026): before the quote only; symbols only, no prices or names.
  it.each<[string, State]>([
    ['start', initialState()],
    ['connected', state({ step: 'connected', account: BUYER, chainId: 84532 })],
  ])('%s: a stock picker with the nine stocks, NVDAc picked by default', (_name, s) => {
    const html = renderApp(s);
    expect(html).toMatch(/<select[^>]*data-action="stock"/);
    const options = [...html.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g)];
    expect(options.map((o) => o[1])).toEqual([...STOCK_SYMBOLS]);
    expect(options.map((o) => o[3])).toEqual([...STOCK_SYMBOLS]);
    expect(options.filter((o) => o[2] !== undefined).map((o) => o[1])).toEqual(['NVDAc']);
    expect(html).toContain('test money');
    expect(html).toContain('MOCK FEED');
  });

  it.each([...STOCK_SYMBOLS])('the picker shows %s as picked when it is', (stock) => {
    const html = renderApp(state({ stock }));
    expect(html).toContain(`<option value="${stock}" selected>`);
    expect(html.split(' selected>').length - 1).toBe(1);
  });

  it('the picker says what the stock is for, and nothing it is not', () => {
    const html = renderApp(initialState());
    const picker = html.slice(
      html.indexOf('<label class="stock">'),
      html.indexOf('</label>', html.indexOf('<label class="stock">')),
    );
    expect(picker).toContain('reference data');
    expect(picker).not.toMatch(/\bprice|\bsafe|\$|USD/i);
  });

  it.each<[string, State]>([
    ['quoted', state({ step: 'quoted', account: BUYER, chainId: 84532, problems: [] })],
    ['paid', state({ step: 'paid', receipt: { callId: CALL_ID, txHash: '0x', status: 'Paid' } })],
    ['blocked', state({ step: 'blocked' })],
  ])('%s: no stock picker (the stock is fixed once a quote is asked for)', (_name, s) => {
    expect(renderApp(s)).not.toContain('data-action="stock"');
  });

  it('quoted: names the stock the call is tagged with', async () => {
    const req = await serverRequirements('AMZNc');
    const html = renderApp(
      state({
        step: 'quoted',
        account: BUYER,
        chainId: 84532,
        attested: true,
        stock: 'AMZNc',
        requirements: req,
        problems: [],
      }),
    );
    expect(html).toContain('<dt>Stock</dt><dd>AMZNc');
  });

  it('paid: names the stock and the quote id (the seller agent is given it)', () => {
    const html = renderApp(
      state({
        step: 'paid',
        receipt: { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid', stock: 'NVDAc', quoteId: QUOTE_ID },
      }),
    );
    expect(html).toContain('tagged NVDAc');
    expect(html).toContain(QUOTE_ID);
  });

  it('escapes the stock and the quote id of a receipt', () => {
    const x = '<img src=x onerror=alert(1)>';
    const html = renderApp(
      state({ step: 'paid', receipt: { callId: CALL_ID, txHash: '0x', status: 'Paid', stock: x, quoteId: x } }),
    );
    expect(html).not.toContain('<img');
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
// page still says so. Since the stock picker (12 Dec 2026) it is the entry of the stock the call is tagged with.
describe('renderStatus: reference data next to a call (R2, Base mainnet, read-only)', () => {
  const TSLA_TOKEN = '0xb2000000000000000000001e800a7f5189430cD0';
  const TSLA_NAV_FEED = '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4';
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

  it('a revealed call: the reference token of its stock and its NAV value, labelled; the call stays on the mock feed', async () => {
    const html = renderStatus(revealed(), await serverReference(), 'TSLAc');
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

  it('the stock picks the entry, whatever mock feed the call is revealed on', async () => {
    const reference = await serverReference();
    expect(renderStatus(revealed('0x00000000000000000000000000000000000000aa'), reference, 'TSLAc')).toContain(
      TSLA_TOKEN,
    );
    const google = renderStatus(revealed(), reference, 'GOOGLc');
    expect(google).toContain('GOOGLc');
    expect(google).not.toContain('TSLAc');
  });

  it('a stock the reference data has no entry for: says reference data is unavailable for it, and nothing else', async () => {
    const html = renderStatus(revealed(), await serverReference(), 'AAPLc');
    expect(block(html)).toBe(
      `<section class="reference"><h3>${REFERENCE_LABEL}</h3><p>Reference data is unavailable for AAPLc: the server has none for it.</p></section>`,
    );
    expect(html).toContain('MOCK FEED (synthetic prices, not market data)');
  });

  it('the stock says nothing about the sealed call (T7): the block is the same before and after reveal', async () => {
    const reference = await serverReference();
    const sealed: StatusJson = {
      callId: CALL_ID,
      status: 'Sealed',
      seal: { commitment: `0x${'cd'.repeat(32)}`, sealedAt: '1700000100' },
    };
    const before = renderStatus(paid, reference, 'GOOGLc');
    expect(before).toContain('GOOGLc');
    for (const other of ['TSLAc', 'RKTc', FEED]) expect(block(before)).not.toContain(other);
    expect(block(before)).toBe(block(renderStatus(sealed, reference, 'GOOGLc')));
    expect(block(before)).toBe(block(renderStatus(revealed(), reference, 'GOOGLc')));
  });

  // All ten stocks asked for, against the recording of 12 Dec 2026. SPXCc is not on the picker, so it has no entry:
  // the block says that reference data is unavailable for it (28 Dec 2026: no silent blank).
  it.each<[string, string | null, string | null]>([
    ['NVDAc', 'NVIDIA', '127.97880785'],
    ['AAPLc', 'Apple', '339.64321883'],
    ['METAc', 'Meta', '688.18587968'],
    ['GOOGLc', 'Alphabet', '269.58662782'],
    ['AMZNc', 'Amazon', '253.01999999'],
    ['TSLAc', 'Tesla', '350.40999999'],
    ['MSFTc', 'Microsoft', '441.79749638'],
    ['SPXCc', null, null],
    ['SNDKc', 'Sandisk', '689.83999992'],
    ['MSTRc', 'Strategy', '61.515'],
  ])('%s: its own entry beside the call', async (stock, name, nav) => {
    const reference = await serverReference('fresh', 'stocks');
    const html = renderStatus(paid, reference, stock);
    if (name === null || nav === null) {
      const shown = block(html);
      expect(shown).toContain(`<h3>${REFERENCE_LABEL}</h3>`);
      expect(shown).toContain(`Reference data is unavailable for ${stock}: the server has none for it.`);
      expect(shown).not.toContain('Read at');
      return;
    }
    const token = BASE_MAINNET_STOCKS.find((x) => x.stock === stock)?.token;
    if (token === undefined) throw new Error(`no token for ${stock}`);
    const shown = block(html);
    for (const part of [stock, name, nav, 'read on-chain with eth_call', 'Read at 2026-12-12T10:11:41Z']) {
      expect(shown).toContain(part);
    }
    expect(shown.toLowerCase()).toContain(token.toLowerCase());
    for (const other of STOCK_SYMBOLS.filter((x) => x !== stock)) expect(shown).not.toContain(`${other} (`);
  });

  it('stale: marked STALE, with the time the data was read', async () => {
    const html = renderStatus(revealed(), await serverReference('stale'), 'TSLAc');
    expect(html).toContain('<strong>STALE:</strong>');
    expect(html).toContain('This is the data read at 2026-12-07T14:02:23Z.');
    expect(html).toContain('371.335');
  });

  it('the NAV value from the API when the RPC does not answer', async () => {
    const html = renderStatus(revealed(), await serverReference('rpc down'), 'TSLAc');
    expect(html).toContain('371.335');
    expect(html).toContain('from the Tokenized Stocks API');
    expect(html).not.toContain('eth_call');
  });

  it('unavailable: says so, and nothing else', async () => {
    const html = block(renderStatus(revealed(), await serverReference('unavailable'), 'TSLAc'));
    expect(html).toContain(REFERENCE_LABEL);
    expect(html).toContain('Reference data is unavailable right now.');
    expect(html).not.toContain('Read at');
  });

  it('a token without a NAV feed, a NAV feed without a value, and a token the API does not list', async () => {
    const reference = await serverReference();
    expect(renderStatus(revealed(), reference, 'RKTc')).toContain('No NAV feed for this token.');
    const tsla = reference.entries[0];
    if (tsla === undefined || tsla.token === null) throw new Error('fixture');
    const token = tsla.token;
    const change = (patch: Partial<typeof tsla>): ReferenceJson => ({ ...reference, entries: [{ ...tsla, ...patch }] });
    const noValue = renderStatus(revealed(), change({ nav: null }), 'TSLAc');
    expect(noValue).toContain(`No NAV value from the feed <code>${TSLA_NAV_FEED}</code>.`);
    const unlisted = renderStatus(revealed(), change({ token: null, nav: null }), 'TSLAc');
    expect(unlisted).toContain('TSLAc: its reference token is not listed by the Tokenized Stocks API.');
    expect(unlisted).not.toContain('Tesla');
    const noMultiplier = renderStatus(revealed(), change({ token: { ...token, multiplier: null } }), 'TSLAc');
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
        { ...tsla, stock: x },
      ],
    };
    for (const html of [renderStatus(revealed(), hostile, 'TSLAc'), renderStatus(paid, hostile, x)]) {
      expect(html).not.toContain('<img');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    }
  });

  it('without reference data the status is exactly as before', () => {
    expect(renderStatus(revealed(), null, 'TSLAc')).toBe(renderStatus(revealed()));
    expect(renderStatus(paid, null, 'TSLAc')).not.toContain(REFERENCE_LABEL);
  });

  // 28 Dec 2026: a call shown without its reference data says so, and why; never a silent blank.
  it('reference data, but no stock for the call: says reference data is unavailable, and why', async () => {
    const reference = await serverReference();
    for (const html of [renderStatus(revealed(), reference, null), renderStatus(revealed(), reference)]) {
      const shown = block(html);
      expect(shown).toContain(`<h3>${REFERENCE_LABEL}</h3>`);
      expect(shown).toContain(
        'Reference data is unavailable for this call: its receipt does not name the stock it is tagged with.',
      );
      expect(shown).not.toContain('Read at');
      expect(html.startsWith(renderStatus(revealed()))).toBe(true);
    }
  });
});

describe('renderApp: reference data next to each call shown', () => {
  const RECEIPT = {
    callId: CALL_ID,
    txHash: `0x${'44'.repeat(32)}`,
    status: 'Paid',
    stock: 'TSLAc',
    quoteId: QUOTE_ID,
  };
  const REVEALED = { callId: CALL_ID, status: 'Revealed', reveal: { feed: FEED, direction: 'UP', revealedAt: '1' } };

  const LOOKUP_UNAVAILABLE =
    'Reference data is unavailable for a call looked up by its id: the stock it is tagged with is in its quote id, on its receipt.';
  const lookupOf = (html: string) => html.slice(html.indexOf('<section class="lookup">'));

  it('beside the paid call, for its stock; a looked-up call says reference data is unavailable, and why', async () => {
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
    expect(html.indexOf(REFERENCE_LABEL)).toBeLessThan(html.indexOf('<section class="lookup">'));
    expect(html.slice(0, html.indexOf('<section class="lookup">'))).toContain('Read at');
    const lookup = lookupOf(html);
    expect(lookup).toContain(`<h3>${REFERENCE_LABEL}</h3><p>${LOOKUP_UNAVAILABLE}</p>`);
    expect(lookup).not.toContain('Read at');
    expect(checkPageNotice(html)).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
    expect(html).toContain(MOCK_FEED_NOTICE);
    expect(html).toContain(DISCLAIMER);
  });

  // 28 Dec 2026: a looked-up call is never a silent blank, whatever the server has, reference data off (the default)
  // included. The lookup has the call id only.
  it.each<['off (the default)' | 'fresh' | 'stale' | 'unavailable']>([
    ['off (the default)'],
    ['fresh'],
    ['stale'],
    ['unavailable'],
  ])('reference data %s: a looked-up call says reference data is unavailable, and why', async (when) => {
    const reference = when === 'off (the default)' ? null : await serverReference(when);
    const html = renderApp(state({ lookup: { callId: CALL_ID, status: REVEALED, error: null }, reference }));
    const lookup = lookupOf(html);
    expect(lookup.split(LOOKUP_UNAVAILABLE).length - 1).toBe(1);
    expect(lookup).toContain(`<h3>${REFERENCE_LABEL}</h3>`);
    for (const shown of ['Read at', 'STALE', 'unavailable right now', 'NAV value']) expect(lookup).not.toContain(shown);
    expect(checkPageNotice(html)).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
  });

  it('no looked-up status yet, or an error: no reference line', async () => {
    const reference = await serverReference();
    for (const lookup of [
      { callId: 'x', status: null, error: 'No call with this id.' },
      { callId: CALL_ID, status: null, error: null },
    ]) {
      expect(renderApp(state({ lookup, reference }))).not.toContain(REFERENCE_LABEL);
    }
  });

  it('a paid call without a stock on its receipt: says reference data is unavailable, and why', async () => {
    const reference = await serverReference();
    const html = renderApp(
      state({ step: 'paid', receipt: { callId: CALL_ID, txHash: '0x', status: 'Paid' }, status: REVEALED, reference }),
    );
    expect(html).toContain(
      `<h3>${REFERENCE_LABEL}</h3><p>Reference data is unavailable for this call: its receipt does not name the stock it is tagged with.</p>`,
    );
  });

  it('reference data off (the default): the paid call shows none, as in R2', () => {
    const html = renderApp(state({ step: 'paid', receipt: RECEIPT, status: REVEALED, reference: null }));
    expect(html.slice(0, html.indexOf('<section class="lookup">'))).not.toContain(REFERENCE_LABEL);
  });

  it('no call on screen: no reference data either', async () => {
    const reference = await serverReference();
    expect(renderApp(state({ reference }))).not.toContain(REFERENCE_LABEL);
    expect(renderApp(state({ step: 'blocked', reference }))).not.toContain(REFERENCE_LABEL);
  });
});

// Decided on 28 Dec 2026: the public video names no real ticker. In recording mode (the server's RECORDING=on marks the
// page) no screen shows a stock symbol or a company name: no picker, no Stock row, no tag on the receipt and no
// reference data. The call is still tagged, and its quote id is still on the receipt for the seller agent.
describe('renderApp: recording mode (decided on 28 Dec 2026)', () => {
  const TICKERS = [...STOCK_SYMBOLS, 'SPXCc', 'SPCXc'].flatMap((s) => [s, s.slice(0, -1)]);
  const tickersIn = (html: string) => TICKERS.filter((t) => new RegExp(`\\b${t}\\b`).test(html));
  const connected = { account: BUYER, chainId: 84532, attested: true };

  async function screens(stock: StockSymbol, recording: boolean): Promise<[string, State][]> {
    const requirements = await serverRequirements(stock);
    // Reference data is off in recording mode (the server refuses both); the page shows none even if it had some.
    const reference = await serverReference('fresh', 'stocks');
    const callId = callIdFor(stock);
    const receipt = { callId, txHash: `0x${'44'.repeat(32)}`, status: 'Paid', stock, quoteId: quoteIdFor(stock) };
    const status: StatusJson = { callId, status: 'Revealed', reveal: { feed: FEED, direction: 'UP', revealedAt: '1' } };
    const mode = { recording, stock, reference };
    return [
      ['start', state({ ...mode })],
      ['connected', state({ ...mode, step: 'connected', ...connected })],
      ['quoted', state({ ...mode, step: 'quoted', ...connected, requirements, problems: [] })],
      ['paid', state({ ...mode, step: 'paid', ...connected, receipt })],
      ['paid, with its status', state({ ...mode, step: 'paid', ...connected, receipt, status })],
      ['a looked-up call', state({ ...mode, lookup: { callId, status, error: null } })],
    ];
  }

  it.each(STOCK_SYMBOLS.map((s) => [s]))('a call tagged %s: no screen names a ticker or a company', async (stock) => {
    const reference = await serverReference('fresh', 'stocks');
    const names = reference.entries.flatMap((x) => (x.token === null ? [] : [x.token.name, x.token.symbol]));
    expect(names.length).toBe(2 * STOCK_SYMBOLS.length);
    for (const [name, s] of await screens(stock, true)) {
      const html = renderApp(s);
      expect(tickersIn(html), name).toEqual([]);
      for (const company of names) expect(html, `${name}: ${company}`).not.toContain(company);
      expect(html, name).not.toContain('data-action="stock"');
      expect(html, name).not.toContain('Read at');
      expect(checkPageNotice(html), name).toEqual({ verdict: 'allowed', text: 'Allowed: within your limits' });
    }
  });

  it('still shows what the demo needs: the quote, the quote id on the receipt, and the lookup line', async () => {
    const [, , quoted, , paid, lookedUp] = await screens('NVDAc', true);
    if (quoted === undefined || paid === undefined || lookedUp === undefined) throw new Error('screens');
    expect(renderApp(quoted[1])).toContain('1.00 test USDC');
    expect(renderApp(quoted[1])).toContain('data-action="pay"');
    expect(renderApp(paid[1])).toContain(`Quote id <code>${quoteIdFor('NVDAc')}</code>`);
    expect(renderApp(lookedUp[1])).toContain('Reference data is unavailable for a call looked up by its id');
  });

  it('out of recording mode the same screens do name the stock (so the check above can fail)', async () => {
    const shown = (await screens('MSTRc', false)).map(([, s]) => renderApp(s));
    for (const html of shown.slice(0, 5)) expect(tickersIn(html)).toContain('MSTRc');
    expect(shown[0]).toContain('data-action="stock"');
  });
});
