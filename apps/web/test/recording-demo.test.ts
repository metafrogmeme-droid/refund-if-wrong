// docs/DEMO.md step 6 (recording mode, decided on 28 Dec 2026) against the code that does what it says about the
// reference data: the recording server's settings, its reference data route, and the page's lookup. Tests only
// (1 Jan 2027). Offline: the server runs on a local socket and never reads a chain, holds no key, and the looked-up
// call's status is a fake. If the run sheet or the code changes, this fails until the two agree again.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { describeRecording, loadConfig } from '../../x402-server/src/config.ts';
import { type RunningServer, startServer } from '../../x402-server/src/server.ts';
import type { Fetch, ReferenceJson, StatusJson } from '../src/api.ts';
import { type State, createFlow, initialState } from '../src/flow.ts';
import { LOOKUP_REFERENCE_UNAVAILABLE, REFERENCE_LABEL } from '../src/notice.ts';
import { STOCK_SYMBOLS, type StockSymbol } from '../src/stocks.ts';
import { renderApp } from '../src/view.ts';
import { BUYER, callIdFor, quoteIdFor, serverReference } from './fixtures.ts';

const DEMO = readFileSync(new URL('../../../docs/DEMO.md', import.meta.url), 'utf8');
const STEP_6_START = DEMO.indexOf('6. **Recording mode');
/** Step 6 of "Before recording", up to the next heading; empty if the run sheet has no such step. */
const STEP_6 = STEP_6_START < 0 ? '' : DEMO.slice(STEP_6_START, DEMO.indexOf('\n## ', STEP_6_START));

// The recording server as step 6 runs it: RECORDING=on, and REFERENCE_DATA unset or off. Base Sepolia (testnet),
// no key, the country from an edge header, and a chain endpoint that nothing here reads.
const WEB_DIR = fileURLToPath(new URL('../', import.meta.url));
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const DEPLOYMENT = JSON.stringify({
  chainId: 84532,
  escrow: A(1),
  usdc: A(2),
  seller: A(3),
  quoteSigner: A(4),
  pusher: A(5),
  owner: A(6),
  feeds: [{ address: A(7), label: 'STOCK-A / USD' }],
  deployBlock: '1',
});
const readText = (path: string) => (path === 'deployment.json' ? DEPLOYMENT : readFileSync(path, 'utf8'));
const recordingEnv = (REFERENCE_DATA?: string) => ({
  DEPLOYMENT_FILE: 'deployment.json',
  GEO_SOURCE: 'edge-header',
  GEO_EDGE_HEADER: 'cf-ipcountry',
  PORT: '0',
  RPC_URL: 'http://127.0.0.1:1',
  WEB_DIR,
  RECORDING: 'on',
  ...(REFERENCE_DATA === undefined ? {} : { REFERENCE_DATA }),
});
const DE = 'DE';

const TICKERS = [...STOCK_SYMBOLS, 'SPXCc', 'SPCXc'].flatMap((s) => [s, s.slice(0, -1)]);
const tickersIn = (html: string) => TICKERS.filter((t) => new RegExp(`\\b${t}\\b`).test(html));
/** Every reference block on a page. */
const referenceBlocks = (html: string) => html.match(/<section class="reference">.*?<\/section>/gs) ?? [];
/** The one block step 6 allows on the recording page: the lookup says reference data is unavailable, and why. */
const LOOKUP_BLOCK = `<section class="reference"><h3>${REFERENCE_LABEL}</h3><p>${LOOKUP_REFERENCE_UNAVAILABLE}</p></section>`;
/**
 * What the reference data would show: each token's address, symbol, name and multiplier, its NAV feed, value and
 * times. Values shorter than 5 characters (a multiplier of "1") could be any text on the page, so they are left out.
 */
const valuesOf = (ref: ReferenceJson) =>
  ref.entries
    .flatMap((x) => [
      ...(x.token === null ? [] : Object.values(x.token).filter((v): v is string => typeof v === 'string')),
      ...(x.navFeed === null ? [] : [x.navFeed]),
      ...(x.nav === null ? [] : [x.nav.value, x.nav.updatedAt]),
      x.fetchedAt,
    ])
    .filter((v) => v.length >= 5);
const statusOf = (callId: string): StatusJson => ({ callId, status: 'Paid', deadlines: { sealBy: '1700000600' } });

