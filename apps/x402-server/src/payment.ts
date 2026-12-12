// x402 messages for the escrow variant of the flow, `escrow-3009` (docs/PLAN.md section 7). The buyer pays by
// signing an EIP-3009 ReceiveWithAuthorization whose nonce is the call id; the server relays it to the escrow, which
// pulls the payment and books it to that call in one transaction.
import { receiveAuthorizationTypedData } from '@riw/adapter-base';
import {
  type CallTerms,
  type ChainRef,
  type Hex,
  type SignedQuote,
  type StockSymbol,
  requireAddress,
  requireBytes32,
  requireChainRef,
} from '@riw/core';

export const X402_VERSION = 1;
export const SCHEME = 'escrow-3009';
export const PAYMENT_HEADER = 'x-payment';
export const PAYMENT_RESPONSE_HEADER = 'x-payment-response';

const MAX_HEADER_LENGTH = 8192;
const TERM_KEYS = ['amount', 'horizon', 'sealWindow', 'maxGap', 'revealWindow', 'settleWindow', 'flatBandBps'] as const;
const DECIMAL = /^(?:0|[1-9]\d{0,77})$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export class PaymentFormatError extends Error {
  override readonly name = 'PaymentFormatError';
}

export type TermsJson = Record<keyof CallTerms, string>;

export interface QuoteJson {
  buyer: Hex;
  quoteId: Hex;
  expiry: string;
  terms: TermsJson;
  signature: Hex;
}

/** EIP-712 typed data with every bigint as a decimal string, so it travels as JSON to any wallet. */
export interface AuthorizationTypedDataJson {
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  types: Record<string, readonly { name: string; type: string }[]>;
  primaryType: string;
  message: { from: Hex; to: Hex; value: string; validAfter: string; validBefore: string; nonce: Hex };
}

/** One entry of the 402 response's `accepts` list. */
export interface PaymentRequirements {
  scheme: typeof SCHEME;
  network: ChainRef;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  /** The escrow: it pulls the payment itself (receiveWithAuthorization), so nobody can front-run the booking. */
  payTo: Hex;
  maxTimeoutSeconds: number;
  asset: Hex;
  extra: {
    callId: Hex;
    /** The stock the call is tagged with (its quote id carries it). Reference data only: it settles on the MOCK FEED. */
    stock: StockSymbol;
    quote: QuoteJson;
    authorization: { validAfter: string; validBefore: string; typedData: AuthorizationTypedDataJson };
  };
}

/** The X-PAYMENT header's content: base64 of this JSON. */
export interface PaymentPayload {
  x402Version: typeof X402_VERSION;
  scheme: typeof SCHEME;
  network: ChainRef;
  payload: {
    quote: QuoteJson;
    authorization: { validAfter: string; validBefore: string; nonce: Hex };
    signature: Hex;
  };
}

export interface DecodedPayment {
  network: ChainRef;
  quote: SignedQuote;
  authorization: { validAfter: bigint; validBefore: bigint; nonce: Hex };
  /** The buyer's 65-byte EIP-3009 signature. */
  signature: Hex;
}

function fail(why: string): never {
  throw new PaymentFormatError(why);
}

