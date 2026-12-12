// Reference data next to each call (R2, approved by Patrick on 7 Dec 2026, 14:47 CET): token metadata from Coinbase's
// public Tokenized Stocks API and the latest value of the token's Chainlink NAV feed on Base mainnet. Read-only: GET
// requests and eth_call, no key, no wallet, no transaction. Settlement never reads any of it: calls settle on the
// deployment's mock feed on Base Sepolia, as before. Since the stock picker (12 Dec 2026) there is one entry per stock
// a call can be tagged with (stocks.ts), and each call shows the entry of its own stock.
//
// The answers are cached with the time they were read. A source that is down is asked again after REFRESH_MS at the
// earliest, and meanwhile the cached data is shown, marked stale.
import { BASE_MAINNET_CHAIN_ID, type RpcCall, formatUnits, readRounds, type Round } from './chainlink.ts';
import { TOKENIZED_STOCKS_API, type TokenRecord, findTokens, isoSeconds, parseNavFeeds } from './coinbase.ts';

type Address = `0x${string}`;

/** The label the data is shown under, on the page and in the API's answer. */
export const REFERENCE_LABEL = 'Reference data (Base mainnet, read-only)';
/** The sources are asked at most once per minute, whether they answered or not. */
export const REFRESH_MS = 60_000;
/** Each request gives up after this long, unless the caller sets another timeout. */
export const TIMEOUT_MS = 5_000;
/** A page of 100 records is about 250 kB: a longer answer is not one the API sends. */
const MAX_ANSWER = 2_000_000;

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ReferenceToken {
  address: string;
  symbol: string;
  name: string;
  /** Shares per token, as the API states it (it changes with corporate actions); null when the API sends none. */
  multiplier: string | null;
}

export interface ReferenceNav {
  /** Total-return NAV value of one token, in decimal text. Not a bid, ask or execution price. */
  value: string;
  updatedAt: string;
  /** Read on-chain with eth_call, or from the API's nav_price when the RPC did not answer. */
  from: 'eth_call' | 'api';
}

export interface ReferenceEntry {
  /** The stock a call is tagged with (its quote id says which); the call itself settles on the MOCK FEED. */
  stock: string;
  /** The reference token on Base mainnet; null when the API does not list it. */
  token: ReferenceToken | null;
  /** The token's Chainlink NAV feed on Base mainnet; null when it has none. */
  navFeed: string | null;
  nav: ReferenceNav | null;
  /** When the token data was read from the API. */
  fetchedAt: string;
  /** The last try to read the API failed: this is the data read at fetchedAt. */
  stale: boolean;
}

export interface ReferenceSnapshot {
  label: string;
  chainId: number;
  /** fresh: read at the last try. stale: the last try failed, so this is cached data. unavailable: nothing read yet. */
  state: 'fresh' | 'stale' | 'unavailable';
  fetchedAt: string | null;
  entries: ReferenceEntry[];
}

export interface ReferenceSettings {
  /** Each stock a call can be tagged with, and its token on Base mainnet (BASE_MAINNET_STOCKS). */
  stocks: readonly { stock: string; token: Address }[];
  /** A JSON-RPC endpoint on Base mainnet (it may hold a key, so it is never shown or logged). */
  rpcUrl: string;
}

export interface ReferenceService {
  snapshot(): Promise<ReferenceSnapshot>;
}

/** What the API said at the last read that worked. */
interface ApiData {
  tokens: Map<string, TokenRecord>;
  navFeeds: Map<string, Address>;
  at: number;
}

/** GET with a timeout; only a 2xx JSON answer of a sane size counts as an answer. */
async function getJson(fetch: Fetch, url: string, timeoutMs: number): Promise<unknown> {
  return answer(await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) }));
}

async function answer(res: Response): Promise<unknown> {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_ANSWER) throw new Error('answer too long');
  return JSON.parse(text) as unknown;
}

const navFromApi = (token: TokenRecord | undefined): ReferenceNav | null =>
  token === undefined || token.navPrice === null || token.navUpdatedAt === null
    ? null
    : { value: String(token.navPrice), updatedAt: token.navUpdatedAt, from: 'api' };

const navFromChain = (round: Round | undefined): ReferenceNav | null =>
  round === undefined
    ? null
    : {
        value: formatUnits(round.answer, round.decimals),
        updatedAt: isoSeconds(round.updatedAt * 1000),
        from: 'eth_call',
      };

/**
 * The reference data service. It asks nothing until the first snapshot is asked for; then it reads the API (the NAV
 * feed list, and the token list until the configured tokens are found) and, in one batch, the feeds on-chain.
 */
export function createReferenceService(
  deps: ReferenceSettings & { fetch: Fetch; now: () => number; timeoutMs?: number },
): ReferenceService {
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const wanted = deps.stocks.map((t) => t.token.toLowerCase());
  let api: ApiData | null = null;
  let apiFailed = false;
  let rounds = new Map<string, Round>();
  let roundsFailed = false;
  let lastTry: number | null = null;
  let running: Promise<void> | null = null;

  const post = async (batch: RpcCall[]) =>
    answer(
      await deps.fetch(deps.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );

  async function refresh(): Promise<void> {
    try {
      const [navFeeds, tokens] = await Promise.all([
        getJson(deps.fetch, `${TOKENIZED_STOCKS_API}/nav-feeds`, timeoutMs).then(parseNavFeeds),
        findTokens((url) => getJson(deps.fetch, url, timeoutMs), wanted),
      ]);
      api = { tokens, navFeeds, at: deps.now() };
      apiFailed = false;
    } catch {
      apiFailed = true;
    }
    const known = api;
    if (known === null) return;
    // The feeds come from the API's list (cached when the API is down), never from anywhere else.
    const feeds = wanted.flatMap((t) => known.navFeeds.get(t) ?? []);
    try {
      rounds = await readRounds(post, feeds);
      roundsFailed = false;
    } catch {
      roundsFailed = true;
    }
  }

  function build(): ReferenceSnapshot {
    const base = { label: REFERENCE_LABEL, chainId: BASE_MAINNET_CHAIN_ID };
    if (api === null) return { ...base, state: 'unavailable', fetchedAt: null, entries: [] };
    const { tokens, navFeeds, at } = api;
    const fetchedAt = isoSeconds(at);
    const entries = deps.stocks.map(({ stock, token: address }): ReferenceEntry => {
      const key = address.toLowerCase();
      const token = tokens.get(key);
      const navFeed = navFeeds.get(key) ?? null;
      // On-chain first. When the RPC did not answer but the API did, the API's value of the same feed is fresher than
      // a cached on-chain one.
      const chain = navFeed === null ? null : navFromChain(rounds.get(navFeed.toLowerCase()));
      const nav = roundsFailed && !apiFailed ? (navFromApi(token) ?? chain) : (chain ?? navFromApi(token));
      return {
        stock,
        token:
          token === undefined
            ? null
            : {
                address: token.address,
                symbol: token.symbol,
                name: token.name,
                multiplier: token.multiplier === null ? null : String(token.multiplier),
              },
        navFeed,
        nav: navFeed === null ? null : nav,
        fetchedAt,
        stale: apiFailed,
      };
    });
    return { ...base, state: apiFailed ? 'stale' : 'fresh', fetchedAt, entries };
  }

  return {
    async snapshot() {
      const now = deps.now();
      if (running === null && (lastTry === null || now - lastTry >= REFRESH_MS)) {
        lastTry = now;
        running = refresh().finally(() => {
          running = null;
        });
      }
      if (running !== null) await running;
      return build();
    },
  };
}
