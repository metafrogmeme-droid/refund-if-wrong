// Coinbase's public Tokenized Stocks API (R2), read with recorded answers: no network, no key.
import { describe, expect, it } from 'vitest';
import {
  MAX_PAGES,
  PAGE_SIZE,
  TOKENIZED_STOCKS_API,
  findTokens,
  pageUrl,
  parseNavFeeds,
  parseTokenPage,
} from '../../src/reference/coinbase.ts';
import { API, GOOGL, NAV_FEEDS, PAGE_1, PAGE_2, RKT, TSLA } from '../fixtures/reference.ts';

describe('the API it reads', () => {
  it("is the public base URL in Base's documentation, which needs no key", () => {
    expect(TOKENIZED_STOCKS_API).toBe(API);
  });

  it('asks for pages of 100 records, and passes the next-page token on unchanged but encoded', () => {
    expect(PAGE_SIZE).toBe(100);
    expect(pageUrl(null)).toBe(`${API}?page_size=100`);
    expect(pageUrl('MHhi+/=')).toBe(`${API}?page_size=100&page_token=MHhi%2B%2F%3D`);
  });
});

describe('parseTokenPage: the recorded pages', () => {
  it('reads page 1: whole records, with no NAV value where the API sends none', () => {
    expect(parseTokenPage(PAGE_1)).toEqual({
      next: PAGE_1.next_page_token,
      tokens: [
        {
          address: '0xb200000000000000000000000D3176ee4af1102d',
          symbol: 'RKTc',
          name: 'Rocket Companies, Inc.',
          multiplier: 1,
          navPrice: null,
          navUpdatedAt: null,
        },
        {
          address: '0xB20000000000000000000019f6E7C675b73C2e4D',
          symbol: 'CRCLc',
          name: 'Circle Internet Group Inc.',
          multiplier: 1,
          navPrice: 44.54,
          navUpdatedAt: '2026-12-07T13:43:28Z',
        },
      ],
    });
  });

  it('reads page 2, with a multiplier that is not 1', () => {
    const page = parseTokenPage(PAGE_2);
    expect(page.next).toBe(PAGE_2.next_page_token);
    expect(page.tokens.map((t) => t.symbol)).toEqual(['CAVAc', 'TSLAc', 'GOOGLc']);
    expect(page.tokens[1]).toEqual({
      address: TSLA.token,
      symbol: 'TSLAc',
      name: 'Tesla Inc.',
      multiplier: 1,
      navPrice: 371.335,
      navUpdatedAt: '2026-12-07T13:58:35Z',
    });
    expect(page.tokens[2]).toMatchObject({ address: GOOGL.token, multiplier: 1.0003771186767842 });
  });

  it('the last page has no next-page token', () => {
    expect(parseTokenPage({ tokens: [] })).toEqual({ tokens: [], next: null });
    expect(parseTokenPage({ tokens: [], next_page_token: '' })).toEqual({ tokens: [], next: null });
  });

  const record = (patch: Record<string, unknown>) => ({ ...PAGE_2.tokens[1], ...patch });

  it('fields the API leaves out are absent, not guessed (it omits default values)', () => {
    const { tokens } = parseTokenPage({ tokens: [{ contract_address: TSLA.token }] });
    expect(tokens).toEqual([
      { address: TSLA.token, symbol: '', name: '', multiplier: null, navPrice: null, navUpdatedAt: null },
    ]);
  });

  it.each([
    ['a NAV value of zero (a token without a configured feed)', { nav_price: 0 }],
    ['a negative NAV value', { nav_price: -1 }],
    ['a NAV value without its update time', { nav_price_updated_at: undefined }],
    ['a NAV update time that is not a time', { nav_price_updated_at: 'yesterday' }],
    ['a NAV value that is not a number', { nav_price: '371.335' }],
  ])('treats %s as no usable NAV value', (_name, patch) => {
    const [token] = parseTokenPage({ tokens: [record(patch)] }).tokens;
    expect(token).toMatchObject({ navPrice: null, navUpdatedAt: null });
  });

  it.each([
    ['not an object', 'tokens'],
    ['null', null],
    ['no token list', { next_page_token: 'x' }],
    ['a token list that is not a list', { tokens: {} }],
    ['a record that is not an object', { tokens: ['TSLAc'] }],
    ['a record without an address', { tokens: [{ symbol: 'TSLAc' }] }],
    ['a record with a malformed address', { tokens: [{ contract_address: '0xb2000000' }] }],
    ['a symbol that is not text', { tokens: [record({ symbol: 7 })] }],
    ['a name that is not text', { tokens: [record({ name: ['Tesla'] })] }],
    ['a multiplier that is not a number', { tokens: [record({ multiplier: '1' })] }],
    ['a next-page token that is not text', { tokens: [], next_page_token: 3 }],
  ])('refuses a page with %s', (_name, body) => {
    expect(() => parseTokenPage(body)).toThrow(/tokenized-stocks/);
  });
});

