import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCountryCsv } from '../src/geo/dbip.ts';
import { type ParsedIp, parseIp } from '../src/geo/ip.ts';

const FIXTURE = readFileSync(new URL('./fixtures/country-ranges.csv', import.meta.url), 'utf8');

function ip(text: string): ParsedIp {
  const parsed = parseIp(text);
  if (parsed === null) throw new Error(`bad test ip ${text}`);
  return parsed;
}

describe('parseCountryCsv (DB-IP Lite country format: ip_start,ip_end,country)', () => {
  const db = parseCountryCsv(FIXTURE);

  it('loads every range', () => {
    expect(db.size).toBe(6);
  });

  it('finds the country at both ends of a range and nothing just outside', () => {
    expect(db.lookup(ip('192.0.2.0'))).toBe('US');
    expect(db.lookup(ip('192.0.2.255'))).toBe('US');
    expect(db.lookup(ip('192.0.1.255'))).toBeNull();
    expect(db.lookup(ip('192.0.3.0'))).toBeNull();
    expect(db.lookup(ip('198.51.100.7'))).toBe('DE');
    expect(db.lookup(ip('203.0.113.127'))).toBe('PR');
  });

  it('treats ZZ (unknown) as no country', () => {
    expect(db.lookup(ip('203.0.113.200'))).toBeNull();
  });

  it('looks IPv6 up in the IPv6 ranges only', () => {
    expect(db.lookup(ip('2001:db8::42'))).toBe('US');
    expect(db.lookup(ip('2001:db8:1::42'))).toBe('FR');
    expect(db.lookup(ip('2001:db8:2::1'))).toBeNull();
    expect(db.lookup(ip('::ffff:198.51.100.7'))).toBe('DE');
  });

  it('accepts quoted fields, CRLF line ends and blank lines', () => {
    const quoted = parseCountryCsv('"198.51.100.0","198.51.100.255","DE"\r\n\r\n');
    expect(quoted.lookup(ip('198.51.100.1'))).toBe('DE');
  });

  it.each([
    ['too few fields', '1.0.0.0,1.0.0.255', /line 1/],
    ['a bad address', '1.0.0.0,1.0.0.999,AU', /line 1/],
    ['mixed families', '1.0.0.0,::1,AU', /line 1/],
    ['start after end', '1.0.0.9,1.0.0.1,AU', /line 1/],
    ['a bad country code', '1.0.0.0,1.0.0.255,Australia', /line 1/],
    ['unsorted ranges', '2.0.0.0,2.0.0.255,AU\n1.0.0.0,1.0.0.255,AU', /line 2/],
    ['overlapping ranges', '1.0.0.0,1.0.0.255,AU\n1.0.0.128,1.0.1.0,NZ', /line 2/],
    ['an empty file', '\n', /no ranges/],
  ])('refuses %s', (_name, text, error) => {
    expect(() => parseCountryCsv(text)).toThrow(error);
  });
});
