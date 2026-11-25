import { DEFAULT_TERMS, type Hex, type SignedQuote } from '@riw/core';
import { describe, expect, it } from 'vitest';
import {
  type PaymentPayload,
  PaymentFormatError,
  authorizationTypedDataFromJson,
  decodePayment,
  encodePayment,
  encodePaymentResponse,
  quoteFromJson,
  quoteToJson,
  typedDataToJson,
} from '../src/payment.ts';

const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
const QUOTE_ID: Hex = `0x${'11'.repeat(32)}`;
const SIG: Hex = `0x${'22'.repeat(64)}1b`;
const quote: SignedQuote = {
  buyer: BUYER,
  quoteId: QUOTE_ID,
  expiry: 1_700_000_300n,
  terms: DEFAULT_TERMS,
  signature: SIG,
};

const payload: PaymentPayload = {
  x402Version: 1,
  scheme: 'escrow-3009',
  network: 'eip155:84532',
  payload: {
    quote: quoteToJson(quote),
    authorization: { validAfter: '0', validBefore: '1700000301', nonce: `0x${'33'.repeat(32)}` },
    signature: SIG,
  },
};

const b64 = (value: unknown) => btoa(JSON.stringify(value));

describe('quote JSON', () => {
  it('round-trips, with every number as a decimal string', () => {
    const json = quoteToJson(quote);
    expect(json).toEqual({
      buyer: BUYER,
      quoteId: QUOTE_ID,
      expiry: '1700000300',
      terms: {
        amount: '1000000',
        horizon: '1800',
        sealWindow: '600',
        maxGap: '3600',
        revealWindow: '3600',
        settleWindow: '86400',
        flatBandBps: '10',
      },
      signature: SIG,
    });
    expect(quoteFromJson(json)).toEqual(quote);
  });

  it.each([
    ['an unknown field', { ...quoteToJson(quote), extra: 1 }],
    ['a missing term', { ...quoteToJson(quote), terms: { amount: '1' } }],
    ['a numeric expiry', { ...quoteToJson(quote), expiry: 1 }],
    ['a negative amount', { ...quoteToJson(quote), terms: { ...quoteToJson(quote).terms, amount: '-1' } }],
    ['a short signature', { ...quoteToJson(quote), signature: '0x1234' }],
    ['a bad buyer', { ...quoteToJson(quote), buyer: '0xabc' }],
  ])('refuses %s', (_name, json) => {
    expect(() => quoteFromJson(json)).toThrow(PaymentFormatError);
  });
});

describe('X-PAYMENT header (base64 JSON, scheme escrow-3009)', () => {
  it('round-trips', () => {
    const decoded = decodePayment(encodePayment(payload));
    expect(decoded).toEqual({
      network: 'eip155:84532',
      quote,
      authorization: { validAfter: 0n, validBefore: 1_700_000_301n, nonce: `0x${'33'.repeat(32)}` },
      signature: SIG,
    });
  });

  it.each([
    ['not base64', '%%%'],
    ['not JSON', btoa('{nope')],
    ['an array', b64([])],
    ['another scheme', b64({ ...payload, scheme: 'exact' })],
    ['another version', b64({ ...payload, x402Version: 2 })],
    ['a bad network', b64({ ...payload, network: 'base-sepolia' })],
    ['an unknown top-level field', b64({ ...payload, more: true })],
    ['an unknown payload field', b64({ ...payload, payload: { ...payload.payload, x: 1 } })],
    [
      'a bad nonce',
      b64({
        ...payload,
        payload: { ...payload.payload, authorization: { ...payload.payload.authorization, nonce: '0x1' } },
      }),
    ],
    ['a bad buyer signature', b64({ ...payload, payload: { ...payload.payload, signature: '0x00' } })],
    ['an oversized header', 'A'.repeat(9000)],
  ])('refuses %s', (_name, header) => {
    expect(() => decodePayment(header)).toThrow(PaymentFormatError);
  });
});

describe('typed data JSON for the buyer', () => {
  it('turns bigints into strings and back, so any wallet can sign it', () => {
    const typed = {
      domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: BUYER },
      types: { ReceiveWithAuthorization: [{ name: 'value', type: 'uint256' }] },
      primaryType: 'ReceiveWithAuthorization',
      message: { from: BUYER, to: BUYER, value: 5n, validAfter: 0n, validBefore: 9n, nonce: QUOTE_ID },
    } as const;
    const json = typedDataToJson(typed);
    expect(json.message).toEqual({
      from: BUYER,
      to: BUYER,
      value: '5',
      validAfter: '0',
      validBefore: '9',
      nonce: QUOTE_ID,
    });
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
    expect(authorizationTypedDataFromJson(json).message).toEqual(typed.message);
  });
});

describe('X-PAYMENT-RESPONSE header', () => {
  it('is base64 JSON naming the transaction', () => {
    const header = encodePaymentResponse({
      transaction: `0x${'44'.repeat(32)}`,
      network: 'eip155:84532',
      payer: BUYER,
    });
    expect(JSON.parse(atob(header))).toEqual({
      success: true,
      transaction: `0x${'44'.repeat(32)}`,
      network: 'eip155:84532',
      payer: BUYER,
    });
  });
});
