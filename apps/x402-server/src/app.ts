import {
  type ChainRef,
  DEFAULT_STOCK,
  DISCLAIMER,
  type EscrowView,
  type Hex,
  NO_US_NOTICE,
  STOCK_SYMBOLS,
  isStockSymbol,
  requireAddress,
} from '@riw/core';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { GeoInput, GeoResult } from './geo/resolve.ts';
import { isBlocked } from './geo/resolve.ts';
import { type Check, RefusedError } from './limits.ts';
import { DISCLAIMER_HEADER, NOTICE_HEADER, checkPageNotice } from './noticeCheck.ts';
import type { PaidFlow, PayResult } from './paid.ts';
import {
  PAYMENT_HEADER,
  PAYMENT_RESPONSE_HEADER,
  X402_VERSION,
  decodePayment,
  encodePaymentResponse,
} from './payment.ts';
import { CONTENT_SECURITY_POLICY, attestationPage, blockedPage } from './pages.ts';
import type { ReferenceService } from './reference/service.ts';
import { statusBody } from './status.ts';

/** The attestation a buyer must send before any paid call (docs/PLAN.md section 8). */
export const ATTESTATION_HEADER = 'x-attestation';
export const ATTESTATION_TEXT = 'I am not a US person';

const CALL_ID = /^0x[0-9a-fA-F]{64}$/;

export interface AppDeps {
  resolveCountry: (input: GeoInput) => GeoResult;
  /** Read-only chain access for the status API (the Base adapter in production). */
  status: { getEscrow(callId: Hex): Promise<EscrowView | null> };
  chain: ChainRef;
  /** Quotes and relayed payments. Absent (the default): this server holds no key, and quotes answer 503. */
  paid?: PaidFlow;
  /** The buyer page (apps/web: index.html, style.css and the compiled dist/*.js), served behind the same gate. */
  webDir?: string;
  /** R2: reference data from Base mainnet, read-only (reference/service.ts). Absent: no /reference route. */
  reference?: ReferenceService;
  /** Recording mode (28 Dec 2026): the page is served marked, and shows no stock symbol (config.ts, RECORDING). */
  recording?: boolean;
}

/** Where recording mode marks the page: the page's root, which must be in the shell exactly once. */
export const RECORDING_MARK = '<div id="app">';
const RECORDING_MARKED = '<div id="app" data-recording="on">';

/** The shell marked for recording mode, or null when it has no single place for the mark. */
export function markForRecording(shell: string): string | null {
  return shell.split(RECORDING_MARK).length === 2 ? shell.replace(RECORDING_MARK, RECORDING_MARKED) : null;
}

/** What @hono/node-server puts in c.env. Only the socket's peer address is read. */
interface Bindings {
  incoming?: { socket?: { remoteAddress?: string | undefined } };
}

const notice = { notice: NO_US_NOTICE, disclaimer: DISCLAIMER } as const;
const MAX_QUOTE_BODY = 4096;

/** The quote request body: exactly `{ "buyer": "0x..." }`. */
/**
 * `{ buyer }` or `{ buyer, stock }` and nothing else. The stock is checked by the route (unknown_stock); without one the
 * call is tagged with the default stock, NVDAc (the stock picker, 12 Dec 2026).
 */
function parseQuoteRequest(text: string): { buyer: Hex; stock: unknown } {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected an object');
  const keys = Object.keys(value);
  if (!keys.includes('buyer') || keys.some((k) => k !== 'buyer' && k !== 'stock')) {
    throw new Error('expected { buyer } or { buyer, stock }');
  }
  const body = value as { buyer: unknown; stock?: unknown };
  return { buyer: requireAddress(body.buyer, 'buyer'), stock: 'stock' in body ? body.stock : DEFAULT_STOCK };
}
const attestation = { header: ATTESTATION_HEADER, value: ATTESTATION_TEXT } as const;

/** Browsers ask for HTML; API clients (and requests without an Accept header) get JSON. */
function wantsHtml(accept: string | undefined): boolean {
  return (accept ?? '').includes('text/html');
}

