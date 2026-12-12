import { type Hex, bytesToHex, concatBytes, hexToBytes, requireBytes32 } from './bytes.ts';
import { deriveCallId } from './callId.ts';
import { randomSalt } from './seal.ts';

/**
 * The stock picker (decided on 12 Dec 2026): the tokenized stocks a call can be tagged with, NVDAc first and the
 * default. Each is listed by Coinbase's Tokenized Stocks API and checked on Base mainnet (docs/PROVENANCE.md). The tag
 * only picks the reference data shown beside a call; every call settles on the deployment's MOCK FEED.
 */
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

/** The tag's width: the symbol in ASCII, zero-padded, in the first 8 bytes of the quote id. */
const TAG_BYTES = 8;
const RANDOM_BYTES = 32 - TAG_BYTES;

export function isStockSymbol(value: unknown): value is StockSymbol {
  return typeof value === 'string' && (STOCK_SYMBOLS as readonly string[]).includes(value);
}

/** A stock on the list, exactly as written there; anything else throws. */
export function requireStock(value: unknown, label = 'stock'): StockSymbol {
  if (!isStockSymbol(value)) throw new Error(`${label}: unknown stock symbol (one of ${STOCK_SYMBOLS.join(', ')})`);
  return value;
}

function tagOf(stock: StockSymbol): Uint8Array {
  const tag = new Uint8Array(TAG_BYTES);
  for (let i = 0; i < stock.length; i++) tag[i] = stock.charCodeAt(i);
  return tag;
}

/**
 * A quote id tagged with the stock: the symbol in ASCII in bytes 0–7 (zero-padded), then 24 random bytes. The quote
 * signer signs it, and the escrow emits it in Deposited, so the tag is on-chain with the call. The random part keeps
 * quote ids unique.
 */
export function stockQuoteId(stock: StockSymbol, random: Uint8Array): Hex {
  if (random.length !== RANDOM_BYTES) throw new Error(`stockQuoteId: expected ${String(RANDOM_BYTES)} random bytes`);
  return bytesToHex(concatBytes(tagOf(requireStock(stock)), random));
}

/** A fresh quote id for the stock, its random part from the platform CSPRNG. */
export function newStockQuoteId(stock: StockSymbol): Hex {
  return stockQuoteId(stock, hexToBytes(randomSalt()).slice(0, RANDOM_BYTES));
}

/** The stock a quote id is tagged with, or null if it carries no stock on the list. */
export function stockOfQuoteId(quoteId: Hex): StockSymbol | null {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(requireBytes32(quoteId, 'quoteId'));
  } catch {
    return null;
  }
  for (const stock of STOCK_SYMBOLS) {
    const tag = tagOf(stock);
    if (tag.every((b, i) => bytes[i] === b)) return stock;
  }
  return null;
}

export interface StockOfCallInput {
  chainId: bigint;
  /** The escrow contract. */
  escrow: Hex;
  buyer: Hex;
  quoteId: Hex;
  callId: Hex;
}

/**
 * The stock of a call, from a quote id someone gives: only if the call id was made from that quote id (with the
 * chain, the escrow and the buyer), and the quote id carries a stock on the list. Null otherwise.
 */
export function stockOfCall(input: StockOfCallInput): StockSymbol | null {
  const derived = deriveCallId({
    chainId: input.chainId,
    escrow: input.escrow,
    buyer: input.buyer,
    quoteId: input.quoteId,
  });
  if (derived !== requireBytes32(input.callId, 'callId')) return null;
  return stockOfQuoteId(input.quoteId);
}
