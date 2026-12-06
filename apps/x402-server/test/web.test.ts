import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DISCLAIMER, NO_US_NOTICE } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { ATTESTATION_HEADER, createApp } from '../src/app.ts';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { createCountryResolver } from '../src/geo/resolve.ts';

const db = parseCountryCsv(readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const DE = '198.51.100.9';
const US = '192.0.2.9';
const UNKNOWN = '203.0.113.200';

function webDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'riw-web-'));
  mkdirSync(join(dir, 'dist'));
  // A page is only served with its notices (test/notice.test.ts), so the fixture shell shows them.
  writeFileSync(
    join(dir, 'index.html'),
    `<!doctype html><title>page</title><p>${NO_US_NOTICE}</p><p>${DISCLAIMER}</p>`,
  );
  writeFileSync(join(dir, 'style.css'), 'body{}');
  writeFileSync(join(dir, 'dist', 'main.js'), 'export {};');
  writeFileSync(join(dir, 'package.json'), '{}');
  return dir;
}

function app(dir?: string) {
  return createApp({
    resolveCountry: createCountryResolver({ db, trustedProxies: 0 }),
    status: { getEscrow: () => Promise.resolve(null) },
    chain: 'eip155:84532',
    ...(dir === undefined ? {} : { webDir: dir }),
  });
}

const get = (a: ReturnType<typeof app>, path: string, from: string, headers: Record<string, string> = {}) =>
  a.request(path, { headers }, { incoming: { socket: { remoteAddress: from } } });

describe('the web page, served behind the same geo gate', () => {
  it('serves index.html with a strict Content-Security-Policy', async () => {
    const res = await get(app(webDir()), '/', DE);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(await res.text()).toContain('<title>page</title>');
  });

  it('serves the compiled scripts and the stylesheet', async () => {
    const a = app(webDir());
    const js = await get(a, '/app/main.js', DE);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    const css = await get(a, '/app/style.css', DE);
    expect(css.headers.get('content-type')).toMatch(/text\/css/);
  });

  it.each([
    '/app/../package.json',
    '/app/%2e%2e%2fpackage.json',
    '/app/Main.JS',
    '/app/missing.js',
    '/app/main.js.map',
  ])('serves nothing outside the allowlist: %s', async (path) => {
    expect((await get(app(webDir()), path, DE)).status).toBe(404);
  });

  it('sends nosniff and no referrer on every response', async () => {
    for (const res of [await get(app(webDir()), '/', DE), await get(app(), '/notice', US)]) {
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    }
  });

  it('has no page when no web directory is configured', async () => {
    expect((await get(app(), '/', DE)).status).toBe(404);
  });
});

describe('blocked browsers get a page, API clients get JSON', () => {
  const html = { accept: 'text/html,application/xhtml+xml' };

  it('US → 451 page with the notice, the disclaimer and the DB-IP credit', async () => {
    const res = await get(app(webDir()), '/', US, html);
    expect(res.status).toBe(451);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const page = await res.text();
    expect(page).toContain(NO_US_NOTICE);
    expect(page).toContain(DISCLAIMER);
    expect(page).toContain('IP geolocation by DB-IP');
    expect(page).not.toContain(US);
  });

  it('unknown location → 451 page saying the location could not be verified', async () => {
    const res = await get(app(webDir()), '/', UNKNOWN, html);
    expect(res.status).toBe(451);
    expect(await res.text()).toMatch(/could not be verified/);
  });

  it('API clients keep getting JSON', async () => {
    const res = await get(app(webDir()), '/notice', US, { accept: 'application/json' });
    expect(res.status).toBe(451);
    expect(await res.json()).toMatchObject({ error: 'unavailable_in_region' });
  });

  it('a browser without the attestation on a paid route gets a 403 page', async () => {
    const res = await app(webDir()).request(
      '/calls/quote',
      { method: 'POST', headers: { ...html, [ATTESTATION_HEADER]: 'no' } },
      { incoming: { socket: { remoteAddress: DE } } },
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('I am not a US person');
  });
});
