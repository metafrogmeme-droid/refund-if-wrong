// The reference data service (R2; by stock since the stock picker of 12 Dec 2026): the recorded sources behind a fake
// fetch, a fake clock, no network.
import { describe, expect, it } from 'vitest';
import {
  type Fetch,
  REFERENCE_LABEL,
  REFRESH_MS,
  type ReferenceEntry,
  TIMEOUT_MS,
  createReferenceService,
} from '../../src/reference/service.ts';
import {
  API,
  GOOGL,
  MAPPING,
  PAGE_1,
  PAGE_2,
  RECORDED_AT,
  RKT,
  RPC,
  TSLA,
  fakeSources,
} from '../fixtures/reference.ts';

const T0 = '2026-12-07T14:02:23Z';
const LATER = '2026-12-07T14:03:23Z';

function setup(
  stocks: readonly { stock: string; token: `0x${string}` }[] = MAPPING,
  wrap = (f: Fetch): Fetch => f,
  timeoutMs?: number,
) {
  const src = fakeSources();
  const clock = { t: RECORDED_AT };
  const service = createReferenceService({
    stocks,
    rpcUrl: RPC,
    fetch: wrap(src.fetch),
    now: () => clock.t,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const later = (ms = REFRESH_MS) => {
    clock.t += ms;
  };
  return { src, service, later };
}

const TSLA_ENTRY: ReferenceEntry = {
  stock: 'TSLAc',
  token: { address: TSLA.token, symbol: 'TSLAc', name: 'Tesla Inc.', multiplier: '1' },
  navFeed: TSLA.feed,
  nav: { value: '371.335', updatedAt: '2026-12-07T13:58:35Z', from: 'eth_call' },
  fetchedAt: T0,
  stale: false,
};
const GOOGL_ENTRY: ReferenceEntry = {
  stock: 'GOOGLc',
  token: { address: GOOGL.token, symbol: 'GOOGLc', name: 'Alphabet Inc.', multiplier: '1.0003771186767842' },
  navFeed: GOOGL.feed,
  nav: { value: '289.50413625', updatedAt: '2026-12-07T11:45:00Z', from: 'eth_call' },
  fetchedAt: T0,
  stale: false,
};
const RKT_ENTRY: ReferenceEntry = {
  stock: 'RKTc',
  token: { address: RKT.token, symbol: 'RKTc', name: 'Rocket Companies, Inc.', multiplier: '1' },
  navFeed: null,
  nav: null,
  fetchedAt: T0,
  stale: false,
};

describe('a fresh snapshot', () => {
  it('puts each stock next to its token on Base mainnet, with the NAV value read on-chain', async () => {
    const { service } = setup();
    expect(await service.snapshot()).toEqual({
      label: 'Reference data (Base mainnet, read-only)',
      chainId: 8453,
      state: 'fresh',
      fetchedAt: T0,
      entries: [TSLA_ENTRY, GOOGL_ENTRY, RKT_ENTRY],
    });
    expect(REFERENCE_LABEL).toBe('Reference data (Base mainnet, read-only)');
  });

  it('reads the feed list, the two pages that hold the tokens, and one eth_call batch: each with a timeout', async () => {
    const { service, src } = setup();
    await service.snapshot();
    expect(src.sent.map((s) => `${s.method} ${s.url}`).sort()).toEqual(
      [
        `GET ${API}/nav-feeds`,
        `GET ${API}?page_size=100`,
        `GET ${API}?page_size=100&page_token=${encodeURIComponent(PAGE_1.next_page_token)}`,
        `POST ${RPC}`,
      ].sort(),
    );
    expect(src.sent.every((s) => s.signal)).toBe(true);
  });

  it('asks the sources at most once a minute, and shares one refresh between requests that come together', async () => {
    const { service, src, later } = setup();
    await Promise.all([service.snapshot(), service.snapshot(), service.snapshot()]);
    expect(src.sent).toHaveLength(4);
    later(REFRESH_MS - 1);
    await service.snapshot();
    expect(src.sent).toHaveLength(4);
    later(1);
    expect(await service.snapshot()).toMatchObject({ state: 'fresh', fetchedAt: '2026-12-07T14:03:23Z' });
    expect(src.sent).toHaveLength(8);
  });
});

describe('when a source is down: the cached data, marked stale', () => {
  it.each(['down', 'http-503', 'not-json'] as const)(
    'the API %s after a good read: the cached tokens with their time, the NAV value read again on-chain',
    async (api) => {
      const { service, src, later } = setup();
      await service.snapshot();
      src.set({ api });
      later();
      const snap = await service.snapshot();
      expect(snap).toMatchObject({ state: 'stale', fetchedAt: T0 });
      expect(snap.entries).toEqual([
        { ...TSLA_ENTRY, stale: true },
        { ...GOOGL_ENTRY, stale: true },
        { ...RKT_ENTRY, stale: true },
      ]);
      expect(src.sent.filter((s) => s.method === 'POST')).toHaveLength(2);
    },
  );

  it('both down after a good read: everything from the cache, marked stale with the time it was read', async () => {
    const { service, src, later } = setup();
    await service.snapshot();
    src.set({ api: 'down', rpc: 'down' });
    later();
    expect(await service.snapshot()).toEqual({
      label: REFERENCE_LABEL,
      chainId: 8453,
      state: 'stale',
      fetchedAt: T0,
      entries: [
        { ...TSLA_ENTRY, stale: true },
        { ...GOOGL_ENTRY, stale: true },
        { ...RKT_ENTRY, stale: true },
      ],
    });
  });

  it.each(['down', 'http-503', 'not-json'] as const)(
    'the RPC %s, the API up: the NAV values come from the API (the same Chainlink feeds), not stale',
    async (rpc) => {
      const { service, src } = setup();
      src.set({ rpc });
      const snap = await service.snapshot();
      expect(snap).toMatchObject({ state: 'fresh', fetchedAt: T0 });
      expect(snap.entries).toEqual([
        { ...TSLA_ENTRY, nav: { value: '371.335', updatedAt: '2026-12-07T13:58:35Z', from: 'api' } },
        { ...GOOGL_ENTRY, nav: { value: '289.50413625', updatedAt: '2026-12-07T11:45:00Z', from: 'api' } },
        RKT_ENTRY,
      ]);
    },
  );

  it('the RPC down after a good read: the fresh API value wins over the cached on-chain one', async () => {
    const { service, src, later } = setup();
    await service.snapshot();
    src.set({ rpc: 'down' });
    later();
    const snap = await service.snapshot();
    expect(snap).toMatchObject({ state: 'fresh', fetchedAt: LATER });
    expect(snap.entries[0]?.nav).toEqual({ value: '371.335', updatedAt: '2026-12-07T13:58:35Z', from: 'api' });
  });

  it('an RPC that answers for another chain is not used: the NAV values come from the API', async () => {
    const { service, src } = setup();
    src.set({ chainId: '0x14a34' });
    const snap = await service.snapshot();
    expect(snap.state).toBe('fresh');
    expect(snap.entries.map((e) => e.nav?.from)).toEqual(['api', 'api', undefined]);
  });

  it('nothing read yet and the API down: unavailable, nothing shown, and nothing asked of the RPC', async () => {
    const { service, src } = setup();
    src.set({ api: 'down' });
    expect(await service.snapshot()).toEqual({
      label: REFERENCE_LABEL,
      chainId: 8453,
      state: 'unavailable',
      fetchedAt: null,
      entries: [],
    });
    expect(src.sent.filter((s) => s.method === 'POST')).toHaveLength(0);
  });

  it('does not ask a source that is down again before a minute has passed, then recovers', async () => {
    const { service, src, later } = setup();
    src.set({ api: 'down' });
    await service.snapshot();
    const asked = src.sent.length;
    later(REFRESH_MS - 1);
    expect((await service.snapshot()).state).toBe('unavailable');
    expect(src.sent).toHaveLength(asked);
    src.set({ api: 'up' });
    later(1);
    expect(await service.snapshot()).toMatchObject({ state: 'fresh', fetchedAt: LATER });
  });

  it('an answer larger than any page of the API counts as no answer', async () => {
    const { service } = setup(
      MAPPING,
      (f) => (input, init) =>
        input.endsWith('/nav-feeds')
          ? Promise.resolve(new Response(`{"nav_feeds":[],"pad":"${'x'.repeat(2_000_001)}"}`))
          : f(input, init),
    );
    expect((await service.snapshot()).state).toBe('unavailable');
  });
});

// R3 (7 Dec 2026): a source that takes the request and never answers. Each request gives up after the timeout (5 s;
// 50 ms here, so the tests do not wait), and the snapshot comes back with the same fallbacks as for a source that is down.
describe('when a source does not answer at all: given up after the timeout', () => {
  const QUICK = 50;
  const quick = () => setup(MAPPING, undefined, QUICK);
  const timed = async <T>(work: Promise<T>) => {
    const started = Date.now();
    const value = await work;
    return { value, ms: Date.now() - started };
  };

  it('waits 5 seconds for each request by default', () => {
    expect(TIMEOUT_MS).toBe(5_000);
  });

  it('nothing read yet and the API silent: unavailable once the timeout has passed, and nothing asked of the RPC', async () => {
    const { service, src } = quick();
    src.set({ api: 'hang' });
    const { value, ms } = await timed(service.snapshot());
    expect(value).toMatchObject({ state: 'unavailable', fetchedAt: null, entries: [] });
    expect(ms).toBeGreaterThanOrEqual(QUICK - 5);
    expect(ms).toBeLessThan(2_000);
    expect(src.sent.filter((s) => s.method === 'POST')).toHaveLength(0);
  });

  it('the API and the RPC silent after a good read: the cached data, marked stale with the time it was read', async () => {
    const { service, src, later } = quick();
    await service.snapshot();
    src.set({ api: 'hang', rpc: 'hang' });
    later();
    const { value, ms } = await timed(service.snapshot());
    expect(value).toMatchObject({ state: 'stale', fetchedAt: T0 });
    expect(value.entries).toEqual([
      { ...TSLA_ENTRY, stale: true },
      { ...GOOGL_ENTRY, stale: true },
      { ...RKT_ENTRY, stale: true },
    ]);
    expect(ms).toBeLessThan(2_000);
  });

  it('the RPC silent: the NAV values come from the API, read at the same time', async () => {
    const { service, src, later } = quick();
    await service.snapshot();
    src.set({ rpc: 'hang' });
    later();
    const { value, ms } = await timed(service.snapshot());
    expect(value).toMatchObject({ state: 'fresh', fetchedAt: LATER });
    expect(value.entries.map((e) => e.nav?.from)).toEqual(['api', 'api', undefined]);
    expect(ms).toBeLessThan(2_000);
  });
});

describe('stocks without a listed token or a NAV feed', () => {
  it('a token the API does not list: no token, and no NAV value', async () => {
    const UNLISTED = '0xb200000000000000000000c85a31389d71f3ecfb' as const;
    const { service } = setup(
      [{ stock: 'TSLAc', token: UNLISTED }],
      (f) => (input, init) =>
        input.includes(`page_token=${encodeURIComponent(PAGE_2.next_page_token)}`)
          ? Promise.resolve(Response.json({ tokens: [] }))
          : f(input, init),
    );
    const snap = await service.snapshot();
    expect(snap.state).toBe('fresh');
    expect(snap.entries).toEqual([
      {
        stock: 'TSLAc',
        token: null,
        navFeed: '0x408e44f504A7371a345F03a73dDC96A4b48e8aa7',
        nav: null,
        fetchedAt: T0,
        stale: false,
      },
    ]);
  });

  it('a listed token without a NAV feed sends no eth_call for it', async () => {
    const { service, src } = setup([{ stock: 'RKTc', token: RKT.token.toLowerCase() as `0x${string}` }]);
    expect((await service.snapshot()).entries).toEqual([RKT_ENTRY]);
    expect(src.sent.filter((s) => s.method === 'POST')).toHaveLength(0);
  });
});
