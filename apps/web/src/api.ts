import { ATTESTATION_TEXT } from './notice.ts';
import type { StockSymbol } from './stocks.ts';
import { type Requirements, parseRequirements } from './wire.ts';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const ATTESTATION_HEADER = 'x-attestation';
export { ATTESTATION_TEXT };

/** A receipt the server issued after reading Deposited on-chain. */
export interface Receipt {
  callId: string;
  txHash: string;
  status: string;
  /** The stock the call is tagged with, and the quote id that carries it (the seller agent's --quote-id). */
  stock?: string;
  quoteId?: string;
  [key: string]: unknown;
}

/** The server's status of a call (built from the escrow's on-chain record). */
export interface StatusJson {
  callId: string;
  status: string;
  deadlines?: { sealBy?: string; target?: string; revealBy?: string; settleBy?: string };
  seal?: { commitment: string; sealedAt: string } | null;
  reveal?: { feed: string; direction: string; revealedAt: string } | null;
  settlement?: { result: string; reason: string; outcome: string | null; settledAt: string } | null;
  [key: string]: unknown;
}

export type QuoteOutcome =
  | { kind: 'quote'; requirements: Requirements }
  | { kind: 'blocked' }
  | { kind: 'attestation_required' }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export type PayOutcome =
  | { kind: 'paid'; receipt: Receipt }
  | { kind: 'invalid'; reason: string }
  | { kind: 'already_paid'; callId: string }
  | { kind: 'blocked' }
  | { kind: 'attestation_required' }
  /** The server stopped taking payments after the quote (paused, or at a limit). Nothing was relayed. */
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export type StatusOutcome =
  | { kind: 'status'; status: StatusJson }
  | { kind: 'not_found' }
  | { kind: 'blocked' }
  | { kind: 'error'; message: string };

/**
 * R2: reference data the server reads from Base mainnet (read-only): each stock a call can be tagged with, its token
 * and the latest value of its Chainlink NAV feed. Shown beside a call tagged with that stock; the call settles on its
 * mock feed.
 */
export interface ReferenceEntry {
  stock: string;
  token: { address: string; symbol: string; name: string; multiplier: string | null } | null;
  navFeed: string | null;
  nav: { value: string; updatedAt: string; from: 'eth_call' | 'api' } | null;
  fetchedAt: string;
  stale: boolean;
}

export interface ReferenceJson {
  label: string;
  chainId: number;
  state: 'fresh' | 'stale' | 'unavailable';
  fetchedAt: string | null;
  entries: ReferenceEntry[];
}

export type ReferenceOutcome =
  | { kind: 'reference'; reference: ReferenceJson }
  /** The server shows no reference data (404). */
  | { kind: 'none' }
  | { kind: 'blocked' }
  | { kind: 'error'; message: string };

async function send(fetch: Fetch, url: string, init: RequestInit): Promise<{ status: number; body: unknown } | null> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return null;
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function field(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

const errorOf = (body: unknown) => field(body, 'error') ?? 'unexpected response';
const NETWORK_ERROR = { kind: 'error', message: 'network error' } as const;

/**
 * POST /calls/quote with the attestation, for a call tagged with the stock: the server answers 402 with the payment
 * requirements.
 */
export async function requestQuote(fetch: Fetch, buyer: string, stock: StockSymbol): Promise<QuoteOutcome> {
  const res = await send(fetch, '/calls/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', [ATTESTATION_HEADER]: ATTESTATION_TEXT },
    body: JSON.stringify({ buyer, stock }),
  });
  if (res === null) return NETWORK_ERROR;
  switch (res.status) {
    case 402:
      try {
        return { kind: 'quote', requirements: parseRequirements(res.body) };
      } catch {
        return { kind: 'error', message: 'unexpected payment requirements' };
      }
    case 451:
      return { kind: 'blocked' };
    case 403:
      return { kind: 'attestation_required' };
    case 503:
      return { kind: 'disabled' };
    default:
      return { kind: 'error', message: errorOf(res.body) };
  }
}

