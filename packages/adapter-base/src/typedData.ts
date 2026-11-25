import { type CallTerms, type Hex, assertValidTerms, requireAddress, requireBytes32 } from '@riw/core';
import { type TypedDataDomain, hashTypedData, parseSignature } from 'viem';
import { toContractTerms } from './convert.ts';

/** EIP-712 types of the escrow's quote. Must match QUOTE_TYPEHASH and TERMS_TYPEHASH in RefundIfWrongEscrow.sol. */
export const QUOTE_TYPES = {
  Quote: [
    { name: 'buyer', type: 'address' },
    { name: 'quoteId', type: 'bytes32' },
    { name: 'expiry', type: 'uint64' },
    { name: 'terms', type: 'Terms' },
  ],
  Terms: [
    { name: 'amount', type: 'uint128' },
    { name: 'horizon', type: 'uint32' },
    { name: 'sealWindow', type: 'uint32' },
    { name: 'maxGap', type: 'uint32' },
    { name: 'revealWindow', type: 'uint32' },
    { name: 'settleWindow', type: 'uint32' },
    { name: 'flatBandBps', type: 'uint16' },
  ],
} as const;

/** EIP-3009 `ReceiveWithAuthorization`, as FiatToken v2 (Circle's USDC) defines it. */
export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

/** What the quote signer signs: who may pay, which quote, until when, and the call's terms. */
export interface QuoteMessage {
  buyer: Hex;
  quoteId: Hex;
  expiry: bigint;
  terms: CallTerms;
}

export function quoteDomain(chainId: number, escrow: Hex) {
  return {
    name: 'RefundIfWrongEscrow',
    version: '1',
    chainId,
    verifyingContract: requireAddress(escrow, 'escrow'),
  } as const;
}

/** The full EIP-712 payload for a quote. Checks the terms against the core's bounds first. */
export function quoteTypedData(chainId: number, escrow: Hex, quote: QuoteMessage) {
  assertValidTerms(quote.terms);
  if (quote.expiry < 0n || quote.expiry > 0xffff_ffff_ffff_ffffn) throw new RangeError('expiry does not fit uint64');
  return {
    domain: quoteDomain(chainId, escrow),
    types: QUOTE_TYPES,
    primaryType: 'Quote',
    message: {
      buyer: requireAddress(quote.buyer, 'buyer'),
      quoteId: requireBytes32(quote.quoteId, 'quoteId'),
      expiry: quote.expiry,
      terms: toContractTerms(quote.terms),
    },
  } as const;
}

/** The digest the escrow's `quoteDigest` returns for the same quote. */
export function quoteDigest(chainId: number, escrow: Hex, quote: QuoteMessage): Hex {
  return hashTypedData(quoteTypedData(chainId, escrow, quote));
}

export interface ReceiveAuthorizationMessage {
  /** The token's EIP-712 domain name and version (Base Sepolia USDC: "USDC" / "2"). */
  tokenName: string;
  tokenVersion: string;
  chainId: number;
  token: Hex;
  from: Hex;
  /** The escrow: `receiveWithAuthorization` only lets the payee execute it. */
  to: Hex;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  /** Must be the call id, which binds the payment to exactly one call. */
  nonce: Hex;
}

/** The EIP-712 payload a buyer signs so the escrow can pull the quoted amount (EIP-3009). */
export function receiveAuthorizationTypedData(m: ReceiveAuthorizationMessage) {
  const domain: TypedDataDomain = {
    name: m.tokenName,
    version: m.tokenVersion,
    chainId: m.chainId,
    verifyingContract: requireAddress(m.token, 'token'),
  };
  return {
    domain,
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: 'ReceiveWithAuthorization',
    message: {
      from: requireAddress(m.from, 'from'),
      to: requireAddress(m.to, 'to'),
      value: m.value,
      validAfter: m.validAfter,
      validBefore: m.validBefore,
      nonce: requireBytes32(m.nonce, 'nonce'),
    },
  } as const;
}

/** A 65-byte signature as the escrow's `Authorization` struct wants it. */
export function splitSignature(signature: Hex): { v: number; r: Hex; s: Hex } {
  const { r, s, v, yParity } = parseSignature(signature);
  return { v: v === undefined ? yParity + 27 : Number(v), r, s };
}
