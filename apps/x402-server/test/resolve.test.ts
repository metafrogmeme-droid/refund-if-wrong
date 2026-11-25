import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { BLOCKED_COUNTRIES, createCountryResolver, isBlocked } from '../src/geo/resolve.ts';

const db = parseCountryCsv(readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8'));
const headers = (h: Record<string, string> = {}) => new Headers(h);

describe('createCountryResolver: IP database', () => {
  const resolve = createCountryResolver({ db, trustedProxies: 0 });

  it('uses the socket address', () => {
    expect(resolve({ headers: headers(), remoteAddress: '198.51.100.9' })).toEqual({
      country: 'DE',
      source: 'ip-database',
    });
    expect(resolve({ headers: headers(), remoteAddress: '::ffff:192.0.2.9' })).toEqual({
      country: 'US',
      source: 'ip-database',
    });
  });

  it('fails closed: no address, a bad address, or an address the database does not know', () => {
    expect(resolve({ headers: headers(), remoteAddress: undefined })).toEqual({ country: null, reason: 'no-address' });
    expect(resolve({ headers: headers(), remoteAddress: 'nonsense' })).toEqual({
      country: null,
      reason: 'bad-address',
    });
    expect(resolve({ headers: headers(), remoteAddress: '127.0.0.1' })).toEqual({
      country: null,
      reason: 'not-in-database',
    });
  });

  it('ignores spoofable headers when they are not configured as trusted', () => {
    const spoofed = headers({ 'cf-ipcountry': 'DE', 'x-forwarded-for': '198.51.100.9' });
    expect(resolve({ headers: spoofed, remoteAddress: '192.0.2.9' })).toEqual({ country: 'US', source: 'ip-database' });
  });
});

describe('createCountryResolver: trusted proxies', () => {
  const resolve = createCountryResolver({ db, trustedProxies: 1 });

  it('takes the address the trusted proxy saw, not what the client wrote further left', () => {
    // The client claims to be in DE; the proxy appended the real (US) address.
    const h = headers({ 'x-forwarded-for': '198.51.100.9, 192.0.2.9' });
    expect(resolve({ headers: h, remoteAddress: '10.0.0.1' })).toEqual({ country: 'US', source: 'ip-database' });
  });

  it('fails closed when the chain is shorter than the configured hops', () => {
    expect(resolve({ headers: headers(), remoteAddress: '10.0.0.1' })).toEqual({
      country: null,
      reason: 'bad-address',
    });
  });
});

describe('createCountryResolver: trusted edge header', () => {
  const resolve = createCountryResolver({ edgeHeader: 'cf-ipcountry', db, trustedProxies: 0 });

  it('uses the configured header and nothing else', () => {
    expect(resolve({ headers: headers({ 'cf-ipcountry': 'de' }), remoteAddress: '192.0.2.9' })).toEqual({
      country: 'DE',
      source: 'edge-header',
    });
  });

  it.each([undefined, '', 'XX', 'T1', 'ZZ', 'Germany', 'D1'])('fails closed on header value %j', (value) => {
    const h = value === undefined ? headers() : headers({ 'cf-ipcountry': value });
    expect(resolve({ headers: h, remoteAddress: '198.51.100.9' })).toEqual({
      country: null,
      reason: 'bad-edge-header',
    });
  });
});

describe('blocked countries', () => {
  it('blocks the US and US territories (conservative default)', () => {
    expect([...BLOCKED_COUNTRIES].sort()).toEqual(['AS', 'GU', 'MP', 'PR', 'UM', 'US', 'VI']);
    expect(isBlocked('US')).toBe(true);
    expect(isBlocked('PR')).toBe(true);
    expect(isBlocked('DE')).toBe(false);
  });

  it('needs a country source', () => {
    expect(() => createCountryResolver({ trustedProxies: 0 })).toThrow(/country source/);
  });
});
