import { type ChainRef, DISCLAIMER, type EscrowView, type Hex, NO_US_NOTICE } from '@riw/core';
import { Hono } from 'hono';
import type { GeoInput, GeoResult } from './geo/resolve.ts';
import { isBlocked } from './geo/resolve.ts';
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
}

/** What @hono/node-server puts in c.env. Only the socket's peer address is read. */
interface Bindings {
  incoming?: { socket?: { remoteAddress?: string | undefined } };
}

const notice = { notice: NO_US_NOTICE, disclaimer: DISCLAIMER } as const;
const attestation = { header: ATTESTATION_HEADER, value: ATTESTATION_TEXT } as const;

function remoteAddress(env: Bindings | undefined): string | undefined {
  // env is undefined when the app is called without the node adapter; that must fail closed, not throw.
  return env?.incoming?.socket?.remoteAddress;
}

/**
 * The x402 server's HTTP app. Order matters: the notice headers go on every response, then the geo gate runs on
 * every route (unknown routes included), then the routes. Paid routes also need the attestation. Nothing is logged.
 */
export function createApp(deps: AppDeps): Hono<{ Bindings: Bindings }> {
  const app = new Hono<{ Bindings: Bindings }>();

  app.use('*', async (c, next) => {
    await next();
    c.header('x-notice', NO_US_NOTICE);
    c.header('x-disclaimer', DISCLAIMER);
  });

  app.use('*', async (c, next) => {
    const geo = deps.resolveCountry({
      headers: c.req.raw.headers,
      remoteAddress: remoteAddress(c.env),
    });
    if (geo.country === null) return c.json({ error: 'location_unverified', ...notice }, 451);
    if (isBlocked(geo.country)) return c.json({ error: 'unavailable_in_region', ...notice }, 451);
    await next();
    return undefined;
  });

  app.onError((_error, c) => c.json({ error: 'internal', ...notice }, 500));
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.get('/notice', (c) => c.json({ ...notice, attestation }));

  app.post('/calls/quote', (c) => {
    const given = (c.req.header(ATTESTATION_HEADER) ?? '').trim().toLowerCase();
    if (given !== ATTESTATION_TEXT.toLowerCase()) {
      return c.json({ error: 'attestation_required', ...notice, attestation }, 403);
    }
    return c.json({ error: 'not_implemented', detail: 'quotes and payment arrive in M5b' }, 501);
  });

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
