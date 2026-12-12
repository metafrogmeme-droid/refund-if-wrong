// The stock picker (12 Dec 2026): the stocks a call can be tagged with, and the tag the quote id carries. The tag only
// says which stock's reference data is shown beside the call; the call settles on the deployment's MOCK FEED.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STOCK,
  type Hex,
  STOCK_SYMBOLS,
  deriveCallId,
  isStockSymbol,
  newStockQuoteId,
  requireStock,
  stockOfCall,
  stockOfQuoteId,
  stockQuoteId,
} from '../src/index.ts';

/**
 * The ten stocks asked for on 12 Dec 2026, NVDAc (there since R3) included. Nine are listed by Coinbase's Tokenized
 * Stocks API and checked on Base mainnet (docs/PROVENANCE.md). SPXCc is not listed there, so it is left out.
 */
const ASKED: readonly (readonly [string, boolean])[] = [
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
];

const RANDOM = Uint8Array.from({ length: 24 }, (_, i) => i + 1);
const RANDOM_HEX = Array.from(RANDOM, (b) => b.toString(16).padStart(2, '0')).join('');
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');

describe('the stock list', () => {
  it('is the nine verified stocks, NVDAc first and the default', () => {
    expect(STOCK_SYMBOLS).toEqual(['NVDAc', 'AAPLc', 'METAc', 'GOOGLc', 'AMZNc', 'TSLAc', 'MSFTc', 'SNDKc', 'MSTRc']);
    expect(DEFAULT_STOCK).toBe('NVDAc');
    expect(STOCK_SYMBOLS[0]).toBe(DEFAULT_STOCK);
    expect(Object.isFrozen(STOCK_SYMBOLS)).toBe(true);
  });

  it('every symbol fits the 8-byte tag and is plain ASCII letters', () => {
    for (const symbol of STOCK_SYMBOLS) expect(symbol).toMatch(/^[A-Z]{1,7}c$/);
  });

  it('covers every stock asked for that could be verified, and nothing else', () => {
    expect([...STOCK_SYMBOLS].sort()).toEqual(
      ASKED.filter(([, ok]) => ok)
        .map(([s]) => s)
        .sort(),
    );
  });
});

describe('all ten stocks asked for, one row each', () => {
  it.each(ASKED)('%s: in the list is %s, and the tag says so end to end', (symbol, listed) => {
    expect(isStockSymbol(symbol)).toBe(listed);
    if (listed) {
      expect(requireStock(symbol)).toBe(symbol);
      const quoteId = stockQuoteId(requireStock(symbol), RANDOM);
      expect(stockOfQuoteId(quoteId)).toBe(symbol);
      const buyer: Hex = '0x00000000000000000000000000000000000000bb';
      const escrow: Hex = '0x00000000000000000000000000000000000000e5';
      const callId = deriveCallId({ chainId: 84532n, escrow, buyer, quoteId });
      expect(stockOfCall({ chainId: 84532n, escrow, buyer, quoteId, callId })).toBe(symbol);
    } else {
      expect(() => requireStock(symbol)).toThrow(`stock: unknown stock symbol (one of ${STOCK_SYMBOLS.join(', ')})`);
      // A quote id tagged with the symbol by someone else is not a stock either.
      expect(stockOfQuoteId(`0x${ascii(symbol).padEnd(16, '0')}${RANDOM_HEX}`)).toBeNull();
    }
  });
});

describe('an unknown symbol is rejected', () => {
  it.each([
    ['empty', ''],
    ['lower case', 'nvdac'],
    ['the plain ticker', 'NVDA'],
    ['the suffix in upper case', 'NVDAC'],
    ['made up', 'XYZc'],
    ['with a space before', ' NVDAc'],
    ['with a space after', 'NVDAc '],
    ['the one left out', 'SPXCc'],
    ['a listed stock not in the picker', 'SPCXc'],
    ['a number', 7],
    ['null', null],
    ['undefined', undefined],
    ['an object', { symbol: 'NVDAc' }],
  ])('%s', (_name, value) => {
    expect(isStockSymbol(value)).toBe(false);
    expect(() => requireStock(value, 'body.stock')).toThrow(/^body\.stock: unknown stock symbol/);
  });
});

