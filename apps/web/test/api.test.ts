import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_HEADER,
  ATTESTATION_TEXT,
  type Fetch,
  fetchStatus,
  requestQuote,
  submitPayment,
} from '../src/api.ts';
import { BUYER, CALL_ID, serverRequirements } from './fixtures.ts';

interface Seen {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(status: number, body: unknown): { fetch: Fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: Fetch = (url, init) => {
    seen.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
    );
  };
  return { fetch, seen };
}

const header = (seen: Seen[], name: string) => new Headers(seen[0]?.init?.headers).get(name);

describe('requestQuote', () => {
  it('posts the buyer with the attestation and returns the requirements from the 402', async () => {
    const req = await serverRequirements();
    const { fetch, seen } = fakeFetch(402, { x402Version: 1, error: 'payment_required', accepts: [req] });
    expect(await requestQuote(fetch, BUYER)).toEqual({ kind: 'quote', requirements: req });
    expect(seen[0]?.url).toBe('/calls/quote');
    expect(seen[0]?.init?.method).toBe('POST');
    expect(header(seen, ATTESTATION_HEADER)).toBe(ATTESTATION_TEXT);
    expect(header(seen, 'accept')).toBe('application/json');
    expect(JSON.parse(seen[0]?.init?.body as string)).toEqual({ buyer: BUYER });
  });

  it.each([
    [451, { error: 'unavailable_in_region' }, { kind: 'blocked' }],
    [403, { error: 'attestation_required' }, { kind: 'attestation_required' }],
    [503, { error: 'quotes_disabled' }, { kind: 'disabled' }],
    [503, { error: 'quotes_paused' }, { kind: 'disabled' }],
    [503, { error: 'quote_limit_reached' }, { kind: 'disabled' }],
    [502, { error: 'chain_unavailable' }, { kind: 'error', message: 'chain_unavailable' }],
    [402, { accepts: [] }, { kind: 'error', message: 'unexpected payment requirements' }],
  ])('maps %i', async (status, body, expected) => {
    expect(await requestQuote(fakeFetch(status, body).fetch, BUYER)).toEqual(expected);
  });

  it('reports a network failure', async () => {
    const failing: Fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await requestQuote(failing, BUYER)).toEqual({ kind: 'error', message: 'network error' });
  });
});

describe('submitPayment', () => {
  it('retries with X-PAYMENT and the attestation, and returns the receipt', async () => {
    const receipt = { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid' };
    const { fetch, seen } = fakeFetch(200, { receipt });
    expect(await submitPayment(fetch, 'aGVhZGVy')).toEqual({ kind: 'paid', receipt });
    expect(header(seen, 'x-payment')).toBe('aGVhZGVy');
    expect(header(seen, ATTESTATION_HEADER)).toBe(ATTESTATION_TEXT);
  });

  it.each([
    [402, { error: 'invalid_payment', reason: 'quote_expired' }, { kind: 'invalid', reason: 'quote_expired' }],
    [409, { error: 'already_paid', callId: CALL_ID }, { kind: 'already_paid', callId: CALL_ID }],
    [451, {}, { kind: 'blocked' }],
    [403, {}, { kind: 'attestation_required' }],
    [502, { error: 'receipt_not_confirmed' }, { kind: 'error', message: 'receipt_not_confirmed' }],
    // The server stopped taking payments after the quote (paused, or at a limit): nothing was relayed.
    [503, { error: 'quotes_paused', detail: 'nothing was relayed' }, { kind: 'disabled' }],
    [503, { error: 'quote_limit_reached', detail: 'nothing was relayed' }, { kind: 'disabled' }],
  ])('maps %i', async (status, body, expected) => {
    expect(await submitPayment(fakeFetch(status, body).fetch, 'x')).toEqual(expected);
  });
});

describe('fetchStatus', () => {
  it('reads the status of a call', async () => {
    const status = { callId: CALL_ID, status: 'Sealed' };
    const { fetch, seen } = fakeFetch(200, status);
    expect(await fetchStatus(fetch, CALL_ID)).toEqual({ kind: 'status', status });
    expect(seen[0]?.url).toBe(`/calls/${CALL_ID}`);
  });

  it.each([
    [404, { kind: 'not_found' }],
    [451, { kind: 'blocked' }],
    [400, { kind: 'error', message: 'bad_call_id' }],
  ])('maps %i', async (status, expected) => {
    expect(await fetchStatus(fakeFetch(status, { error: 'bad_call_id' }).fetch, CALL_ID)).toEqual(expected);
  });
});

describe('odd responses', () => {
  it('a 200 without a receipt is an error, and a body that is not JSON is handled', async () => {
    expect(await submitPayment(fakeFetch(200, { nothing: true }).fetch, 'x')).toEqual({
      kind: 'error',
      message: 'no receipt in the response',
    });
    const text: Fetch = () => Promise.resolve(new Response('not json', { status: 502 }));
    expect(await fetchStatus(text, CALL_ID)).toEqual({ kind: 'error', message: 'unexpected response' });
  });
});
