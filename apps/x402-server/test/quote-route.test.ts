import { readFileSync } from 'node:fs';
import { DISCLAIMER, type Hex, STOCK_SYMBOLS } from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import { ATTESTATION_HEADER, ATTESTATION_TEXT, createApp } from '../src/app.ts';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { createCountryResolver } from '../src/geo/resolve.ts';
import { type Check, RefusedError, blocked, needsOk } from '../src/limits.ts';
import type { PaidFlow, PayResult } from '../src/paid.ts';
import { PAYMENT_HEADER, PAYMENT_RESPONSE_HEADER, encodePayment, quoteToJson } from '../src/payment.ts';
import { VIEWS } from './fixtures/views.ts';

const db = parseCountryCsv(readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const DE = '198.51.100.9';
const US = '192.0.2.9';
const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const TX: Hex = `0x${'44'.repeat(32)}`;
const SIG: Hex = `0x${'22'.repeat(64)}1b`;

const requirements = { scheme: 'escrow-3009', extra: { callId: CALL_ID } };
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
const paidResult: PayResult = { kind: 'paid', receipt };

function fakeFlow(result: PayResult = paidResult) {
  return {
    quote: vi.fn(() => Promise.resolve({ requirements: requirements as never, callId: CALL_ID })),
    pay: vi.fn(() => Promise.resolve(result)),
  } satisfies PaidFlow;
}

function app(paid?: PaidFlow) {
  return createApp({
    resolveCountry: createCountryResolver({ db, trustedProxies: 0 }),
    status: { getEscrow: () => Promise.resolve(null) },
    chain: 'eip155:84532',
    ...(paid === undefined ? {} : { paid }),
  });
}

const attested = { [ATTESTATION_HEADER]: ATTESTATION_TEXT, 'content-type': 'application/json' };

// What the demo signing key's limits answer (src/limits.ts). The wording is for the operator.
const PAUSED = needsOk('the pause switch is on, so nothing is signed or relayed');
const CAPPED = blocked(
  "this quote would take today's total above the daily cap of 25.00 test USDC; the count starts again at 00:00 UTC",
);
const OPERATOR_WORDING = /your (?:OK|rule|limits)|pause switch|daily cap|per-quote cap/i;

function post(a: ReturnType<typeof app>, from: string, headers: Record<string, string>, body?: string) {
  return a.request(
    '/calls/quote',
    { method: 'POST', headers, ...(body === undefined ? {} : { body }) },
    { incoming: { socket: { remoteAddress: from } } },
  );
}

const paymentHeader = encodePayment({
  x402Version: 1,
  scheme: 'escrow-3009',
  network: 'eip155:84532',
  payload: {
    quote: quoteToJson({
      buyer: BUYER,
      quoteId: CALL_ID,
      expiry: 1n,
      terms: VIEWS.paid.terms,
      signature: SIG,
    }),
    authorization: { validAfter: '0', validBefore: '2', nonce: CALL_ID },
    signature: SIG,
  },
});

describe('POST /calls/quote: the quote', () => {
  it('answers 402 with the escrow-3009 requirements, the notice and the disclaimer', async () => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, attested, JSON.stringify({ buyer: BUYER }));
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      x402Version: 1,
      error: 'payment_required',
      accepts: [requirements],
      disclaimer: DISCLAIMER,
    });
    expect(flow.quote).toHaveBeenCalledWith(BUYER.toLowerCase(), 'NVDAc');
  });

  // The stock picker (12 Dec 2026): the ten stocks asked for, one row each. SPXCc is not listed by Coinbase's API.
  it.each([
    ['NVDAc', true],
    ['AAPLc', true],
    ['METAc', true],
    ['GOOGLc', true],
    ['AMZNc', true],
    ['TSLAc', true],
    ['MSFTc', true],
    ['SPXCc', false],
    ['SNDKc', true],
    ['MSTRc', true],
  ])('{ buyer, stock: %s }: quoted for it is %s', async (stock, listed) => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, attested, JSON.stringify({ buyer: BUYER, stock }));
    if (listed) {
      expect(res.status).toBe(402);
      expect(flow.quote).toHaveBeenCalledWith(BUYER.toLowerCase(), stock);
      return;
    }
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'unknown_stock',
      detail: `pick one of: ${STOCK_SYMBOLS.join(', ')}`,
      stocks: [...STOCK_SYMBOLS],
    });
    expect(flow.quote).not.toHaveBeenCalled();
  });

  it.each([
    ['a made-up symbol', 'XYZc'],
    ['the plain ticker', 'NVDA'],
    ['lower case', 'nvdac'],
    ['empty', ''],
    ['a number', 7],
    ['null', null],
    ['a list', ['NVDAc']],
  ])('400 unknown_stock for %s, and nothing is signed', async (_name, stock) => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, attested, JSON.stringify({ buyer: BUYER, stock }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'unknown_stock' });
    expect(flow.quote).not.toHaveBeenCalled();
  });

  it.each([
    ['no body', undefined],
    ['not JSON', '{nope'],
    ['no buyer', '{}'],
    ['a bad buyer', JSON.stringify({ buyer: '0x1234' })],
    ['extra fields', JSON.stringify({ buyer: BUYER, amount: 1 })],
    ['a stock and an extra field', JSON.stringify({ buyer: BUYER, stock: 'NVDAc', amount: 1 })],
    ['a stock without a buyer', JSON.stringify({ stock: 'NVDAc' })],
  ])('400 for %s', async (_name, body) => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, attested, body);
    expect(res.status).toBe(400);
    expect(flow.quote).not.toHaveBeenCalled();
  });

  it('413 for an oversized body', async () => {
    const res = await post(app(fakeFlow()), DE, attested, JSON.stringify({ buyer: BUYER, pad: 'x'.repeat(10_000) }));
    expect(res.status).toBe(413);
  });

  it('503 when this server has no quote signer and relayer (the default: it holds no key)', async () => {
    const res = await post(app(), DE, attested, JSON.stringify({ buyer: BUYER }));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'quotes_disabled' });
  });

  it('502 without details when quoting fails', async () => {
    const flow = { ...fakeFlow(), quote: () => Promise.reject(new Error('rpc https://x/secret down')) };
    const res = await post(app(flow), DE, attested, JSON.stringify({ buyer: BUYER }));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret');
  });

  const refusals: [string, Check, string][] = [
    ['the pause switch is on', PAUSED, 'quotes_paused'],
    ['a cap is reached', CAPPED, 'quote_limit_reached'],
  ];
  it.each(refusals)(
    '503 with a plain code when %s: the check wording stays with the operator',
    async (_n, check, code) => {
      const flow = { ...fakeFlow(), quote: () => Promise.reject(new RefusedError(check)) };
      const res = await post(app(flow), DE, attested, JSON.stringify({ buyer: BUYER }));
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: code });
      expect(text).not.toMatch(OPERATOR_WORDING);
    },
  );
});