describe('the stock tag in the quote id', () => {
  it('is the symbol in ASCII in the first 8 bytes, zero-padded, then the 24 random bytes as given', () => {
    expect(stockQuoteId('NVDAc', RANDOM)).toBe(`0x4e56444163000000${RANDOM_HEX}`);
    expect(stockQuoteId('GOOGLc', RANDOM)).toBe(`0x474f4f474c630000${RANDOM_HEX}`);
  });

  it('reads back for every stock, whatever the letter case of the hex digits', () => {
    for (const symbol of STOCK_SYMBOLS) {
      const quoteId = stockQuoteId(symbol, RANDOM);
      expect(stockOfQuoteId(quoteId)).toBe(symbol);
      expect(stockOfQuoteId(`0x${quoteId.slice(2).toUpperCase()}`)).toBe(symbol);
    }
  });

  it('needs exactly 24 random bytes', () => {
    expect(() => stockQuoteId('NVDAc', new Uint8Array(23))).toThrow(/24 random bytes/);
    expect(() => stockQuoteId('NVDAc', new Uint8Array(32))).toThrow(/24 random bytes/);
  });

  it.each([
    ['an untagged quote id (all random)', `0x${'11'.repeat(32)}`],
    ['all zeros', `0x${'00'.repeat(32)}`],
    ['a symbol with something after its padding', `0x4e56444163000001${RANDOM_HEX}`],
    ['a symbol in lower case', `0x${ascii('nvdac').padEnd(16, '0')}${RANDOM_HEX}`],
    ['not 32 bytes', '0x4e56444163000000'],
    ['not hex', `0x4e56444163000000${'zz'.repeat(24)}`],
  ])('carries no stock: %s', (_name, quoteId) => {
    expect(stockOfQuoteId(quoteId as Hex)).toBeNull();
  });

  it('newStockQuoteId tags the stock and draws the other 24 bytes from the CSPRNG', () => {
    const a = newStockQuoteId('MSTRc');
    const b = newStockQuoteId('MSTRc');
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(stockOfQuoteId(a)).toBe('MSTRc');
    expect(a.slice(0, 18)).toBe(b.slice(0, 18));
    expect(a.slice(18)).not.toBe(b.slice(18));
  });
});

describe('stockOfCall: the quote id must be the one the call id was made from', () => {
  const escrow: Hex = '0x00000000000000000000000000000000000000e5';
  const buyer: Hex = '0x00000000000000000000000000000000000000bb';
  const quoteId = stockQuoteId('AAPLc', RANDOM);
  const callId = deriveCallId({ chainId: 84532n, escrow, buyer, quoteId });

  it('gives the stock of the call, whatever the letter case of the call id', () => {
    expect(stockOfCall({ chainId: 84532n, escrow, buyer, quoteId, callId })).toBe('AAPLc');
    const upper: Hex = `0x${callId.slice(2).toUpperCase()}`;
    expect(stockOfCall({ chainId: 84532n, escrow, buyer, quoteId, callId: upper })).toBe('AAPLc');
  });

  it.each<[string, { buyer?: Hex; escrow?: Hex; chainId?: bigint; quoteId?: Hex }]>([
    ['another buyer', { buyer: '0x00000000000000000000000000000000000000cc' }],
    ['another escrow', { escrow: '0x00000000000000000000000000000000000000e6' }],
    ['another chain', { chainId: 31337n }],
    ['another quote id with the same stock', { quoteId: stockQuoteId('AAPLc', new Uint8Array(24)) }],
  ])('gives nothing for %s', (_name, patch) => {
    expect(stockOfCall({ chainId: 84532n, escrow, buyer, quoteId, callId, ...patch })).toBeNull();
  });

  it('gives nothing for the call of an untagged quote id', () => {
    const untagged: Hex = `0x${'11'.repeat(32)}`;
    const id = deriveCallId({ chainId: 84532n, escrow, buyer, quoteId: untagged });
    expect(stockOfCall({ chainId: 84532n, escrow, buyer, quoteId: untagged, callId: id })).toBeNull();
  });
});
