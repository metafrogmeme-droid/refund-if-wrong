import { ATTESTATION_TEXT } from './notice.ts';
import { type Requirements, parseRequirements } from './wire.ts';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const ATTESTATION_HEADER = 'x-attestation';
export { ATTESTATION_TEXT };

/** A receipt the server issued after reading Deposited on-chain. */
export interface Receipt {
  callId: string;
  txHash: string;
  status: string;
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

/** POST /calls/quote with the attestation: the server answers 402 with the payment requirements. */
export async function requestQuote(fetch: Fetch, buyer: string): Promise<QuoteOutcome> {
  const res = await send(fetch, '/calls/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', [ATTESTATION_HEADER]: ATTESTATION_TEXT },
    body: JSON.stringify({ buyer }),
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
