import type { CountryDb } from './dbip.ts';
import { parseIp } from './ip.ts';

/** Edge headers a host may be configured to send. Only one, and only if configured, is ever trusted. */
export const EDGE_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country'] as const;
export type EdgeHeader = (typeof EDGE_HEADERS)[number];

/**
 * Blocked: the United States and its territories (American Samoa, Guam, Northern Mariana Islands, Puerto Rico, US
 * Minor Outlying Islands, US Virgin Islands). Including the territories is a conservative default.
 */
export const BLOCKED_COUNTRIES: ReadonlySet<string> = new Set(['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI']);

export function isBlocked(country: string): boolean {
  return BLOCKED_COUNTRIES.has(country);
}

export interface ResolverConfig {
  /** Trust this header for the country, and nothing else. Only set it when the host really sends it. */
  edgeHeader?: EdgeHeader;
  /** The IP-to-country database, used when no edge header is configured. */
  db?: CountryDb;
  /** Reverse proxies in front of the server whose X-Forwarded-For entries are trusted. 0: use the socket address. */
  trustedProxies: number;
}

export interface GeoInput {
  headers: Headers;
  /** The TCP peer address of the connection. */
  remoteAddress: string | undefined;
}

export type GeoResult =
  | { country: string; source: 'edge-header' | 'ip-database' }
  | { country: null; reason: 'no-address' | 'bad-address' | 'not-in-database' | 'bad-edge-header' };

const COUNTRY = /^[A-Z]{2}$/;
/** Placeholders some edges send: unknown (XX, ZZ) and Cloudflare's Tor exit marker (T1). */
const NOT_A_COUNTRY = new Set(['XX', 'ZZ', 'T1']);

/**
 * Builds the country resolver (docs/PLAN.md section 8). Every doubt resolves to "no country", which the gate blocks:
 * a configured edge header that is missing or odd, a missing or malformed address, or an address the database does
 * not know. Nothing here stores or logs an address.
 */
export function createCountryResolver(config: ResolverConfig): (input: GeoInput) => GeoResult {
  const { edgeHeader, db, trustedProxies } = config;
  if (edgeHeader === undefined && db === undefined) {
    throw new Error('no country source: configure GEO_EDGE_HEADER or GEO_DB_PATH');
  }

  return ({ headers, remoteAddress }) => {
    if (edgeHeader !== undefined) {
      const value = (headers.get(edgeHeader) ?? '').trim().toUpperCase();
      if (!COUNTRY.test(value) || NOT_A_COUNTRY.has(value)) return { country: null, reason: 'bad-edge-header' };
      return { country: value, source: 'edge-header' };
    }
    if (remoteAddress === undefined) return { country: null, reason: 'no-address' };

    // With N trusted proxies, the client is the N-th address from the right of [X-Forwarded-For..., socket peer].
    // Entries further left were written by the client and are ignored.
    let address = remoteAddress;
    if (trustedProxies > 0) {
      const forwarded = (headers.get('x-forwarded-for') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '');
      const chain = [...forwarded, remoteAddress];
      const picked = chain[chain.length - 1 - trustedProxies];
      if (picked === undefined) return { country: null, reason: 'bad-address' };
      address = picked;
    }
    const ip = parseIp(address);
    if (ip === null) return { country: null, reason: 'bad-address' };
    const country = db?.lookup(ip) ?? null;
    return country === null ? { country: null, reason: 'not-in-database' } : { country, source: 'ip-database' };
  };
}