function record(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label}: expected an object`);
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) if (!keys.includes(key)) fail(`${label}: unknown field ${key}`);
  for (const key of keys) if (!(key in o)) fail(`${label}: missing ${key}`);
  return o;
}

function decimal(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !DECIMAL.test(value)) fail(`${label}: expected a decimal string`);
  return BigInt(value);
}

function signature(value: unknown, label: string): Hex {
  if (typeof value !== 'string' || !SIGNATURE.test(value)) fail(`${label}: expected a 65-byte signature`);
  return value.toLowerCase() as Hex;
}

/** Runs a core validator, turning its error into a PaymentFormatError. */
function checked<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'invalid value');
  }
}

export function termsToJson(t: CallTerms): TermsJson {
  return {
    amount: t.amount.toString(),
    horizon: t.horizon.toString(),
    sealWindow: t.sealWindow.toString(),
    maxGap: t.maxGap.toString(),
    revealWindow: t.revealWindow.toString(),
    settleWindow: t.settleWindow.toString(),
    flatBandBps: t.flatBandBps.toString(),
  };
}

export function quoteToJson(q: SignedQuote): QuoteJson {
  return {
    buyer: q.buyer,
    quoteId: q.quoteId,
    expiry: q.expiry.toString(),
    terms: termsToJson(q.terms),
    signature: q.signature,
  };
}

/** Strictly parses a quote from JSON: exact fields, decimal strings, valid hex. */
export function quoteFromJson(value: unknown): SignedQuote {
  const o = record(value, ['buyer', 'quoteId', 'expiry', 'terms', 'signature'], 'quote');
  const t = record(o.terms, TERM_KEYS, 'quote.terms');
  return {
    buyer: checked(() => requireAddress(o.buyer, 'quote.buyer')),
    quoteId: checked(() => requireBytes32(o.quoteId, 'quote.quoteId')),
    expiry: decimal(o.expiry, 'quote.expiry'),
    terms: {
      amount: decimal(t.amount, 'terms.amount'),
      horizon: decimal(t.horizon, 'terms.horizon'),
      sealWindow: decimal(t.sealWindow, 'terms.sealWindow'),
      maxGap: decimal(t.maxGap, 'terms.maxGap'),
      revealWindow: decimal(t.revealWindow, 'terms.revealWindow'),
      settleWindow: decimal(t.settleWindow, 'terms.settleWindow'),
      flatBandBps: decimal(t.flatBandBps, 'terms.flatBandBps'),
    },
    signature: signature(o.signature, 'quote.signature'),
  };
}

export function encodePayment(payment: PaymentPayload): string {
  return btoa(JSON.stringify(payment));
}

/** Strictly decodes an X-PAYMENT header (size-limited base64 JSON, scheme escrow-3009, x402 version 1). */
export function decodePayment(header: string): DecodedPayment {
  if (header.length > MAX_HEADER_LENGTH) fail('payment header too large');
  if (!BASE64.test(header)) fail('payment header is not base64');
  let json: unknown;
  try {
    json = JSON.parse(atob(header));
  } catch {
    fail('payment header is not base64 JSON');
  }
  const top = record(json, ['x402Version', 'scheme', 'network', 'payload'], 'payment');
  if (top.x402Version !== X402_VERSION) fail('unsupported x402Version');
  if (top.scheme !== SCHEME) fail(`unsupported scheme (expected ${SCHEME})`);
  const network = checked(() => requireChainRef(top.network));
  const p = record(top.payload, ['quote', 'authorization', 'signature'], 'payment.payload');
  const auth = record(p.authorization, ['validAfter', 'validBefore', 'nonce'], 'payment.payload.authorization');
  return {
    network,
    quote: quoteFromJson(p.quote),
    authorization: {
      validAfter: decimal(auth.validAfter, 'authorization.validAfter'),
      validBefore: decimal(auth.validBefore, 'authorization.validBefore'),
      nonce: checked(() => requireBytes32(auth.nonce, 'authorization.nonce')),
    },
    signature: signature(p.signature, 'payment.payload.signature'),
  };
}

/** Typed data with bigints as decimal strings (JSON-safe). */
export function typedDataToJson(typed: unknown): AuthorizationTypedDataJson {
  return JSON.parse(
    JSON.stringify(typed, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)),
  ) as AuthorizationTypedDataJson;
}

/**
 * For buyers (the escrow-3009 client helper from docs/PLAN.md section 7): rebuilds the ReceiveWithAuthorization
 * typed data from the 402 response, with bigints restored and the standard EIP-3009 types, ready for any EIP-712
 * signer. The buyer should still check the amount, the token and that `to` is the escrow before signing.
 */
export function authorizationTypedDataFromJson(json: AuthorizationTypedDataJson) {
  return receiveAuthorizationTypedData({
    tokenName: json.domain.name,
    tokenVersion: json.domain.version,
    chainId: json.domain.chainId,
    token: json.domain.verifyingContract,
    from: json.message.from,
    to: json.message.to,
    value: BigInt(json.message.value),
    validAfter: BigInt(json.message.validAfter),
    validBefore: BigInt(json.message.validBefore),
    nonce: json.message.nonce,
  });
}

export function encodePaymentResponse(r: { transaction: string; network: ChainRef; payer: Hex }): string {
  return btoa(JSON.stringify({ success: true, transaction: r.transaction, network: r.network, payer: r.payer }));
}
