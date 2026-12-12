// The stock picker (12 Dec 2026): the nine stocks a call can be tagged with, each with the same read-only reference
// data as NVDAc. Their token addresses on Base mainnet come from Coinbase's Tokenized Stocks API, the source Base's
// documentation names, and were checked on-chain (docs/PROVENANCE.md). The recorded answers stand in for the network.
import { STOCK_SYMBOLS } from '@riw/core';
import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { roundsBatch } from '../../src/reference/chainlink.ts';
import { createReferenceService } from '../../src/reference/service.ts';
import { BASE_MAINNET_STOCKS } from '../../src/reference/stocks.ts';
import {
  NAV_FEEDS,
  RPC,
  STOCKS_PAGE,
  STOCKS_RECORDED_AT,
  STOCKS_RPC_REQUEST,
  fakeSources,
} from '../fixtures/reference.ts';

/** The ten stocks asked for on 12 Dec 2026, and the token address each one has on Base mainnet; SPXCc has none. */
const ASKED: readonly (readonly [string, string | null])[] = [
  ['NVDAc', '0xb20000000000000000000078ee7ce2fE4908108C'],
  ['AAPLc', '0xb200000000000000000000C2e324d24d7eEcd1fb'],
  ['METAc', '0xb2000000000000000000008bC8786B856E61707C'],
  ['GOOGLc', '0xb2000000000000000000002D0BA3164cc74f58B7'],
  ['AMZNc', '0xb200000000000000000000d9192b6B456483C2E8'],
  ['TSLAc', '0xb2000000000000000000001e800a7f5189430cD0'],
  ['MSFTc', '0xB200000000000000000000Ab99cFa739E253872B'],
  ['SPXCc', null],
  ['SNDKc', '0xb200000000000000000000397293Cb8cda9a10c5'],
  ['MSTRc', '0xb2000000000000000000004884b426556b92883d'],
];

/** The nine recorded NAV values (8 decimals, read with eth_call at 10:11:41 UTC on 12 Dec 2026) and their times. */
const NAV: Record<string, [string, string]> = {
  NVDAc: ['127.97880785', '2026-12-11T21:10:28Z'],
  AAPLc: ['339.64321883', '2026-12-11T20:11:08Z'],
  METAc: ['688.18587968', '2026-12-11T21:30:47Z'],
  GOOGLc: ['269.58662782', '2026-12-11T21:03:22Z'],
  AMZNc: ['253.01999999', '2026-12-11T17:26:14Z'],
  TSLAc: ['350.40999999', '2026-12-11T23:14:56Z'],
  MSFTc: ['441.79749638', '2026-12-12T00:59:27Z'],
  SNDKc: ['689.83999992', '2026-12-12T00:55:32Z'],
  MSTRc: ['61.515', '2026-12-12T00:06:10Z'],
};

const recorded = () => {
  const src = fakeSources('stocks');
  const service = createReferenceService({
    stocks: BASE_MAINNET_STOCKS,
    rpcUrl: RPC,
    fetch: src.fetch,
    now: () => STOCKS_RECORDED_AT,
  });
  return { src, service };
};

const listed = (address: string) =>
  STOCKS_PAGE.tokens.find((t) => String(t.contract_address).toLowerCase() === address.toLowerCase());
const navFeedOf = (address: string) =>
  NAV_FEEDS.nav_feeds.find((f) => f.contract_address.toLowerCase() === address.toLowerCase())?.nav_feed_address;

describe('the built-in stock list', () => {
  it("is the core's stock list, in the same order: NVDAc first", () => {
    expect(BASE_MAINNET_STOCKS.map((s) => s.stock)).toEqual([...STOCK_SYMBOLS]);
    expect(Object.isFrozen(BASE_MAINNET_STOCKS)).toBe(true);
  });

  it('gives each stock its own token address, checksummed (EIP-55) as the API writes it', () => {
    for (const { token } of BASE_MAINNET_STOCKS) expect(token).toBe(getAddress(token));
    expect(new Set(BASE_MAINNET_STOCKS.map((s) => s.token.toLowerCase())).size).toBe(BASE_MAINNET_STOCKS.length);
  });

  it('keeps NVDAc at the address chosen on 7 Dec 2026 (R3)', () => {
    expect(BASE_MAINNET_STOCKS[0]).toEqual({ stock: 'NVDAc', token: '0xb20000000000000000000078ee7ce2fE4908108C' });
  });
});

describe('all ten stocks asked for, one row each', () => {
  it.each(ASKED)('%s: token %s', async (symbol, address) => {
    const entry = BASE_MAINNET_STOCKS.find((s) => s.stock === symbol);
    if (address === null) {
      // Not in Coinbase's list on 12 Dec 2026, so not verified: left out, and no reference data is read for it.
      expect(entry).toBeUndefined();
      const { service } = recorded();
      expect((await service.snapshot()).entries.map((e) => e.stock)).not.toContain(symbol);
      return;
    }
    expect(entry?.token).toBe(address);
    // The recorded API record for that address has that symbol, and the API lists a NAV feed for it.
    expect(listed(address)?.symbol).toBe(symbol);
    expect(navFeedOf(address)).toMatch(/^0x[0-9a-fA-F]{40}$/);

    // The same read-only reference data as NVDAc: the API's details and the NAV value read on Base mainnet.
    const { service } = recorded();
    const snap = await service.snapshot();
    expect(snap).toMatchObject({ label: 'Reference data (Base mainnet, read-only)', chainId: 8453, state: 'fresh' });
    const shown = snap.entries.find((e) => e.stock === symbol);
    const [value, updatedAt] = NAV[symbol] ?? [];
    expect(shown).toEqual({
      stock: symbol,
      token: {
        address,
        symbol,
        name: listed(address)?.name,
        multiplier: String(listed(address)?.multiplier),
      },
      navFeed: navFeedOf(address),
      nav: { value, updatedAt, from: 'eth_call' },
      fetchedAt: '2026-12-12T10:11:41Z',
      stale: false,
    });
  });
});

describe('one refresh for all nine stocks', () => {
  it('sends the recorded batch, byte for byte: eth_chainId and two eth_calls per NAV feed, in stock order', async () => {
    const { service, src } = recorded();
    await service.snapshot();
    const posts = src.sent.filter((s) => s.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual(STOCKS_RPC_REQUEST);
  });

  it("stays under the public endpoint's 25 requests a second: 19 calls in the one batch", () => {
    const feeds = BASE_MAINNET_STOCKS.map((s) => navFeedOf(s.token) ?? '');
    expect(feeds.every((f) => f !== '')).toBe(true);
    expect(roundsBatch(feeds)).toHaveLength(19);
    expect(roundsBatch(feeds).length).toBeLessThan(25);
  });

  it('reads the feed list and one page of the API, each with a timeout', async () => {
    const { service, src } = recorded();
    await service.snapshot();
    expect(src.sent.filter((s) => s.method === 'GET')).toHaveLength(2);
    expect(src.sent.every((s) => s.signal)).toBe(true);
  });
});
