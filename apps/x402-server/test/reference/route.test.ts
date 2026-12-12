// GET /reference (R2): the reference data snapshot, behind the same geo gate and notices as every route.
import { readFileSync } from 'node:fs';
import { DISCLAIMER, NO_US_NOTICE } from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import { type AppDeps, createApp } from '../../src/app.ts';
import { parseCountryCsv } from '../../src/geo/dbip.ts';
import { createCountryResolver } from '../../src/geo/resolve.ts';
import { checkApiNotice } from '../../src/noticeCheck.ts';
import { ALLOWED } from '../../src/limits.ts';
import { type ReferenceSnapshot, createReferenceService } from '../../src/reference/service.ts';
import { MAPPING, RECORDED_AT, RPC, fakeSources } from '../fixtures/reference.ts';

const db = parseCountryCsv(readFileSync(new URL('../fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const DE = '198.51.100.9';
const US = '192.0.2.9';

function app(deps: Partial<AppDeps> = {}) {
  return createApp({
    resolveCountry: createCountryResolver({ db, trustedProxies: 0 }),
    status: { getEscrow: () => Promise.resolve(null) },
    chain: 'eip155:84532',
    ...deps,
  });
}

const get = (deps: Partial<AppDeps>, from = DE, init: RequestInit = {}) =>
  app(deps).request('/reference', init, { incoming: { socket: { remoteAddress: from } } });

const recorded = () =>
  createReferenceService({ stocks: MAPPING, rpcUrl: RPC, fetch: fakeSources().fetch, now: () => RECORDED_AT });

describe('GET /reference', () => {
  it('answers the snapshot as JSON, with the notice and the disclaimer', async () => {
    const reference = recorded();
    const res = await get({ reference });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(checkApiNotice(res.headers)).toBe(ALLOWED);
    const body = (await res.json()) as ReferenceSnapshot;
    expect(body).toEqual(await reference.snapshot());
    expect(body).toMatchObject({ label: 'Reference data (Base mainnet, read-only)', chainId: 8453, state: 'fresh' });
    expect(body.entries.map((e) => e.token?.symbol)).toEqual(['TSLAc', 'GOOGLc', 'RKTc']);
    expect(body.entries.map((e) => e.stock)).toEqual(['TSLAc', 'GOOGLc', 'RKTc']);
  });

  it('is not there when no reference data is configured', async () => {
    const res = await get({});
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('answers 502 without details if the snapshot fails, with the notice', async () => {
    const res = await get({ reference: { snapshot: () => Promise.reject(new Error('https://rpc.example/key=abc')) } });
    expect(res.status).toBe(502);
    expect(checkApiNotice(res.headers)).toBe(ALLOWED);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'reference_unavailable' });
    expect(text).not.toContain('rpc.example');
  });

  it('turns US visitors away with 451 before any source is read', async () => {
    const snapshot = vi.fn<() => Promise<ReferenceSnapshot>>();
    const res = await get({ reference: { snapshot } }, US);
    expect(res.status).toBe(451);
    expect(await res.json()).toMatchObject({
      error: 'unavailable_in_region',
      notice: NO_US_NOTICE,
      disclaimer: DISCLAIMER,
    });
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('only answers GET', async () => {
    const snapshot = vi.fn<() => Promise<ReferenceSnapshot>>();
    const res = await get({ reference: { snapshot } }, DE, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(snapshot).not.toHaveBeenCalled();
  });
});
