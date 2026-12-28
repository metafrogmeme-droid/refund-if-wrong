// The no-US-users notice check, on the page and on the API. The Quest does not accept projects that enable trading for
// US users: this one enables no trading, blocks US persons, and never serves a page or sends an answer without the
// notice "Not available to US persons." and the disclaimer.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISCLAIMER, type Hex, NO_US_NOTICE } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { ATTESTATION_HEADER, ATTESTATION_TEXT, type AppDeps, createApp } from '../src/app.ts';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { createCountryResolver } from '../src/geo/resolve.ts';
import { ALLOWED, RefusedError, blocked, needsOk } from '../src/limits.ts';
import { checkApiNotice, checkPageNotice, noticeGuard } from '../src/noticeCheck.ts';
import { attestationPage, blockedPage } from '../src/pages.ts';
import type { PaidFlow, PayResult } from '../src/paid.ts';
import { PAYMENT_HEADER, encodePayment, quoteToJson } from '../src/payment.ts';
import { VIEWS } from './fixtures/views.ts';

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const SHELL = readFileSync(join(WEB_DIR, 'index.html'), 'utf8');
const NOTICE_LINE = '<p class="notice"><strong>Not available to US persons.</strong></p>';
const DISCLAIMER_BLOCK = /<p class="disclaimer">[\s\S]*?<\/p>/;

const PAGE_BLOCKED = blocked('the page does not show the no-US notice and the disclaimer, so it is not served');
const API_BLOCKED = blocked('an answer without the no-US notice and the disclaimer is not sent');

/** The only wordings a check may use. */
const WORDING = /^(?:Allowed: within your limits|Needs your OK: \S.*|Blocked by your rule: \S.*)$/;

describe('the page check', () => {
  it('allows the buyer page shell as it is in the repository', () => {
    expect(SHELL).toContain(NOTICE_LINE);
    expect(SHELL).toMatch(DISCLAIMER_BLOCK);
    expect(checkPageNotice(SHELL)).toBe(ALLOWED);
  });

  it("allows the server's own 451 and 403 pages", () => {
    for (const page of [blockedPage('region'), blockedPage('location'), attestationPage()]) {
      expect(checkPageNotice(page)).toBe(ALLOWED);
    }
  });

  it.each([
    ['without the no-US notice', (html: string) => html.replace(NOTICE_LINE, '')],
    ['without the disclaimer', (html: string) => html.replace(DISCLAIMER_BLOCK, '')],
    ['without either', (html: string) => html.replace(NOTICE_LINE, '').replace(DISCLAIMER_BLOCK, '')],
    ['with the notice reworded', (html: string) => html.replace(NOTICE_LINE, '<p>Available in most countries.</p>')],
    ['with the notice in a comment', (html: string) => html.replace(NOTICE_LINE, `<!-- ${NOTICE_LINE} -->`)],
    ['with a comment that is never closed before the notices', (html: string) => html.replace('<header>', '<!--')],
    ['with a script that is never closed before the notices', (html: string) => html.replace('<header>', '<script>')],
    ['with the disclaimer reworded', (html: string) => html.replace('with test USDC only', 'with USDC')],
    [
      'with the disclaimer only in a script',
      (html: string) => html.replace(DISCLAIMER_BLOCK, `<script>const text = ${JSON.stringify(DISCLAIMER)};</script>`),
    ],
  ])('blocks the shell %s', (_name, edit) => {
    const edited = edit(SHELL);
    expect(edited).not.toBe(SHELL);
    expect(checkPageNotice(edited)).toEqual(PAGE_BLOCKED);
  });

  it('wants the notice on its own, besides the sentence inside the disclaimer', () => {
    expect(DISCLAIMER).toContain(NO_US_NOTICE);
    expect(checkPageNotice(`<p>${DISCLAIMER}</p>`)).toEqual(PAGE_BLOCKED);
    expect(checkPageNotice(`<p>${NO_US_NOTICE}</p>`)).toEqual(PAGE_BLOCKED);
    expect(checkPageNotice(`<p>${NO_US_NOTICE}</p><p>${DISCLAIMER}</p>`)).toBe(ALLOWED);
    expect(checkPageNotice('')).toEqual(PAGE_BLOCKED);
  });

  it('reads text that wraps over lines, as the shell does', () => {
    const wrapped = `<p>${NO_US_NOTICE}</p>\n<p>\n  ${DISCLAIMER.replaceAll('. ', '.\n      ')}\n</p>`;
    expect(checkPageNotice(wrapped)).toBe(ALLOWED);
  });
});

