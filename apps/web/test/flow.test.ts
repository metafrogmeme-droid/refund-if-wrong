// The buy flow with a fake server and a fake EIP-1193 wallet: no network, no key, no real signature.
import { describe, expect, it, vi } from 'vitest';
import type { Fetch } from '../src/api.ts';
import { type Eip1193, type State, createFlow } from '../src/flow.ts';
import { STOCK_SYMBOLS } from '../src/stocks.ts';
import type { Requirements } from '../src/wire.ts';
import { BUYER, CALL_ID, QUOTE_ID, SIGNATURE, serverReference, serverRequirements } from './fixtures.ts';

const RECEIPT = {
  callId: CALL_ID,
  txHash: `0x${'44'.repeat(32)}`,
  status: 'Paid',
  buyer: BUYER,
  stock: 'NVDAc',
  quoteId: QUOTE_ID,
};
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

// The stock picker (12 Dec 2026): the call is tagged with the stock picked, NVDAc unless another is picked. The tag
// only says which stock's reference data is shown beside the call; it settles on the MOCK FEED.
describe('the stock picker', () => {
  const quoteBody = (calls: ReturnType<typeof server>['calls']) =>
    JSON.parse(calls.find((c) => c.url === '/calls/quote')?.init?.body as string) as unknown;

  it('starts on NVDAc, and the quote request names the stock', async () => {
    const { flow, srv } = await ready();
    expect(flow.state.stock).toBe('NVDAc');
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    expect(quoteBody(srv.calls)).toEqual({ buyer: BUYER, stock: 'NVDAc' });
    expect(flow.state).toMatchObject({ step: 'quoted', problems: [] });
  });

  it.each([
    ['NVDAc', true],
    ['AAPLc', true],
    ['METAc', true],
    ['GOOGLc', true],
    ['AMZNc', true],
    ['TSLAc', true],
    ['MSFTc', true],
    ['SPXCc', false],
    ['SNDKc', true],
    ['MSTRc', true],
  ])('%s: can be picked and quoted is %s', async (stock, listed) => {
    const req = await serverRequirements(listed ? (stock as 'NVDAc') : 'NVDAc');
    const { flow, srv } = await ready({ srv: server(req) });
    await flow.connect();
    flow.setAttested(true);
    flow.setStock(stock);
    if (!listed) {
      expect(flow.state).toMatchObject({
        stock: 'NVDAc',
        error: `Unknown stock: pick one of ${STOCK_SYMBOLS.join(', ')}.`,
      });
      return;
    }
    expect(flow.state.stock).toBe(stock);
    await flow.quote();
    expect(quoteBody(srv.calls)).toEqual({ buyer: BUYER, stock });
    expect(flow.state).toMatchObject({ step: 'quoted', problems: [] });
    expect(flow.state.requirements?.extra.stock).toBe(stock);
  });

  it('an unknown stock sends nothing', async () => {
    const { flow, srv } = await ready();
    flow.setStock('XYZc');
    expect(flow.state.stock).toBe('NVDAc');
    expect(srv.calls).toHaveLength(0);
  });

  it('does not sign a quote for another stock than the one picked', async () => {
    const { flow, w } = await ready({ srv: server(await serverRequirements('NVDAc')) });
    flow.setStock('MSTRc');
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    expect(flow.state.problems).toEqual(['the quote is for NVDAc, not for MSTRc, the stock picked']);
    await flow.pay();
    expect(w?.request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'eth_signTypedData_v4' }));
  });

  // Decided on 28 Dec 2026: recording mode, for the public video (the server's RECORDING=on marks the page, and
  // main.ts reads the mark). The page shows no picker; the call is tagged with the default stock, which stays.
  it('recording mode is off unless the page is marked', async () => {
    const { flow } = await ready();
    expect(flow.state.recording).toBe(false);
  });

  it('recording mode: tagged with the default stock, which cannot be changed, and no error names a stock', async () => {
    const srv = server(await serverRequirements());
    const flow = createFlow({ fetch: srv.fetch, wallet: wallet(), onChange: () => undefined, recording: true });
    expect(flow.state).toMatchObject({ recording: true, stock: 'NVDAc' });
    await flow.connect();
    for (const stock of ['MSTRc', 'SPXCc']) {
      flow.setStock(stock);
      expect(flow.state).toMatchObject({ stock: 'NVDAc', error: null });
    }
    flow.setAttested(true);
    await flow.quote();
    expect(quoteBody(srv.calls)).toEqual({ buyer: BUYER, stock: 'NVDAc' });
    expect(flow.state).toMatchObject({ step: 'quoted', problems: [] });
  });

  it('the stock is fixed once a quote is asked for', async () => {
    const { flow } = await ready();
    await flow.connect();
    flow.setAttested(true);
    await flow.quote();
    flow.setStock('AAPLc');
    expect(flow.state.stock).toBe('NVDAc');
    await flow.pay();
    flow.setStock('AAPLc');
    expect(flow.state).toMatchObject({ step: 'paid', stock: 'NVDAc' });
  });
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

