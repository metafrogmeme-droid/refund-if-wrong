import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_HEADER,
  ATTESTATION_TEXT,
  type Fetch,
  fetchReference,
  fetchStatus,
  parseReference,
  type ReferenceJson,
  requestQuote,
  submitPayment,
} from '../src/api.ts';
import { BUYER, CALL_ID, serverReference, serverRequirements } from './fixtures.ts';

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
  it('posts the buyer and the stock with the attestation and returns the requirements from the 402', async () => {
    const req = await serverRequirements('GOOGLc');
    const { fetch, seen } = fakeFetch(402, { x402Version: 1, error: 'payment_required', accepts: [req] });
    expect(await requestQuote(fetch, BUYER, 'GOOGLc')).toEqual({ kind: 'quote', requirements: req });
    expect(seen[0]?.url).toBe('/calls/quote');
    expect(seen[0]?.init?.method).toBe('POST');
    expect(header(seen, ATTESTATION_HEADER)).toBe(ATTESTATION_TEXT);
    expect(header(seen, 'accept')).toBe('application/json');
    expect(JSON.parse(seen[0]?.init?.body as string)).toEqual({ buyer: BUYER, stock: 'GOOGLc' });
  });

  it('maps a 400 for a stock the server does not know to an error', async () => {
    const body = { error: 'unknown_stock', detail: 'pick one of: NVDAc', stocks: ['NVDAc'] };
    expect(await requestQuote(fakeFetch(400, body).fetch, BUYER, 'NVDAc')).toEqual({
      kind: 'error',
      message: 'unknown_stock',
    });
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
    expect(await requestQuote(fakeFetch(status, body).fetch, BUYER, 'NVDAc')).toEqual(expected);
  });

  it('reports a network failure', async () => {
    const failing: Fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await requestQuote(failing, BUYER, 'NVDAc')).toEqual({ kind: 'error', message: 'network error' });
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

// R2: the reference data the server reads from Base mainnet (read-only). The snapshots are built by the server's own
// service from the recorded answers of the sources (fixtures.ts): no network.
describe('fetchReference', () => {
  it('reads GET /reference: nothing paid, nothing attested, and the snapshot as the server built it', async () => {
    const reference = await serverReference();
    const { fetch, seen } = fakeFetch(200, reference);
    expect(await fetchReference(fetch)).toEqual({ kind: 'reference', reference });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('/reference');
    expect(seen[0]?.init?.method ?? 'GET').toBe('GET');
    expect(seen[0]?.init?.body).toBeUndefined();
    expect(header(seen, 'accept')).toBe('application/json');
    expect(header(seen, 'x-payment')).toBeNull();
    expect(header(seen, ATTESTATION_HEADER)).toBeNull();
  });

  it.each(['rpc down', 'stale', 'unavailable'] as const)('takes the snapshot with %s as well', async (when) => {
    const reference = await serverReference(when);
    expect(await fetchReference(fakeFetch(200, reference).fetch)).toEqual({ kind: 'reference', reference });
  });

  it.each([
    [404, { error: 'not_found' }, { kind: 'none' }],
    [451, { error: 'unavailable_in_region' }, { kind: 'blocked' }],
    [502, { error: 'reference_unavailable' }, { kind: 'error', message: 'reference_unavailable' }],
    [200, { entries: 'x' }, { kind: 'error', message: 'unexpected reference data' }],
  ])('maps %i', async (status, body, expected) => {
    expect(await fetchReference(fakeFetch(status, body).fetch)).toEqual(expected);
  });

  it('reports a network failure', async () => {
    const failing: Fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await fetchReference(failing)).toEqual({ kind: 'error', message: 'network error' });
  });
});

describe('parseReference: the page shows only a snapshot of the expected shape', () => {
  type Change = (r: ReferenceJson) => unknown;
  const entry = (r: ReferenceJson, patch: Record<string, unknown>) => ({
    ...r,
    entries: [{ ...r.entries[0], ...patch }],
  });
  const token = (r: ReferenceJson, patch: Record<string, unknown>) =>
    entry(r, { token: { ...r.entries[0]?.token, ...patch } });
  const nav = (r: ReferenceJson, patch: Record<string, unknown>) =>
    entry(r, { nav: { ...r.entries[0]?.nav, ...patch } });

  it('takes every snapshot the server builds, unchanged', async () => {
    for (const recording of ['r2', 'stocks'] as const) {
      for (const when of ['fresh', 'rpc down', 'stale', 'unavailable'] as const) {
        const reference = await serverReference(when, recording);
        expect(parseReference(reference)).toEqual(reference);
      }
    }
  });

  it('takes an entry without a token, without a NAV feed or without a multiplier', async () => {
    const r = await serverReference();
    for (const changed of [
      entry(r, { token: null, nav: null }),
      entry(r, { navFeed: null, nav: null }),
      token(r, { multiplier: null }),
    ]) {
      expect(parseReference(changed)).toEqual(changed);
    }
  });

  it.each<[string, Change]>([
    ['not an object', () => 'reference'],
    ['null', () => null],
    ['a label that is not text', (r) => ({ ...r, label: 7 })],
    ['another chain', (r) => ({ ...r, chainId: 84532 })],
    ['an unknown state', (r) => ({ ...r, state: 'live' })],
    ['a time that is not text', (r) => ({ ...r, fetchedAt: 1796652143 })],
    ['entries that are not a list', (r) => ({ ...r, entries: { 0: r.entries[0] } })],
    ['an entry that is not an object', (r) => ({ ...r, entries: [null] })],
    ['an entry without its stock', (r) => entry(r, { stock: undefined })],
    ['a stock that is not text', (r) => entry(r, { stock: 7 })],
    ['a token that is not an object', (r) => entry(r, { token: 'TSLAc' })],
    ['a token without an address', (r) => token(r, { address: 1 })],
    ['a token without a symbol', (r) => token(r, { symbol: undefined })],
    ['a token without a name', (r) => token(r, { name: null })],
    ['a multiplier that is not text', (r) => token(r, { multiplier: 1 })],
    ['a NAV feed that is not text', (r) => entry(r, { navFeed: 5 })],
    ['a NAV that is not an object', (r) => entry(r, { nav: '371.335' })],
    ['a NAV without a value', (r) => nav(r, { value: 371.335 })],
    ['a NAV without its time', (r) => nav(r, { updatedAt: undefined })],
    ['a NAV from another source', (r) => nav(r, { from: 'oracle' })],
    ['an entry without its time', (r) => entry(r, { fetchedAt: null })],
    ['an entry without its stale mark', (r) => entry(r, { stale: 'no' })],
  ])('refuses %s', async (_name, change) => {
    const r = await serverReference();
    expect(() => parseReference(change(r))).toThrow('unexpected reference data');
  });
});
