// The stock picker (12 Dec 2026), browser side: the stocks a call can be tagged with, and the tag its quote id
// carries. Copied from packages/core/src/stock.ts (the browser build imports nothing); a test keeps them identical.
// The tag only picks the reference data shown beside a call: every call settles on the MOCK FEED.

export const STOCK_SYMBOLS = Object.freeze([
  'NVDAc',
  'AAPLc',
  'METAc',
  'GOOGLc',
  'AMZNc',
  'TSLAc',
  'MSFTc',
  'SNDKc',
  'MSTRc',
] as const);

export type StockSymbol = (typeof STOCK_SYMBOLS)[number];

export const DEFAULT_STOCK: StockSymbol = 'NVDAc';

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

export function isStockSymbol(value: unknown): value is StockSymbol {
  return typeof value === 'string' && (STOCK_SYMBOLS as readonly string[]).includes(value);
}

/** The tag: the symbol in ASCII in the first 8 bytes, zero-padded, as 16 lower-case hex digits. */
function tagHex(stock: StockSymbol): string {
  return Array.from(stock, (c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .padEnd(16, '0');
}

/** The stock a quote id is tagged with, or null if it carries no stock on the list. */
export function stockOfQuoteId(quoteId: string): StockSymbol | null {
  if (!BYTES32.test(quoteId)) return null;
  const tag = quoteId.slice(2, 18).toLowerCase();
  return STOCK_SYMBOLS.find((stock) => tagHex(stock) === tag) ?? null;
}