describe('docs/DEMO.md step 6: what it says about the reference data (recording mode, 28 Dec 2026)', () => {
  it('says what the tests below check', () => {
    for (const claim of [
      "runs with `RECORDING=on`, and with `REFERENCE_DATA` unset or `off`: it refuses both at once, because the reference data names the stock's token",
      'It marks the page, which then shows no stock picker, no "Stock" row on the quote, no stock on the receipt and no reference data.',
      'the server prints `recording mode: on` when it starts',
      '**Still on screen:** the quote id, on the receipt',
      "Its first 8 bytes are the stock's tag in hex",
    ]) {
      expect(STEP_6).toContain(claim);
    }
  });

  it.each([['unset'], ['off']])(
    'REFERENCE_DATA %s with RECORDING=on: recording mode with no reference data, and the startup line step 6 quotes',
    (value) => {
      const config = loadConfig(recordingEnv(value === 'unset' ? undefined : value), readText);
      expect(config.recording).toBe(true);
      expect(config).not.toHaveProperty('reference');
      const quoted = /the server prints `([^`]+)` when it starts/.exec(STEP_6)?.[1];
      expect(quoted).toBe('recording mode: on');
      // main.ts prints describeRecording(config.recording === true) when it starts.
      const line = describeRecording(config.recording === true);
      expect(line.slice(0, quoted?.length ?? 0)).toBe(quoted);
      expect(tickersIn(line)).toEqual([]);
    },
  );

  it("REFERENCE_DATA=on with RECORDING=on: refused, and the reason holds (the data names each stock's token)", async () => {
    expect(() => loadConfig(recordingEnv('on'), readText)).toThrow(/^RECORDING=on needs REFERENCE_DATA off/);
    const reference = await serverReference('fresh', 'stocks');
    for (const stock of STOCK_SYMBOLS) {
      const entry = reference.entries.find((x) => x.stock === stock);
      expect(entry?.token?.symbol, stock).toBe(stock);
      expect(entry?.token?.name, stock).not.toBe('');
    }
  });
});

describe('the recording server and the page: a looked-up call says reference data is unavailable, once', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('started from step 6 settings: the page is marked, there is no reference data, and the lookup shows one line', async () => {
    const running = await startServer(loadConfig(recordingEnv(), readText));
    server = running;
    const page = await (await fetch(`${running.url}/`, { headers: { 'cf-ipcountry': DE } })).text();
    // main.ts turns recording mode on from this mark (root.dataset.recording === 'on').
    const mark = /<div id="app" data-recording="(\w+)">/.exec(page)?.[1];
    expect(mark).toBe('on');
    expect((await fetch(`${running.url}/reference`, { headers: { 'cf-ipcountry': DE } })).status).toBe(404);

    // The page's own code against that server; only the call's status (a chain read) is a fake.
    const callId = callIdFor('MSTRc');
    const pageFetch: Fetch = (input, init) => {
      if (input === `/calls/${callId}`) return Promise.resolve(Response.json(statusOf(callId)));
      const headers = new Headers(init?.headers);
      headers.set('cf-ipcountry', DE);
      return fetch(`${running.url}${input}`, { ...init, headers });
    };
    const flow = createFlow({ fetch: pageFetch, wallet: null, onChange: () => undefined, recording: mark === 'on' });
    // As main.ts does: the reference data is loaded when the page starts, and again after each lookup.
    await flow.loadReference();
    await flow.lookup(callId);
    await flow.loadReference();
    expect(flow.state).toMatchObject({ recording: true, reference: null });
    expect(flow.state.lookup).toEqual({ callId, status: statusOf(callId), error: null });

    const html = renderApp(flow.state);
    expect(referenceBlocks(html)).toEqual([LOOKUP_BLOCK]);
    expect(tickersIn(html)).toEqual([]);
  });

  // The server refuses REFERENCE_DATA with RECORDING, but the page does not rely on that: whatever reference data it
  // holds, the recording page shows none of it. The lookup's line is the only reference block, beside a paid call too.
  const WHEN = ['off', 'fresh', 'stale', 'unavailable'] as const;
  it.each(STOCK_SYMBOLS.flatMap((stock) => WHEN.map((when) => [stock, when] as const)))(
    'a call tagged %s, reference data %s on the page: only the lookup line, no value, and the quote id in hex',
    async (stock: StockSymbol, when: (typeof WHEN)[number]) => {
      const reference = when === 'off' ? null : await serverReference(when, 'stocks');
      const callId = callIdFor(stock);
      const quoteId = quoteIdFor(stock);
      const receipt = { callId, txHash: `0x${'44'.repeat(32)}`, status: 'Paid', stock, quoteId };
      const page: State = {
        ...initialState(),
        recording: true,
        stock,
        reference,
        step: 'paid',
        account: BUYER,
        chainId: 84532,
        attested: true,
        receipt,
        status: statusOf(callId),
        lookup: { callId, status: statusOf(callId), error: null },
      };
      const html = renderApp(page);
      expect(referenceBlocks(html)).toEqual([LOOKUP_BLOCK]);
      expect(tickersIn(html)).toEqual([]);
      const values = valuesOf(await serverReference('fresh', 'stocks'));
      expect(values.length).toBeGreaterThanOrEqual(6 * STOCK_SYMBOLS.length);
      for (const value of values) {
        expect(html.toLowerCase(), value).not.toContain(value.toLowerCase());
      }
      // Step 6 "Still on screen": the quote id, whose first 8 bytes are the stock's tag in hex, not a readable symbol.
      expect(html).toContain(`Quote id <code>${quoteId}</code>`);
      expect(quoteId.slice(2, 18)).toBe(Buffer.from(stock.padEnd(8, '\0'), 'latin1').toString('hex'));

      // Out of recording mode the same page does show the reference data beside the paid call (so this can fail).
      if (when === 'fresh') {
        const shown = renderApp({ ...page, recording: false });
        expect(referenceBlocks(shown)).toHaveLength(2);
        expect(tickersIn(shown)).toContain(stock);
      }
    },
  );
});
