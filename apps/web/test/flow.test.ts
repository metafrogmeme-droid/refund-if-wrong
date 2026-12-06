// The buy flow with a fake server and a fake EIP-1193 wallet: no network, no key, no real signature.
import { describe, expect, it, vi } from 'vitest';
import type { Fetch } from '../src/api.ts';
import { type Eip1193, type State, createFlow } from '../src/flow.ts';
import type { Requirements } from '../src/wire.ts';
import { BUYER, CALL_ID, SIGNATURE, serverRequirements } from './fixtures.ts';

const RECEIPT = { callId: CALL_ID, txHash: `0x${'44'.repeat(32)}`, status: 'Paid', buyer: BUYER };
const STATUS = { callId: CALL_ID, status: 'Paid', deadlines: { sealBy: '1700000600' } };

function server(req: Requirements, overrides: Partial<Record<'quote' | 'pay' | 'status', [number, unknown]>> = {}) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch: Fetch = (url, init) => {
    calls.push({ url, init });
    const isPay = new Headers(init?.headers).has('x-payment');
    const [status, body] = url.startsWith('/calls/0x')
      ? (overrides.status ?? [200, STATUS])
      : isPay
        ? (overrides.pay ?? [200, { receipt: RECEIPT }])
        : (overrides.quote ?? [402, { x402Version: 1, accepts: [req] }]);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { fetch, calls };
}

function wallet(overrides: Partial<Record<string, () => unknown>> = {}) {
  const request = vi.fn<Eip1193['request']>(({ method }) => {
    const override = overrides[method];
    if (override) return Promise.resolve().then(override);
    if (method === 'eth_requestAccounts') return Promise.resolve([BUYER]);
    if (method === 'eth_chainId') return Promise.resolve('0x14a34'); // 84532
    if (method === 'eth_signTypedData_v4') return Promise.resolve(SIGNATURE);
    return Promise.reject(new Error(`unexpected ${method}`));
  });
  return { request };
}

async function ready(opts: { wallet?: Eip1193 | null; srv?: ReturnType<typeof server> } = {}) {
  const req = await serverRequirements();
  const srv = opts.srv ?? server(req);
  const w = opts.wallet === undefined ? wallet() : opts.wallet;
  const states: State[] = [];
  const flow = createFlow({ fetch: srv.fetch, wallet: w, onChange: (s) => states.push(s) });
  return { flow, srv, w, req, states };
}

describe('the buy flow', () => {
  it('connect → attest → quote → sign → pay → status', async () => {
    const { flow, srv, w } = await ready();
    expect(flow.state).toMatchObject({ step: 'start', attested: false, busy: false });

    await flow.connect();
    expect(flow.state).toMatchObject({ step: 'connected', account: BUYER, chainId: 84532 });

    flow.setAttested(true);
    await flow.quote();
    expect(flow.state).toMatchObject({ step: 'quoted', problems: [] });
    expect(flow.state.requirements?.extra.callId).toBe(CALL_ID);

    await flow.pay();
    expect(w?.request).toHaveBeenCalledWith({
      method: 'eth_signTypedData_v4',
      params: [BUYER, expect.stringContaining('ReceiveWithAuthorization')],
    });
    expect(flow.state).toMatchObject({ step: 'paid', receipt: RECEIPT, error: null });
    expect(new Headers(srv.calls.at(-1)?.init?.headers).get('x-payment')).not.toBeNull();

    await flow.refresh();
    expect(flow.state.status).toEqual(STATUS);
  });

  it('notifies on every change and is not busy afterwards', async () => {
    const { flow, states } = await ready();
    await flow.connect();
    expect(states.some((s) => s.busy)).toBe(true);
    expect(flow.state.busy).toBe(false);
  });

  it('needs the attestation before asking for a quote', async () => {
    const { flow, srv } = await ready();
    await flow.connect();
    await flow.quote();
    expect(flow.state.error).toMatch(/I am not a US person/);
    expect(srv.calls).toHaveLength(0);
  });

  it('needs a wallet', async () => {
    const { flow } = await ready({ wallet: null });
    await flow.connect();
    expect(flow.state).toMatchObject({ step: 'start', error: expect.stringMatching(/wallet/) as unknown });
  });

  it('refuses to sign requirements that do not match the account or chain, and says why', async () => {
    const req = await serverRequirements();
    req.extra.authorization.typedData.message.to = '0x00000000000000000000000000000000000000dd';
    const { flow, w } = await ready({ srv: server(req) });
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    expect(flow.state.problems?.join(' ')).toMatch(/escrow/);
    await flow.pay();
    expect(w?.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'eth_signTypedData_v4' }));
    expect(flow.state.step).toBe('quoted');
  });

  it('stays on the quote when the wallet rejects the signature', async () => {
    const rejecting = wallet({ eth_signTypedData_v4: () => Promise.reject(new Error('User rejected the request.')) });
    const { flow } = await ready({ wallet: rejecting });
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    await flow.pay();
    expect(flow.state).toMatchObject({ step: 'quoted', error: 'The wallet did not sign. Nothing was paid.' });
  });

  it('shows the server refusing the payment, and blocks on 451', async () => {
    const req = await serverRequirements();
    const { flow } = await ready({
      srv: server(req, { pay: [402, { error: 'invalid_payment', reason: 'quote_expired' }] }),
    });
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    await flow.pay();
    expect(flow.state).toMatchObject({ step: 'quoted', error: expect.stringMatching(/quote_expired/) as unknown });

    const blocked = await ready({ srv: server(req, { quote: [451, { error: 'unavailable_in_region' }] }) });
    await blocked.flow.connect();
    blocked.flow.setAttested(true);
    await blocked.flow.quote();
    expect(blocked.flow.state.step).toBe('blocked');
  });

  it('explains when quotes are disabled on the server (no quote signer configured)', async () => {
    const req = await serverRequirements();
    const { flow } = await ready({ srv: server(req, { quote: [503, { error: 'quotes_disabled' }] }) });
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    expect(flow.state.error).toMatch(/not taking payments/);
  });

  it.each(['quotes_disabled', 'quotes_paused', 'quote_limit_reached'])(
    'says the same, in plain words, whatever the reason the server gives (%s)',
    async (code) => {
      const req = await serverRequirements();
      const { flow } = await ready({ srv: server(req, { quote: [503, { error: code }] }) });
      await flow.connect();
      flow.setAttested(true);
      await flow.quote();
      expect(flow.state).toMatchObject({
        step: 'connected',
        error: 'This server is not taking payments right now.',
      });
    },
  );

  it.each(['quotes_paused', 'quote_limit_reached'])(
    'a payment the server no longer takes (%s): nothing was paid, and the page says so',
    async (code) => {
      const req = await serverRequirements();
      const { flow } = await ready({
        srv: server(req, { pay: [503, { error: code, detail: 'nothing was relayed' }] }),
      });
      await flow.connect();
      flow.setAttested(true);
      await flow.quote();
      await flow.pay();
      expect(flow.state).toMatchObject({
        step: 'quoted',
        receipt: null,
        error: 'This server is not taking payments right now. Nothing was paid.',
      });
    },
  );
});

