import { type ParsedIp, parseIp } from './ip.ts';

/** A country lookup over sorted, non-overlapping IP ranges. */
export interface CountryDb {
  readonly size: number;
  /** The ISO 3166-1 alpha-2 code for the address, or null if no range contains it (or its country is unknown). */
  lookup(ip: ParsedIp): string | null;
}

interface Ranges {
  starts: bigint[];
  ends: bigint[];
  countries: string[];
}

const COUNTRY = /^[A-Z]{2}$/;

function lineError(line: number, why: string): never {
  throw new Error(`country database line ${line}: ${why}`);
}

function unquote(field: string): string {
  const f = field.trim();
  return f.length >= 2 && f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1) : f;
}

/**
 * Parses the DB-IP "IP to Country Lite" CSV (`ip_start,ip_end,country`, one range per line; CC BY 4.0, downloaded by
 * a human, docs/PLAN.md section 8). Strict: any malformed, unsorted or overlapping line fails with its line number,
 * so a broken file cannot silently let traffic through. "ZZ" (unknown) ranges resolve to no country.
 */
export function parseCountryCsv(text: string): CountryDb {
  const byFamily: Record<4 | 6, Ranges> = {
    4: { starts: [], ends: [], countries: [] },
    6: { starts: [], ends: [], countries: [] },
  };
  const lines = text.split(/\r?\n/);
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? '';
    if (line === '') continue;
    const fail = (why: string) => lineError(i + 1, why);
    const fields = line.split(',').map(unquote);
    if (fields.length !== 3) fail('expected ip_start,ip_end,country');
    const [startText = '', endText = '', country = ''] = fields;
    const start = parseIp(startText);
    const end = parseIp(endText);
    if (start === null || end === null) return lineError(i + 1, 'bad address');
    if (start.family !== end.family) fail('start and end are different address families');
    if (start.value > end.value) fail('start is after end');
    if (!COUNTRY.test(country)) fail('country must be two upper-case letters');
    const ranges = byFamily[start.family];
    const previousEnd = ranges.ends.at(-1);
    if (previousEnd !== undefined && start.value <= previousEnd) fail('ranges must be sorted and must not overlap');
    ranges.starts.push(start.value);
    ranges.ends.push(end.value);
    ranges.countries.push(country);
    size++;
  }
  if (size === 0) throw new Error('country database: no ranges');

  return {
    size,
    lookup(ip: ParsedIp): string | null {
      const { starts, ends, countries } = byFamily[ip.family];
      // Last range whose start is at or below the address.
      let lo = 0;
      let hi = starts.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if ((starts[mid] ?? 0n) <= ip.value) {
          found = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (found < 0 || ip.value > (ends[found] ?? -1n)) return null;
      const country = countries[found] ?? 'ZZ';
      return country === 'ZZ' ? null : country;
    },
  };
}
