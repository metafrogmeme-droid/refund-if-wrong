import { readFileSync } from 'node:fs';
import { DISCLAIMER, type EscrowView, type Hex, NO_US_NOTICE } from '@riw/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ATTESTATION_HEADER, ATTESTATION_TEXT, createApp } from '../src/app.ts';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { createCountryResolver } from '../src/geo/resolve.ts';
import { VIEWS } from './fixtures/views.ts';

const db = parseCountryCsv(readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;

const US = '192.0.2.9';
const PR = '203.0.113.9';
const UNKNOWN = '203.0.113.200';
const DE = '198.51.100.9';

function makeApp(getEscrow: (callId: Hex) => Promise<EscrowView | null> = () => Promise.resolve(null)) {
  return createApp({
    resolveCountry: createCountryResolver({ db, trustedProxies: 0 }),
    status: { getEscrow },
    chain: 'eip155:84532',
  });
}

/** A request as @hono/node-server delivers it: the socket address is in env.incoming. */
function call(app: ReturnType<typeof makeApp>, path: string, from: string | undefined, init: RequestInit = {}) {
  return app.request(path, init, { incoming: { socket: { remoteAddress: from } } });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('geo gate on every route', () => {
  const routes: [string, RequestInit][] = [
    ['/notice', {}],
    [`/calls/${CALL_ID}`, {}],
    ['/calls/quote', { method: 'POST', headers: { [ATTESTATION_HEADER]: ATTESTATION_TEXT } }],
    ['/no-such-route', {}],
  ];

  it.each(routes)('US → 451 on %s, with the notice and the disclaimer', async (path, init) => {
    const res = await call(makeApp(), path, US, init);
    expect(res.status).toBe(451);
    const body = await json(res);
    expect(body).toMatchObject({ error: 'unavailable_in_region', notice: NO_US_NOTICE });
    expect(body.disclaimer).toBe(DISCLAIMER);
  });

  it.each(routes)('a US territory (PR) → 451 on %s', async (path, init) => {
    expect((await call(makeApp(), path, PR, init)).status).toBe(451);
  });

  it.each(routes)('unknown location → 451 on %s (fail closed)', async (path, init) => {
    const res = await call(makeApp(), path, UNKNOWN, init);
    expect(res.status).toBe(451);
    expect(await json(res)).toMatchObject({ error: 'location_unverified' });
    expect((await call(makeApp(), path, undefined, init)).status).toBe(451);
  });

  it('puts the notice on every response, blocked or not', async () => {
    for (const from of [US, UNKNOWN, DE]) {
      const res = await call(makeApp(), '/notice', from);
      expect(res.headers.get('x-notice')).toBe(NO_US_NOTICE);
      expect(res.headers.get('x-disclaimer')).toBe(DISCLAIMER);
    }
  });

  it('never echoes the client address or its country', async () => {
    for (const from of [US, UNKNOWN, DE]) {
      const text = await (await call(makeApp(), `/calls/${CALL_ID}`, from)).text();
      expect(text).not.toContain(from);
      expect(text).not.toMatch(/"country"/);
    }
  });

  it('logs nothing about requests (no IP addresses are stored or logged)', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    await call(makeApp(), '/notice', US);
    await call(makeApp(), '/notice', DE);
    await call(makeApp(), `/calls/${CALL_ID}`, DE);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('attestation before any paid call', () => {
  it('non-US without the attestation → 403, and no quote', async () => {
    const res = await call(makeApp(), '/calls/quote', DE, { method: 'POST' });
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({
      error: 'attestation_required',
      attestation: { header: ATTESTATION_HEADER, value: ATTESTATION_TEXT },
    });
  });

  it.each(['yes', 'I am a US person', 'true'])('a wrong attestation (%j) → 403', async (value) => {
    const res = await call(makeApp(), '/calls/quote', DE, { method: 'POST', headers: { [ATTESTATION_HEADER]: value } });
    expect(res.status).toBe(403);
  });

  it('non-US with the attestation passes both gates (quotes themselves arrive in M5b: 501)', async () => {
    const res = await call(makeApp(), '/calls/quote', DE, {
      method: 'POST',
      headers: { [ATTESTATION_HEADER]: `  ${ATTESTATION_TEXT.toLowerCase()}  ` },
    });
    expect(res.status).toBe(501);
    expect(await json(res)).toMatchObject({ error: 'not_implemented' });
  });
});

describe('GET /notice', () => {
  it('returns the notice, the disclaimer and how to attest', async () => {
    const res = await call(makeApp(), '/notice', DE);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      notice: NO_US_NOTICE,
      disclaimer: DISCLAIMER,
      attestation: { header: ATTESTATION_HEADER, value: ATTESTATION_TEXT },
    });
  });
});

describe('GET /calls/:callId', () => {
  it('returns the on-chain status', async () => {
    const res = await call(
      makeApp(() => Promise.resolve(VIEWS.sealed)),
      `/calls/${CALL_ID}`,
      DE,
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ callId: CALL_ID, status: 'Sealed', chain: 'eip155:84532' });
  });

  it('accepts an upper-case id and looks it up lower-cased', async () => {
    const seen: Hex[] = [];
    const app = makeApp((id) => {
      seen.push(id);
      return Promise.resolve(null);
    });
    await call(app, `/calls/0x${'AB'.repeat(32)}`, DE);
    expect(seen).toEqual([CALL_ID]);
  });

  it('404 for an unknown call, 400 for a malformed id', async () => {
    expect((await call(makeApp(), `/calls/${CALL_ID}`, DE)).status).toBe(404);
    expect((await call(makeApp(), '/calls/0x1234', DE)).status).toBe(400);
  });

  it('502 without details when the chain read fails', async () => {
    const app = makeApp(() => Promise.reject(new Error('rpc https://secret.example/key=abc down')));
    const res = await call(app, `/calls/${CALL_ID}`, DE);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain('secret');
    expect(JSON.parse(text)).toMatchObject({ error: 'chain_unavailable' });
  });
});