describe('looking up a call', () => {
  it('shows the status of any call id, and refuses a malformed one', async () => {
    const { flow, srv } = await ready();
    await flow.lookup(CALL_ID);
    expect(flow.state.lookup).toEqual({ callId: CALL_ID, status: STATUS, error: null });
    await flow.lookup('0x1234');
    expect(flow.state.lookup?.error).toMatch(/call id/);
    expect(srv.calls).toHaveLength(1);
  });

  it('reports an unknown call', async () => {
    const req = await serverRequirements();
    const { flow } = await ready({ srv: server(req, { status: [404, { error: 'not_found' }] }) });
    await flow.lookup(CALL_ID);
    expect(flow.state.lookup?.error).toMatch(/No call/);
  });
});

describe('the buy flow: every other answer is explained', () => {
  async function quoted(srv?: ReturnType<typeof server>) {
    const req = await serverRequirements();
    const r = await ready({ srv: srv ?? server(req) });
    await r.flow.connect();
    r.flow.setAttested(true);
    await r.flow.quote();
    return r;
  }

  it('a wallet that fails to connect', async () => {
    const { flow } = await ready({ wallet: wallet({ eth_requestAccounts: () => Promise.reject(new Error('no')) }) });
    await flow.connect();
    expect(flow.state).toMatchObject({ step: 'start', error: 'The wallet did not connect.' });
  });

  it('a quote before connecting', async () => {
    const { flow } = await ready();
    flow.setAttested(true);
    await flow.quote();
    expect(flow.state.error).toBe('Connect a wallet first.');
  });

  it.each([
    [403, /attestation/],
    [502, /Could not get a quote: chain_unavailable/],
  ])('a quote answered %i', async (status, message) => {
    const req = await serverRequirements();
    const { flow } = await quoted(server(req, { quote: [status, { error: 'chain_unavailable' }] }));
    expect(flow.state.error).toMatch(message);
  });

  it.each([
    [409, { error: 'already_paid', callId: CALL_ID }, 'quoted', /already paid/],
    [451, {}, 'blocked', null],
    [403, {}, 'quoted', /attestation/],
    [502, { error: 'receipt_not_confirmed' }, 'quoted', /not confirmed \(receipt_not_confirmed\)/],
  ])('a payment answered %i', async (status, body, step, message) => {
    const req = await serverRequirements();
    const { flow } = await quoted(server(req, { pay: [status, body] }));
    await flow.pay();
    expect(flow.state.step).toBe(step);
    if (message !== null) expect(flow.state.error).toMatch(message);
  });

  it('pay and refresh do nothing before there is something to pay or follow', async () => {
    const { flow, srv } = await ready();
    await flow.pay();
    await flow.refresh();
    expect(srv.calls).toHaveLength(0);
  });

  it.each([
    [404, { error: 'not_found' }, /not on-chain yet/],
    [502, { error: 'chain_unavailable' }, /chain_unavailable/],
  ])('a status refresh answered %i', async (status, body, message) => {
    const req = await serverRequirements();
    const { flow } = await quoted(server(req, { status: [status, body] }));
    await flow.pay();
    await flow.refresh();
    expect(flow.state.error).toMatch(message);
  });

  it('a blocked status refresh or lookup blocks the page', async () => {
    const req = await serverRequirements();
    const a = await quoted(server(req, { status: [451, {}] }));
    await a.flow.pay();
    await a.flow.refresh();
    expect(a.flow.state.step).toBe('blocked');
    const b = await ready({ srv: server(req, { status: [451, {}] }) });
    await b.flow.lookup(CALL_ID);
    expect(b.flow.state.step).toBe('blocked');
  });

  it('a lookup that fails for another reason shows the reason', async () => {
    const req = await serverRequirements();
    const { flow } = await ready({ srv: server(req, { status: [502, { error: 'chain_unavailable' }] }) });
    await flow.lookup(CALL_ID);
    expect(flow.state.lookup?.error).toBe('chain_unavailable');
  });
});
