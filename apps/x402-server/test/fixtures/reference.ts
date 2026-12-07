// The recorded answers of the two read-only sources (fixtures/reference/README.md), served through a fake fetch.
// Nothing here reaches the network.
import { readFileSync } from 'node:fs';

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./reference/${name}`, import.meta.url), 'utf8')) as unknown;

export const API = 'https://api.coinbase.com/v1/tokenized-stocks';
export const RPC = 'https://mainnet.base.org';

export const PAGE_1 = load('tokens-page-1.json') as { tokens: Record<string, unknown>[]; next_page_token: string };
export const PAGE_2 = load('tokens-page-2.json') as { tokens: Record<string, unknown>[]; next_page_token: string };
export const NAV_FEEDS = load('nav-feeds.json') as {
  nav_feeds: { contract_address: string; nav_feed_address: string }[];
};
export const API_ERROR_400 = load('api-error-400.json');
export const RPC_REQUEST = load('rpc-request.json') as { id: number; method: string; params: unknown[] }[];
export const RPC_RESPONSE = load('rpc-response.json') as { id: number; result: string }[];

/** When the fixtures were recorded: 7 Dec 2026, 14:02:23 UTC. */
export const RECORDED_AT = Date.parse('2026-12-07T14:02:23Z');

/** Tokens on Base mainnet, as the API wrote them (EIP-55), and their Chainlink NAV feeds. */
export const TSLA = {
  token: '0xb2000000000000000000001e800a7f5189430cD0',
  feed: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4',
} as const;
export const GOOGL = {
  token: '0xb2000000000000000000002D0BA3164cc74f58B7',
  feed: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2',
} as const;
/** Listed, with no NAV feed. */
export const RKT = { token: '0xb200000000000000000000000D3176ee4af1102d' } as const;

/** Mock feeds of a Base Sepolia deployment (synthetic addresses: nothing is deployed). */
export const MOCK_A = '0x00000000000000000000000000000000000000fe';
export const MOCK_B = '0x00000000000000000000000000000000000000fd';
export const MOCK_C = '0x00000000000000000000000000000000000000fc';

export const MAPPING = [
  { feed: MOCK_A, token: TSLA.token.toLowerCase() as `0x${string}` },
  { feed: MOCK_B, token: GOOGL.token.toLowerCase() as `0x${string}` },
  { feed: MOCK_C, token: RKT.token.toLowerCase() as `0x${string}` },
] as const;

export interface Sent {
  method: string;
  url: string;
  /** The parsed JSON body of a POST. */
  body?: unknown;
  signal: boolean;
}

/** hang: the request is taken and never answered, until the caller's signal gives up on it (R3). */
export type Source = 'up' | 'down' | 'http-503' | 'not-json' | 'hang';

export interface FakeSources {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  sent: Sent[];
  /** Switches a source between answers, for the next requests. */
  set(source: { api?: Source; rpc?: Source; chainId?: string }): void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The recorded eth_call results, by `to` and `data`. */
const RESULTS = new Map(
  RPC_REQUEST.flatMap((req) => {
    const res = RPC_RESPONSE.find((r) => r.id === req.id);
    const call = req.params[0] as { to?: string; data?: string } | undefined;
    return req.method === 'eth_call' && res !== undefined && call?.to !== undefined && call.data !== undefined
      ? [[`${call.to.toLowerCase()}:${call.data}`, res.result] as const]
      : [];
  }),
);

/**
 * The Coinbase API and the Base RPC as recorded. Unknown API paths answer like the API's 404; an eth_call the
 * recording does not hold answers a JSON-RPC error.
 */
export function fakeSources(): FakeSources {
  const sent: Sent[] = [];
  let api: Source = 'up';
  let rpc: Source = 'up';
  let chainId = '0x2105';

  const answer = (source: Source, ok: () => Response, signal?: AbortSignal | null): Promise<Response> => {
    if (source === 'down') return Promise.reject(new TypeError('fetch failed'));
    // Like a real fetch to a host that never answers: it ends only when the signal aborts it.
    if (source === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
        });
      });
    }
    if (source === 'http-503')
      return Promise.resolve(json({ code: 14, message: 'data is temporarily unavailable' }, 503));
    if (source === 'not-json') return Promise.resolve(new Response('<html>busy</html>', { status: 200 }));
    return Promise.resolve(ok());
  };

  const fetch = (input: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    sent.push({
      method,
      url: input,
      ...(body === undefined ? {} : { body }),
      signal: init?.signal instanceof AbortSignal,
    });

    if (input.startsWith(API)) {
      return answer(
        api,
        () => {
          const url = new URL(input);
          if (url.pathname === '/v1/tokenized-stocks/nav-feeds') return json(NAV_FEEDS);
          if (url.pathname !== '/v1/tokenized-stocks') return json({ code: 5, message: 'not found' }, 404);
          const token = url.searchParams.get('page_token');
          if (token === null) return json(PAGE_1);
          if (token === PAGE_1.next_page_token) return json(PAGE_2);
          return json(API_ERROR_400, 400);
        },
        init?.signal,
      );
    }
    if (input === RPC) {
      return answer(
        rpc,
        () => {
          const calls = Array.isArray(body) ? (body as { id: number; method: string; params: unknown[] }[]) : [];
          return json(
            calls.map(({ id, method, params }) => {
              if (method === 'eth_chainId') return { jsonrpc: '2.0', id, result: chainId };
              const call = params[0] as { to: string; data: string };
              const result = RESULTS.get(`${call.to.toLowerCase()}:${call.data}`);
              return result === undefined
                ? { jsonrpc: '2.0', id, error: { code: -32000, message: 'execution reverted' } }
                : { jsonrpc: '2.0', id, result };
            }),
          );
        },
        init?.signal,
      );
    }
    return Promise.reject(new Error(`unexpected request to ${input}`));
  };

  return {
    fetch,
    sent,
    set(next) {
      api = next.api ?? api;
      rpc = next.rpc ?? rpc;
      chainId = next.chainId ?? chainId;
    },
  };
}