/** The paid retry with X-PAYMENT (and the attestation again). */
export async function submitPayment(fetch: Fetch, header: string): Promise<PayOutcome> {
  const res = await send(fetch, '/calls/quote', {
    method: 'POST',
    headers: { accept: 'application/json', [ATTESTATION_HEADER]: ATTESTATION_TEXT, 'x-payment': header },
  });
  if (res === null) return NETWORK_ERROR;
  switch (res.status) {
    case 200: {
      const receipt =
        typeof res.body === 'object' && res.body !== null ? (res.body as { receipt?: unknown }).receipt : null;
      if (typeof receipt !== 'object' || receipt === null)
        return { kind: 'error', message: 'no receipt in the response' };
      return { kind: 'paid', receipt: receipt as Receipt };
    }
    case 402:
      return { kind: 'invalid', reason: field(res.body, 'reason') ?? 'invalid_payment' };
    case 409:
      return { kind: 'already_paid', callId: field(res.body, 'callId') ?? '' };
    case 451:
      return { kind: 'blocked' };
    case 403:
      return { kind: 'attestation_required' };
    case 503:
      return { kind: 'disabled' };
    default:
      return { kind: 'error', message: errorOf(res.body) };
  }
}

/** GET /calls/:callId. */
export async function fetchStatus(fetch: Fetch, callId: string): Promise<StatusOutcome> {
  const res = await send(fetch, `/calls/${callId}`, { headers: { accept: 'application/json' } });
  if (res === null) return NETWORK_ERROR;
  switch (res.status) {
    case 200:
      return { kind: 'status', status: res.body as StatusJson };
    case 404:
      return { kind: 'not_found' };
    case 451:
      return { kind: 'blocked' };
    default:
      return { kind: 'error', message: errorOf(res.body) };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const textOrNull = (v: unknown) => v === null || isText(v);

const isToken = (v: unknown) =>
  isObject(v) && isText(v.address) && isText(v.symbol) && isText(v.name) && textOrNull(v.multiplier);

const isNav = (v: unknown) =>
  isObject(v) && isText(v.value) && isText(v.updatedAt) && (v.from === 'eth_call' || v.from === 'api');

const isEntry = (v: unknown) =>
  isObject(v) &&
  isText(v.stock) &&
  (v.token === null || isToken(v.token)) &&
  textOrNull(v.navFeed) &&
  (v.nav === null || isNav(v.nav)) &&
  isText(v.fetchedAt) &&
  typeof v.stale === 'boolean';

/** The reference data snapshot, if it has the shape the page shows (Base mainnet, chain 8453); otherwise it throws. */
export function parseReference(body: unknown): ReferenceJson {
  const ok =
    isObject(body) &&
    isText(body.label) &&
    body.chainId === 8453 &&
    (body.state === 'fresh' || body.state === 'stale' || body.state === 'unavailable') &&
    textOrNull(body.fetchedAt) &&
    Array.isArray(body.entries) &&
    body.entries.every(isEntry);
  if (!ok) throw new Error('unexpected reference data');
  return body as unknown as ReferenceJson;
}

/** GET /reference (R2): nothing is paid or attested for it. */
export async function fetchReference(fetch: Fetch): Promise<ReferenceOutcome> {
  const res = await send(fetch, '/reference', { headers: { accept: 'application/json' } });
  if (res === null) return NETWORK_ERROR;
  switch (res.status) {
    case 200:
      try {
        return { kind: 'reference', reference: parseReference(res.body) };
      } catch {
        return { kind: 'error', message: 'unexpected reference data' };
      }
    case 404:
      return { kind: 'none' };
    case 451:
      return { kind: 'blocked' };
    default:
      return { kind: 'error', message: errorOf(res.body) };
  }
}