describe('parseNavFeeds: the recorded feed list', () => {
  it('maps each token (by address, any case) to its Chainlink NAV feed, as the API wrote it', () => {
    const feeds = parseNavFeeds(NAV_FEEDS);
    expect(feeds.size).toBe(14);
    expect(feeds.get(TSLA.token.toLowerCase())).toBe(TSLA.feed);
    expect(feeds.get(GOOGL.token.toLowerCase())).toBe(GOOGL.feed);
    expect(feeds.has(RKT.token.toLowerCase())).toBe(false);
  });

  it.each([
    ['not an object', []],
    ['no feed list', {}],
    ['an entry that is not an object', { nav_feeds: [null] }],
    ['a malformed token address', { nav_feeds: [{ contract_address: '0x1', nav_feed_address: TSLA.feed }] }],
    ['a malformed feed address', { nav_feeds: [{ contract_address: TSLA.token, nav_feed_address: 'feed' }] }],
  ])('refuses a feed list with %s', (_name, body) => {
    expect(() => parseNavFeeds(body)).toThrow(/nav-feeds/);
  });
});

describe('findTokens: pages through the list until every wanted token is found', () => {
  function pages(answers: Record<string, unknown>) {
    const asked: string[] = [];
    const get = (url: string) => {
      asked.push(url);
      const token = new URL(url).searchParams.get('page_token') ?? '';
      return token in answers ? Promise.resolve(answers[token]) : Promise.reject(new Error('no such page'));
    };
    return { get, asked };
  }
  const recorded = () => pages({ '': PAGE_1, [PAGE_1.next_page_token]: PAGE_2 });

  it('stops at page 1 when everything wanted is there', async () => {
    const { get, asked } = recorded();
    const found = await findTokens(get, [RKT.token]);
    expect(asked).toEqual([pageUrl(null)]);
    expect([...found.keys()]).toEqual([RKT.token.toLowerCase()]);
  });

  it('goes on to page 2, and stops there although the API has more pages', async () => {
    const { get, asked } = recorded();
    const found = await findTokens(get, [TSLA.token.toLowerCase(), GOOGL.token, RKT.token]);
    expect(asked).toEqual([pageUrl(null), pageUrl(PAGE_1.next_page_token)]);
    expect(found.get(TSLA.token.toLowerCase())?.symbol).toBe('TSLAc');
    expect(found.get(GOOGL.token.toLowerCase())?.symbol).toBe('GOOGLc');
    expect(found.get(RKT.token.toLowerCase())?.symbol).toBe('RKTc');
  });

  it(`reads at most ${MAX_PAGES} pages for a token that is not listed, and leaves it out`, async () => {
    const { get, asked } = pages({ '': PAGE_1, [PAGE_1.next_page_token]: PAGE_2, [PAGE_2.next_page_token]: PAGE_2 });
    const found = await findTokens(get, ['0xb200000000000000000000000000000000000001']);
    expect(asked).toHaveLength(MAX_PAGES);
    expect(found.size).toBe(0);
  });

  it('stops at the last page', async () => {
    const { get, asked } = pages({ '': { tokens: PAGE_1.tokens } });
    expect((await findTokens(get, [TSLA.token])).size).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it('fails when a page cannot be read', async () => {
    const { get } = pages({ '': PAGE_1 });
    await expect(findTokens(get, [TSLA.token])).rejects.toThrow('no such page');
  });
});