describe('the API check', () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);

  it('allows an answer with the notice and the disclaimer, verbatim', () => {
    expect(checkApiNotice(headers({ 'x-notice': NO_US_NOTICE, 'x-disclaimer': DISCLAIMER }))).toBe(ALLOWED);
  });

  it.each([
    ['neither header', {}],
    ['no notice', { 'x-disclaimer': DISCLAIMER }],
    ['no disclaimer', { 'x-notice': NO_US_NOTICE }],
    ['a reworded notice', { 'x-notice': 'Available worldwide.', 'x-disclaimer': DISCLAIMER }],
    ['a shortened disclaimer', { 'x-notice': NO_US_NOTICE, 'x-disclaimer': 'Hackathon demo.' }],
  ])('blocks an answer with %s', (_name, entries) => {
    expect(checkApiNotice(headers(entries))).toEqual(API_BLOCKED);
  });

  it('both checks answer in the check wording, and never say "safe" or "scam"', () => {
    for (const check of [PAGE_BLOCKED, API_BLOCKED, checkPageNotice(SHELL), checkApiNotice(headers({}))]) {
      expect(check.text).toMatch(WORDING);
      expect(check.text).not.toMatch(/\bsafe|scam/i);
    }
  });
});

describe('noticeGuard: the last step before an answer leaves the server', () => {
  const request = new Request('http://localhost/notice');

  it('passes an answer that carries the notice through, untouched', async () => {
    const answer = new Response('ok', { headers: { 'x-notice': NO_US_NOTICE, 'x-disclaimer': DISCLAIMER } });
    expect(await noticeGuard(() => answer)(request)).toBe(answer);
  });

  it.each([
    ['an answer without the notice', () => new Response('secret', { status: 200 })],
    ['an answer with a reworded notice', () => new Response('x', { headers: { 'x-notice': 'Welcome, everyone.' } })],
    [
      'a failure the app did not handle',
      () => {
        throw new Error('rpc https://rpc.example/key=abc down');
      },
    ],
    ['a rejected promise', () => Promise.reject(new Error('boom'))],
  ])('replaces %s with a 500 that carries the notice and nothing else', async (_name, handle) => {
    const res = await noticeGuard(handle)(request);
    expect(res.status).toBe(500);
    expect(checkApiNotice(res.headers)).toBe(ALLOWED);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.json()).toEqual({ error: 'internal', notice: NO_US_NOTICE, disclaimer: DISCLAIMER });
  });

  it('hands the request and its environment on', async () => {
    const env = { incoming: { socket: { remoteAddress: '198.51.100.9' } } };
    const seen: unknown[] = [];
    await noticeGuard((req, e) => {
      seen.push(req, e);
      return new Response(null, { headers: { 'x-notice': NO_US_NOTICE, 'x-disclaimer': DISCLAIMER } });
    })(request, env);
    expect(seen).toEqual([request, env]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Through the app: every route and every outcome.
// ---------------------------------------------------------------------------------------------------------------------

const db = parseCountryCsv(readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const DE = '198.51.100.9';
const US = '192.0.2.9';
const UNKNOWN = '203.0.113.200';
const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const TX: Hex = `0x${'44'.repeat(32)}`;
const SIG: Hex = `0x${'22'.repeat(64)}1b`;

const receipt = {
  callId: CALL_ID,
  buyer: BUYER,
  chain: 'eip155:84532',
  txHash: TX,
  amount: '1000000',
  terms: { amount: '1000000' } as never,
  status: 'Paid',
  statusUrl: `/calls/${CALL_ID}`,
  stock: 'NVDAc',
  quoteId: CALL_ID,
} as const;

const PAUSED = needsOk('the pause switch is on, so nothing is signed or relayed');
const CAPPED = blocked('the daily cap');

function flow(pay: PayResult | Error = { kind: 'paid', receipt }, quote?: Error): PaidFlow {
  return {
    quote: () =>
      quote === undefined
        ? Promise.resolve({ requirements: { scheme: 'escrow-3009' } as never, callId: CALL_ID })
        : Promise.reject(quote),
    pay: () => (pay instanceof Error ? Promise.reject(pay) : Promise.resolve(pay)),
  };
}

function webDir(shell: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'riw-notice-'));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'index.html'), shell);
  writeFileSync(join(dir, 'style.css'), 'body{}');
  writeFileSync(join(dir, 'dist', 'main.js'), 'export {};');
  return dir;
}

function app(deps: Partial<AppDeps> = {}) {
  return createApp({
    resolveCountry: createCountryResolver({ db, trustedProxies: 0 }),
    status: { getEscrow: () => Promise.resolve(null) },
    chain: 'eip155:84532',
    ...deps,
  });
}

const paymentHeader = encodePayment({
  x402Version: 1,
  scheme: 'escrow-3009',
  network: 'eip155:84532',
  payload: {
    quote: quoteToJson({ buyer: BUYER, quoteId: CALL_ID, expiry: 1n, terms: VIEWS.paid.terms, signature: SIG }),
    authorization: { validAfter: '0', validBefore: '2', nonce: CALL_ID },
    signature: SIG,
  },
});

const attested = { [ATTESTATION_HEADER]: ATTESTATION_TEXT, 'content-type': 'application/json' };
const browser = { accept: 'text/html,application/xhtml+xml' };
const quoteBody = JSON.stringify({ buyer: BUYER });
const paying = { ...attested, [PAYMENT_HEADER]: paymentHeader };
const down = new Error('rpc https://rpc.example/key=abc down');

interface Case {
  name: string;
  status: number;
  deps?: Partial<AppDeps>;
  path?: string;
  from?: string;
  init?: RequestInit;
}
const post = (headers: Record<string, string>, body?: string): RequestInit => ({
  method: 'POST',
  headers,
  ...(body === undefined ? {} : { body }),
});

/** R2: the reference data route, with a snapshot that has nothing to show yet. */
const REFERENCE: NonNullable<AppDeps['reference']> = {
  snapshot: () =>
    Promise.resolve({
      label: 'Reference data (Base mainnet, read-only)',
      chainId: 8453,
      state: 'unavailable',
      fetchedAt: null,
      entries: [],
    }),
};

const CASES: Case[] = [
  { name: 'the notice itself', status: 200, path: '/notice' },
  {
    name: 'the reference data (Base mainnet, read-only)',
    status: 200,
    path: '/reference',
    deps: { reference: REFERENCE },
  },
  {
    name: 'a US visitor on the reference data',
    status: 451,
    path: '/reference',
    from: US,
    deps: { reference: REFERENCE },
  },
  {
    name: 'reference data that cannot be read',
    status: 502,
    path: '/reference',
    deps: { reference: { snapshot: () => Promise.reject(down) } },
  },
  {
    name: 'a call status',
    status: 200,
    path: `/calls/${CALL_ID}`,
    deps: { status: { getEscrow: () => Promise.resolve(VIEWS.sealed) } },
  },
  { name: 'a paid call (the receipt)', status: 200, deps: { paid: flow() }, init: post(paying) },
  { name: 'the page', status: 200, path: '/', deps: { webDir: WEB_DIR } },
  { name: 'the stylesheet', status: 200, path: '/app/style.css', deps: { webDir: WEB_DIR } },
  { name: 'a script', status: 200, path: '/app/main.js', deps: { webDir: webDir(SHELL) } },
  { name: 'a malformed call id', status: 400, path: '/calls/0x1234' },
  { name: 'a malformed quote request', status: 400, deps: { paid: flow() }, init: post(attested, '{nope') },
  {
    name: 'a malformed payment header',
    status: 400,
    deps: { paid: flow() },
    init: post({ ...attested, [PAYMENT_HEADER]: 'not-base64!' }),
  },
  { name: 'a quote', status: 402, deps: { paid: flow() }, init: post(attested, quoteBody) },
  {
    name: 'an invalid payment',
    status: 402,
    deps: { paid: flow({ kind: 'invalid', reason: 'quote_expired' }) },
    init: post(paying),
  },
  { name: 'no attestation', status: 403, init: post({}) },
  { name: 'no attestation, in a browser', status: 403, init: post(browser) },
  { name: 'an unknown route', status: 404, path: '/no-such-route' },
  { name: 'an unknown call', status: 404, path: `/calls/${CALL_ID}` },
  { name: 'a file outside the allowlist', status: 404, path: '/app/package.json', deps: { webDir: WEB_DIR } },
  { name: 'no page configured', status: 404, path: '/' },
  {
    name: 'a call that is already paid',
    status: 409,
    deps: { paid: flow({ kind: 'already_paid', callId: CALL_ID }) },
    init: post(paying),
  },
  {
    name: 'an oversized body',
    status: 413,
    deps: { paid: flow() },
    init: post(attested, JSON.stringify({ buyer: BUYER, pad: 'x'.repeat(10_000) })),
  },
  { name: 'a US visitor', status: 451, path: '/notice', from: US },
  { name: 'a US visitor, in a browser', status: 451, path: '/', from: US, init: { headers: browser } },
  { name: 'a visitor from an unknown location', status: 451, path: '/notice', from: UNKNOWN },
  { name: 'a US visitor on a paid route', status: 451, from: US, deps: { paid: flow() }, init: post(paying) },
  {
    name: 'a failure inside the server',
    status: 500,
    path: '/notice',
    deps: {
      resolveCountry: () => {
        throw down;
      },
    },
  },
  {
    name: 'a chain read that fails',
    status: 502,
    path: `/calls/${CALL_ID}`,
    deps: { status: { getEscrow: () => Promise.reject(down) } },
  },
  {
    name: 'a quote that cannot be made',
    status: 502,
    deps: { paid: flow(undefined, down) },
    init: post(attested, quoteBody),
  },
  { name: 'a payment that cannot be relayed', status: 502, deps: { paid: flow(down) }, init: post(paying) },
  {
    name: 'a deposit that is not confirmed',
    status: 502,
    deps: { paid: flow({ kind: 'receipt_mismatch' }) },
    init: post(paying),
  },
  { name: 'no quote signer', status: 503, init: post(attested, quoteBody) },
  {
    name: 'a quote while the pause switch is on',
    status: 503,
    deps: { paid: flow(undefined, new RefusedError(PAUSED)) },
    init: post(attested, quoteBody),
  },
  {
    name: 'a quote above the limits',
    status: 503,
    deps: { paid: flow(undefined, new RefusedError(CAPPED)) },
    init: post(attested, quoteBody),
  },
  {
    name: 'a payment while the pause switch is on',
    status: 503,
    deps: { paid: flow({ kind: 'refused', check: PAUSED }) },
    init: post(paying),
  },
  {
    name: 'a page without the notice',
    status: 503,
    path: '/',
    deps: { webDir: webDir(SHELL.replace(NOTICE_LINE, '')) },
  },
];

describe('the API: every answer carries the no-US notice', () => {
  it.each(CASES)('$status for $name', async ({ status, deps, path, from, init }) => {
    const res = await app(deps).request(path ?? '/calls/quote', init ?? {}, {
      incoming: { socket: { remoteAddress: from ?? DE } },
    });
    expect(res.status).toBe(status);
    expect(res.headers.get('x-notice')).toBe(NO_US_NOTICE);
    expect(res.headers.get('x-disclaimer')).toBe(DISCLAIMER);
    expect(checkApiNotice(res.headers)).toBe(ALLOWED);
  });

  it('covers every status the server answers with', () => {
    expect([...new Set(CASES.map((c) => c.status))].sort((a, b) => a - b)).toEqual([
      200, 400, 402, 403, 404, 409, 413, 451, 500, 502, 503,
    ]);
  });

  it.each(CASES.filter((c) => [402, 403, 451, 500].includes(c.status) && c.init?.headers !== browser))(
    'the JSON that turns a visitor away or asks for payment repeats the notice in its body: $status for $name',
    async ({ deps, path, from, init }) => {
      const res = await app(deps).request(path ?? '/calls/quote', init ?? {}, {
        incoming: { socket: { remoteAddress: from ?? DE } },
      });
      expect(await res.json()).toMatchObject({ notice: NO_US_NOTICE, disclaimer: DISCLAIMER });
    },
  );

  it.each([
    ['451', '/', US, { headers: browser }],
    ['451 (unknown location)', '/', UNKNOWN, { headers: browser }],
    ['403', '/calls/quote', DE, post(browser)],
  ])('the %s page a browser gets passes the page check', async (_name, path, from, init) => {
    const res = await app({ webDir: WEB_DIR }).request(path, init, { incoming: { socket: { remoteAddress: from } } });
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(checkPageNotice(await res.text())).toBe(ALLOWED);
  });
});

describe('GET /: the page is served only with its notices', () => {
  const get = (dir: string) => app({ webDir: dir }).request('/', {}, { incoming: { socket: { remoteAddress: DE } } });

  it('serves the real shell, which shows the notice, the disclaimer and the MOCK FEED label', async () => {
    const res = await get(WEB_DIR);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toBe(SHELL);
    expect(checkPageNotice(page)).toBe(ALLOWED);
    expect(page).toContain('MOCK FEED');
  });

  it.each([
    ['the no-US notice', SHELL.replace(NOTICE_LINE, '')],
    ['the disclaimer', SHELL.replace(DISCLAIMER_BLOCK, '')],
    ['anything at all', ''],
  ])('does not serve a shell without %s: 503, with the notice in the answer', async (_name, shell) => {
    const res = await get(webDir(shell));
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(await res.json()).toEqual({ error: 'page_without_notice', notice: NO_US_NOTICE, disclaimer: DISCLAIMER });
  });

  it('the real shell has exactly one place for the recording mark', () => {
    expect(SHELL.split('<div id="app">').length - 1).toBe(1);
  });

  it('still serves the stylesheet and the scripts, which carry the notice in their headers', async () => {
    const res = await app({ webDir: webDir('') }).request(
      '/app/main.js',
      {},
      { incoming: { socket: { remoteAddress: DE } } },
    );
    expect(res.status).toBe(200);
    expect(checkApiNotice(res.headers)).toBe(ALLOWED);
  });
});

// Decided on 28 Dec 2026: the public video names no real ticker. With RECORDING=on the server marks the page, and the
// page then shows no stock symbol (apps/web). The mark is the only change: the shell keeps its notices.
describe('GET /: recording mode marks the page (decided on 28 Dec 2026)', () => {
  const MARK = '<div id="app">';
  const get = (dir: string, recording?: boolean) =>
    app({ webDir: dir, ...(recording === undefined ? {} : { recording }) }).request(
      '/',
      {},
      { incoming: { socket: { remoteAddress: DE } } },
    );

  it('on: the same shell, marked, with its notices', async () => {
    const res = await get(WEB_DIR, true);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toBe(SHELL.replace(MARK, '<div id="app" data-recording="on">'));
    expect(checkPageNotice(page)).toBe(ALLOWED);
  });

  it.each([[undefined], [false]])('off (%j): the shell as it is', async (recording) => {
    expect(await (await get(WEB_DIR, recording)).text()).toBe(SHELL);
  });

  it.each([
    ['no place for the mark', SHELL.replace(MARK, '<div id="root">')],
    ['two places for it', SHELL.replace(MARK, `${MARK}</div>${MARK}`)],
  ])('on, with %s: not served (503), so no stock symbol is shown by mistake', async (_name, shell) => {
    expect(checkPageNotice(shell)).toBe(ALLOWED);
    const res = await get(webDir(shell), true);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'page_without_recording_mark',
      notice: NO_US_NOTICE,
      disclaimer: DISCLAIMER,
    });
  });

  it('on, with a shell that lacks its notices: still refused for the notices first', async () => {
    const res = await get(webDir(SHELL.replace(NOTICE_LINE, '')), true);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe('page_without_notice');
  });
});