// R2: the reference data (Base mainnet, read-only) is loaded on its own, apart from the buy flow: it never makes the
// page busy, never shows in the buy flow's errors, and the buy flow's requests stay as they were.
describe('reference data (R2, Base mainnet, read-only)', () => {
  function referenceServer(answers: ([number, unknown] | 'network')[]) {
    const urls: string[] = [];
    const fetch: Fetch = (url) => {
      urls.push(url);
      const answer = answers.shift() ?? 'network';
      if (answer === 'network') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(new Response(JSON.stringify(answer[1]), { status: answer[0] }));
    };
    const states: State[] = [];
    const flow = createFlow({ fetch, wallet: wallet(), onChange: (s) => states.push(s) });
    return { flow, urls, states };
  }

  it('starts without any, then loads the snapshot from GET /reference', async () => {
    const reference = await serverReference();
    const { flow, urls, states } = referenceServer([[200, reference]]);
    expect(flow.state.reference).toBeNull();
    await flow.loadReference();
    expect(flow.state.reference).toEqual(reference);
    expect(urls).toEqual(['/reference']);
    expect(flow.state).toMatchObject({ step: 'start', busy: false, error: null });
    expect(states.some((s) => s.busy)).toBe(false);
  });

  it('a newer snapshot replaces the one shown', async () => {
    const { flow } = referenceServer([
      [200, await serverReference()],
      [200, await serverReference('stale')],
    ]);
    await flow.loadReference();
    await flow.loadReference();
    expect(flow.state.reference?.state).toBe('stale');
  });

  it('a server without reference data (404): none shown', async () => {
    const { flow } = referenceServer([
      [200, await serverReference()],
      [404, { error: 'not_found' }],
    ]);
    await flow.loadReference();
    await flow.loadReference();
    expect(flow.state.reference).toBeNull();
  });

  it('a 451 blocks the page, as every other answer does', async () => {
    const { flow } = referenceServer([[451, { error: 'unavailable_in_region' }]]);
    await flow.loadReference();
    expect(flow.state.step).toBe('blocked');
  });

  it.each<[string, [number, unknown] | 'network']>([
    ['a 502', [502, { error: 'reference_unavailable' }]],
    ['a network failure', 'network'],
    ['a malformed snapshot', [200, { entries: 'x' }]],
  ])('%s keeps the last snapshot, marked stale, and is not a buy-flow error', async (_name, failure) => {
    const reference = await serverReference();
    const { flow } = referenceServer([[200, reference], failure]);
    await flow.loadReference();
    await flow.loadReference();
    expect(flow.state.reference).toEqual({
      ...reference,
      state: 'stale',
      entries: reference.entries.map((e) => ({ ...e, stale: true })),
    });
    expect(flow.state.error).toBeNull();
  });

  it('a failure with nothing loaded yet shows nothing, and an unavailable snapshot stays as it is', async () => {
    const first = referenceServer([[502, { error: 'reference_unavailable' }]]);
    await first.flow.loadReference();
    expect(first.flow.state.reference).toBeNull();
    const unavailable = await serverReference('unavailable');
    const second = referenceServer([[200, unavailable], 'network']);
    await second.flow.loadReference();
    await second.flow.loadReference();
    expect(second.flow.state.reference).toEqual(unavailable);
  });
});