describe('POST /calls/quote with X-PAYMENT: the paid retry', () => {
  it('re-checks both gates before looking at the payment', async () => {
    const flow = fakeFlow();
    expect((await post(app(flow), US, { ...attested, [PAYMENT_HEADER]: paymentHeader })).status).toBe(451);
    expect((await post(app(flow), DE, { [PAYMENT_HEADER]: paymentHeader })).status).toBe(403);
    expect(flow.pay).not.toHaveBeenCalled();
  });

  it('200 with the receipt and X-PAYMENT-RESPONSE once paid', async () => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, { ...attested, [PAYMENT_HEADER]: paymentHeader });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ receipt });
    const header = res.headers.get(PAYMENT_RESPONSE_HEADER);
    expect(JSON.parse(atob(header ?? ''))).toEqual({
      success: true,
      transaction: TX,
      network: 'eip155:84532',
      payer: BUYER,
    });
    expect(flow.pay).toHaveBeenCalledOnce();
  });

  it('400 for a malformed payment header', async () => {
    const flow = fakeFlow();
    const res = await post(app(flow), DE, { ...attested, [PAYMENT_HEADER]: 'not-base64!' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'bad_payment_header' });
    expect(flow.pay).not.toHaveBeenCalled();
  });

  const outcomes: [PayResult, number, Record<string, unknown>][] = [
    [{ kind: 'invalid', reason: 'quote_expired' }, 402, { error: 'invalid_payment', reason: 'quote_expired' }],
    [{ kind: 'already_paid', callId: CALL_ID }, 409, { error: 'already_paid', callId: CALL_ID }],
    [{ kind: 'chain_unavailable' }, 502, { error: 'chain_unavailable' }],
    [{ kind: 'receipt_mismatch' }, 502, { error: 'receipt_not_confirmed' }],
    [{ kind: 'refused', check: PAUSED }, 503, { error: 'quotes_paused' }],
    [{ kind: 'refused', check: CAPPED }, 503, { error: 'quote_limit_reached' }],
  ];
  it.each(outcomes)('maps %j to %i', async (result, status, body) => {
    const res = await post(app(fakeFlow(result)), DE, { ...attested, [PAYMENT_HEADER]: paymentHeader });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject(body);
    expect(res.headers.get(PAYMENT_RESPONSE_HEADER)).toBeNull();
  });

  it('a payment refused by the limits gets the plain code only, and says that nothing was relayed', async () => {
    for (const [check, code] of [
      [PAUSED, 'quotes_paused'],
      [CAPPED, 'quote_limit_reached'],
    ] as const) {
      const res = await post(app(fakeFlow({ kind: 'refused', check })), DE, {
        ...attested,
        [PAYMENT_HEADER]: paymentHeader,
      });
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: code, detail: 'nothing was relayed' });
      expect(text).not.toMatch(OPERATOR_WORDING);
    }
  });
});
