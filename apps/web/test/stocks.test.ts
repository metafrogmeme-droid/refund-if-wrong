// The stock picker (12 Dec 2026), browser side: the page's copy of the stock list and of the quote id's stock tag. The
// browser build imports nothing, so apps/web/src/stocks.ts copies packages/core/src/stock.ts; these tests keep them equal.
import {
  DEFAULT_STOCK as CORE_DEFAULT_STOCK,
  type Hex,
  STOCK_SYMBOLS as CORE_STOCK_SYMBOLS,
  stockOfQuoteId as coreStockOfQuoteId,
  stockQuoteId,
} from '@riw/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STOCK, STOCK_SYMBOLS, isStockSymbol, stockOfQuoteId } from '../src/stocks.ts';

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const RANDOM = '0102030405060708090a0b0c0d0e0f101112131415161718';

describe("the page's stock list", () => {
  it('is the core list, in the same order, with the same default', () => {
    expect(STOCK_SYMBOLS).toEqual(CORE_STOCK_SYMBOLS);
    expect(DEFAULT_STOCK).toBe(CORE_DEFAULT_STOCK);
    expect(Object.isFrozen(STOCK_SYMBOLS)).toBe(true);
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
  ])('%s: on the picker is %s', (symbol, listed) => {
    expect(isStockSymbol(symbol)).toBe(listed);
  });

  it.each([['nvdac'], ['NVDA'], [''], ['SPCXc'], [7], [null], [undefined], [{}]])('%j is not a stock', (value) => {
    expect(isStockSymbol(value)).toBe(false);
  });
});

describe("the quote id's stock tag, read as the core reads it", () => {
  const cases: [string, string][] = [
    ...CORE_STOCK_SYMBOLS.map((s): [string, string] => [s, stockQuoteId(s, new Uint8Array(24).fill(0x11))]),
    ['upper-case hex', `0x${ascii('MSTRc').padEnd(16, '0')}${RANDOM}`.toUpperCase().replace('0X', '0x')],
    ['the SPXCc tag', `0x${ascii('SPXCc').padEnd(16, '0')}${RANDOM}`],
    ['no tag', `0x${'11'.repeat(32)}`],
    ['a tag without its zero padding', `0x${ascii('NVDAc')}ff0000${RANDOM}`],
    ['not 32 bytes', `0x${ascii('NVDAc').padEnd(16, '0')}`],
    ['not hex', `0x${ascii('NVDAc').padEnd(16, '0')}${'zz'.repeat(24)}`],
    ['no 0x', `${ascii('NVDAc').padEnd(16, '0')}${RANDOM}`],
  ];

  it.each(cases)('%s', (_name, quoteId) => {
    expect(stockOfQuoteId(quoteId)).toBe(coreStockOfQuoteId(quoteId as Hex));
  });

  it('reads every stock back from its tag', () => {
    for (const stock of CORE_STOCK_SYMBOLS) {
      expect(stockOfQuoteId(stockQuoteId(stock, new Uint8Array(24)))).toBe(stock);
    }
  });
});