const SCRIPT = /^[a-z][a-z0-9-]*\.js$/;

/**
 * What a buyer is told when the signing key's limits did not allow a quote or a relay: a plain code. The check's own
 * wording ("Needs your OK", "Blocked by your rule") is for the operator and stays on the operator's console.
 */
const refusalCode = (check: Check) => (check.verdict === 'needs_ok' ? 'quotes_paused' : 'quote_limit_reached');

function remoteAddress(env: Bindings | undefined): string | undefined {
  // env is undefined when the app is called without the node adapter; that must fail closed, not throw.
  return env?.incoming?.socket?.remoteAddress;
}

/**
 * The x402 server's HTTP app. Order matters: the notice headers go on every response, then the geo gate runs on
 * every route (unknown routes included), then the routes. Paid routes also need the attestation. Nothing is logged.
 * This project enables no trading; US persons are turned away with 451 before any route runs.
 */
export function createApp(deps: AppDeps): Hono<{ Bindings: Bindings }> {
  const app = new Hono<{ Bindings: Bindings }>();

  app.use('*', async (c, next) => {
    await next();
    c.header(NOTICE_HEADER, NO_US_NOTICE);
    c.header(DISCLAIMER_HEADER, DISCLAIMER);
    c.header('x-content-type-options', 'nosniff');
    c.header('referrer-policy', 'no-referrer');
    if ((c.res.headers.get('content-type') ?? '').includes('text/html')) {
      c.header('content-security-policy', CONTENT_SECURITY_POLICY);
    }
  });

  app.use('*', async (c, next) => {
    const geo = deps.resolveCountry({
      headers: c.req.raw.headers,
      remoteAddress: remoteAddress(c.env),
    });
    if (geo.country === null) {
      return wantsHtml(c.req.header('accept'))
        ? c.html(blockedPage('location'), 451)
        : c.json({ error: 'location_unverified', ...notice }, 451);
    }
    if (isBlocked(geo.country)) {
      return wantsHtml(c.req.header('accept'))
        ? c.html(blockedPage('region'), 451)
        : c.json({ error: 'unavailable_in_region', ...notice }, 451);
    }
    await next();
    return undefined;
  });

  app.onError((_error, c) => c.json({ error: 'internal', ...notice }, 500));
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.get('/notice', (c) => c.json({ ...notice, attestation }));

  // R2: the reference data snapshot. Shown beside a call; settlement never reads it.
  const reference = deps.reference;
  if (reference !== undefined) {
    app.get('/reference', async (c) => {
      try {
        return c.json(await reference.snapshot());
      } catch {
        return c.json({ error: 'reference_unavailable' }, 502);
      }
    });
  }

  const webDir = deps.webDir;
  if (webDir !== undefined) {
    const serve = async (c: Context, path: string, type: string) => {
      let body: string;
      try {
        body = await readFile(path, 'utf8');
      } catch {
        return c.json({ error: 'not_found' }, 404);
      }
      return c.body(body, 200, { 'content-type': type });
    };
    // The page is served only when it shows the no-US notice and the disclaimer (noticeCheck.ts).
    app.get('/', async (c) => {
      let shell: string;
      try {
        shell = await readFile(join(webDir, 'index.html'), 'utf8');
      } catch {
        return c.json({ error: 'not_found' }, 404);
      }
      if (checkPageNotice(shell).verdict !== 'allowed') return c.json({ error: 'page_without_notice', ...notice }, 503);
      // Recording mode: a page that cannot be marked would show stock symbols, so it is not served.
      const page = deps.recording === true ? markForRecording(shell) : shell;
      if (page === null) return c.json({ error: 'page_without_recording_mark', ...notice }, 503);
      return c.body(page, 200, { 'content-type': 'text/html; charset=utf-8' });
    });
    // Only the stylesheet and compiled scripts by plain names: nothing else in the directory is reachable.
    app.get('/app/:file', (c) => {
      const file = c.req.param('file');
      if (file === 'style.css') return serve(c, join(webDir, 'style.css'), 'text/css; charset=utf-8');
      if (SCRIPT.test(file)) return serve(c, join(webDir, 'dist', file), 'text/javascript; charset=utf-8');
      return c.json({ error: 'not_found' }, 404);
    });
  }

  app.post(
    '/calls/quote',
    async (c, next) => {
      const given = (c.req.header(ATTESTATION_HEADER) ?? '').trim().toLowerCase();
      if (given !== ATTESTATION_TEXT.toLowerCase()) {
        return wantsHtml(c.req.header('accept'))
          ? c.html(attestationPage(), 403)
          : c.json({ error: 'attestation_required', ...notice, attestation }, 403);
      }
      await next();
      return undefined;
    },
    bodyLimit({ maxSize: MAX_QUOTE_BODY, onError: (c) => c.json({ error: 'body_too_large' }, 413) }),
    async (c) => {
      const paid = deps.paid;
      if (paid === undefined) {
        return c.json(
          { error: 'quotes_disabled', detail: 'this server has no quote signer and relayer configured' },
          503,
        );
      }

      // The paid retry: both gates above ran again for it.
      const header = c.req.header(PAYMENT_HEADER);
      if (header !== undefined) {
        let payment;
        try {
          payment = decodePayment(header.trim());
        } catch {
          return c.json({ error: 'bad_payment_header' }, 400);
        }
        let result: PayResult;
        try {
          result = await paid.pay(payment);
        } catch {
          return c.json({ error: 'chain_unavailable' }, 502);
        }
        switch (result.kind) {
          case 'paid': {
            const { receipt } = result;
            c.header(
              PAYMENT_RESPONSE_HEADER,
              encodePaymentResponse({ transaction: receipt.txHash, network: receipt.chain, payer: receipt.buyer }),
            );
            return c.json({ receipt, ...notice }, 200);
          }
          case 'invalid':
            return c.json(
              { x402Version: X402_VERSION, error: 'invalid_payment', reason: result.reason, ...notice },
              402,
            );
          case 'already_paid':
            return c.json({ error: 'already_paid', callId: result.callId, statusUrl: `/calls/${result.callId}` }, 409);
          case 'chain_unavailable':
            return c.json({ error: 'chain_unavailable' }, 502);
          case 'receipt_mismatch':
            return c.json({ error: 'receipt_not_confirmed' }, 502);
          case 'refused':
            return c.json({ error: refusalCode(result.check), detail: 'nothing was relayed' }, 503);
        }
      }

      let request: { buyer: Hex; stock: unknown };
      try {
        request = parseQuoteRequest(await c.req.text());
      } catch {
        return c.json({ error: 'bad_request', detail: 'send JSON { "buyer": "0x...", "stock": "NVDAc" }' }, 400);
      }
      const { buyer, stock } = request;
      if (!isStockSymbol(stock)) {
        return c.json(
          { error: 'unknown_stock', detail: `pick one of: ${STOCK_SYMBOLS.join(', ')}`, stocks: [...STOCK_SYMBOLS] },
          400,
        );
      }
      try {
        const { requirements } = await paid.quote(buyer, stock);
        return c.json(
          { x402Version: X402_VERSION, error: 'payment_required', accepts: [requirements], ...notice },
          402,
        );
      } catch (error) {
        if (error instanceof RefusedError) return c.json({ error: refusalCode(error.check) }, 503);
        return c.json({ error: 'chain_unavailable' }, 502);
      }
    },
  );

  app.get('/calls/:callId', async (c) => {
    const id = c.req.param('callId');
    if (!CALL_ID.test(id)) return c.json({ error: 'bad_call_id' }, 400);
    let view: EscrowView | null;
    try {
      view = await deps.status.getEscrow(id.toLowerCase() as Hex);
    } catch {
      return c.json({ error: 'chain_unavailable' }, 502);
    }
    if (view === null) return c.json({ error: 'not_found' }, 404);
    return c.json(statusBody(view, deps.chain));
  });

  return app;
}
