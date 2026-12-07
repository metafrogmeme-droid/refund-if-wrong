// Coinbase's public Tokenized Stocks API (R2): read-only GET requests, no API key. The base URL, the endpoints and
// the fields are the ones in Base's documentation: https://docs.base.org/sdks/tokenized-stocks/overview
// This file only parses answers; the service (service.ts) asks.

type Address = `0x${string}`;

/** The base URL in Base's documentation. */
export const TOKENIZED_STOCKS_API = 'https://api.coinbase.com/v1/tokenized-stocks';
/** Records per page: the API's default (it allows up to 500). */
export const PAGE_SIZE = 100;
/** Pages read at most per refresh while looking for the configured tokens (about 500 records). */
export const MAX_PAGES = 5;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** One record of the token list, with the fields the reference data shows. */
export interface TokenRecord {
  /** As the API wrote it (EIP-55). Tokens are identified by address, never by symbol. */
  address: Address;
  /** The API leaves out default values: an absent symbol or name is empty, an absent multiplier is null. */
  symbol: string;
  name: string;
  multiplier: number | null;
  /** The latest Chainlink-based NAV value the API reports, and when it was published; null when it has none. */
  navPrice: number | null;
  navUpdatedAt: string | null;
}

export interface TokenPage {
  tokens: TokenRecord[];
  next: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An ISO time without milliseconds, e.g. 2026-12-07T13:58:35Z. */
export const isoSeconds = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The URL of one page of the token list; the next-page token goes back to the API as it came, encoded. */
export function pageUrl(token: string | null): string {
  const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
  if (token !== null) query.set('page_token', token);
  return `${TOKENIZED_STOCKS_API}?${query.toString()}`;
}

function text(value: unknown, field: string): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new Error(`tokenized-stocks: ${field} is not text`);
  return value;
}

function record(value: unknown): TokenRecord {
  if (!isObject(value)) throw new Error('tokenized-stocks: a record is not an object');
  const address = value.contract_address;
  if (typeof address !== 'string' || !ADDRESS.test(address)) {
    throw new Error('tokenized-stocks: a record has no contract address');
  }
  const multiplier = value.multiplier;
  if (multiplier !== undefined && (typeof multiplier !== 'number' || !Number.isFinite(multiplier))) {
    throw new Error('tokenized-stocks: a multiplier is not a number');
  }
  // A token without a configured feed can report nav_price 0 and no update time: that is no NAV value.
  const price = value.nav_price;
  const updated = typeof value.nav_price_updated_at === 'string' ? Date.parse(value.nav_price_updated_at) : Number.NaN;
  const nav = typeof price === 'number' && Number.isFinite(price) && price > 0 && !Number.isNaN(updated);
  return {
    address: address as Address,
    symbol: text(value.symbol, 'a symbol'),
    name: text(value.name, 'a name'),
    multiplier: multiplier ?? null,
    navPrice: nav ? price : null,
    navUpdatedAt: nav ? isoSeconds(updated) : null,
  };
}

/** One page of GET /v1/tokenized-stocks. Anything but the documented shape is refused. */
export function parseTokenPage(body: unknown): TokenPage {
  if (!isObject(body) || !Array.isArray(body.tokens)) throw new Error('tokenized-stocks: the answer has no token list');
  const next = body.next_page_token;
  if (next !== undefined && typeof next !== 'string')
    throw new Error('tokenized-stocks: the next-page token is not text');
  return { tokens: body.tokens.map(record), next: next === undefined || next === '' ? null : next };
}

/** GET /v1/tokenized-stocks/nav-feeds: each token's Chainlink NAV feed, by the token's lowercase address. */
export function parseNavFeeds(body: unknown): Map<string, Address> {
  if (!isObject(body) || !Array.isArray(body.nav_feeds)) {
    throw new Error('tokenized-stocks nav-feeds: the answer has no feed list');
  }
  const feeds = new Map<string, Address>();
  for (const entry of body.nav_feeds) {
    const token: unknown = isObject(entry) ? entry.contract_address : undefined;
    const feed: unknown = isObject(entry) ? entry.nav_feed_address : undefined;
    if (typeof token !== 'string' || !ADDRESS.test(token) || typeof feed !== 'string' || !ADDRESS.test(feed)) {
      throw new Error('tokenized-stocks nav-feeds: an entry is not a token address and a feed address');
    }
    feeds.set(token.toLowerCase(), feed as Address);
  }
  return feeds;
}

/**
 * Reads the token list page by page until every wanted token is found, the list ends or MAX_PAGES pages were read.
 * The result is keyed by lowercase address; a token that was not found is left out.
 */
export async function findTokens(
  get: (url: string) => Promise<unknown>,
  wanted: readonly string[],
): Promise<Map<string, TokenRecord>> {
  const want = new Set(wanted.map((a) => a.toLowerCase()));
  const found = new Map<string, TokenRecord>();
  let next: string | null = null;
  for (let page = 0; page < MAX_PAGES && found.size < want.size; page += 1) {
    const { tokens, next: after } = parseTokenPage(await get(pageUrl(next)));
    for (const token of tokens) {
      const key = token.address.toLowerCase();
      if (want.has(key)) found.set(key, token);
    }
    if (after === null) break;
    next = after;
  }
  return found;
}
