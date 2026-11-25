// The paid flow with fakes for the chain and for signature checks: no key and no signer exist in these tests.
// Real EIP-712 signatures (by anvil dev accounts) are exercised in test/anvil/paid.test.ts.
import { AdapterError, receiveAuthorizationTypedData } from '@riw/adapter-base';
import { DEFAULT_TERMS, type DepositAuth, type Hex, type SignedQuote, deriveCallId } from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import { type PaidAdapter, type PaidFlowDeps, createPaidFlow } from '../src/paid.ts';
import type { DecodedPayment } from '../src/payment.ts';
import { VIEWS } from './fixtures/views.ts';

const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const USDC: Hex = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const SIGNER: Hex = '0x00000000000000000000000000000000000000aa';
const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
const QUOTE_ID: Hex = `0x${'11'.repeat(32)}`;
const QUOTE_SIG: Hex = `0x${'22'.repeat(64)}1b`;
const BUYER_SIG: Hex = `0x${'33'.repeat(64)}1c`;
const TX: Hex = `0x${'44'.repeat(32)}`;
const NOW = 1_700_000_000n;
const CALL_ID = deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: BUYER, quoteId: QUOTE_ID });

function fakeAdapter(overrides: Partial<PaidAdapter> = {}) {
  const deposit = vi.fn<PaidAdapter['deposit']>(() => Promise.resolve({ chain: 'eip155:84532', hash: TX }));
  const adapter: PaidAdapter = {
    chainId: 'eip155:84532',
    chainIdNumber: 84532,
    escrow: ESCROW,
    callIdOf: (buyer, quoteId) => deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer, quoteId }),
    receiveAuthorization: (quote, validAfter, validBefore) =>
      Promise.resolve(
        receiveAuthorizationTypedData({
          tokenName: 'USDC',
          tokenVersion: '2',
          chainId: 84532,
          token: USDC,
          from: quote.buyer,
          to: ESCROW,
          value: quote.terms.amount,
          validAfter,
          validBefore,
          nonce: deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: quote.buyer, quoteId: quote.quoteId }),
        }),
      ),
    getEscrow: () => Promise.resolve(null),
    deposit,
    readDeposit: () =>
      Promise.resolve({ callId: CALL_ID, buyer: BUYER, quoteId: QUOTE_ID, amount: DEFAULT_TERMS.amount }),
    ...overrides,
  };
  return { adapter, deposit: (overrides.deposit as typeof deposit | undefined) ?? deposit };
}

function deps(adapter: PaidAdapter, extra: Partial<PaidFlowDeps> = {}): PaidFlowDeps {
  return {
    adapter,
    usdc: USDC,
    terms: DEFAULT_TERMS,
    quoteTtl: 300n,
    signer: { address: SIGNER, sign: () => Promise.resolve(QUOTE_SIG) },
    checks: { recoverQuoteSigner: () => Promise.resolve(SIGNER), verifyBuyer: () => Promise.resolve(true) },
    now: () => Promise.resolve(NOW),
    newQuoteId: () => QUOTE_ID,
    ...extra,
  };
}

const signedQuote: SignedQuote = {
  buyer: BUYER,
  quoteId: QUOTE_ID,
  expiry: NOW + 300n,
  terms: DEFAULT_TERMS,
  signature: QUOTE_SIG,
};

function payment(overrides: Partial<DecodedPayment> = {}): DecodedPayment {
  return {
    network: 'eip155:84532',
    quote: signedQuote,
    authorization: { validAfter: 0n, validBefore: NOW + 301n, nonce: CALL_ID },
    signature: BUYER_SIG,
    ...overrides,
  };
}

describe('quote', () => {
  it('signs a fresh quote and returns escrow-3009 payment requirements', async () => {
    const sign = vi.fn(() => Promise.resolve(QUOTE_SIG));
    const flow = createPaidFlow(deps(fakeAdapter().adapter, { signer: { address: SIGNER, sign } }));
    const { requirements, callId } = await flow.quote(BUYER);
    expect(sign).toHaveBeenCalledWith({ buyer: BUYER, quoteId: QUOTE_ID, expiry: NOW + 300n, terms: DEFAULT_TERMS });
    expect(callId).toBe(CALL_ID);
    expect(requirements).toMatchObject({
      scheme: 'escrow-3009',
      network: 'eip155:84532',
      maxAmountRequired: '1000000',
      resource: '/calls/quote',
      mimeType: 'application/json',
      payTo: ESCROW,
      maxTimeoutSeconds: 300,
      asset: USDC,
      extra: {
        callId: CALL_ID,
        quote: { buyer: BUYER, quoteId: QUOTE_ID, expiry: String(NOW + 300n), signature: QUOTE_SIG },
        authorization: {
          validAfter: '0',
          validBefore: String(NOW + 301n),
          typedData: {
            primaryType: 'ReceiveWithAuthorization',
            message: { from: BUYER, to: ESCROW, value: '1000000', nonce: CALL_ID },
          },
        },
      },
    });
    expect(requirements.description).toMatch(/test USDC/);
  });
});

describe('pay', () => {
  it('relays the deposit and returns a receipt only after reading Deposited on-chain', async () => {
    const { adapter, deposit } = fakeAdapter();
    const readDeposit = vi.spyOn(adapter, 'readDeposit');
    const result = await createPaidFlow(deps(adapter)).pay(payment());
    const auth: DepositAuth = {
      kind: 'eip3009',
      quote: signedQuote,
      validAfter: 0n,
      validBefore: NOW + 301n,
      nonce: CALL_ID,
      signature: BUYER_SIG,
    };
    expect(deposit).toHaveBeenCalledWith(CALL_ID, DEFAULT_TERMS.amount, auth);
    expect(readDeposit).toHaveBeenCalledWith(TX);
    expect(result).toEqual({
      kind: 'paid',
      receipt: {
        callId: CALL_ID,
        buyer: BUYER,
        chain: 'eip155:84532',
        txHash: TX,
        amount: '1000000',
        terms: {
          amount: '1000000',
          horizon: '1800',
          sealWindow: '600',
          maxGap: '3600',
          revealWindow: '3600',
          settleWindow: '86400',
          flatBandBps: '10',
        },
        status: 'Paid',
        statusUrl: `/calls/${CALL_ID}`,
      },
    });
  });

  it.each([
    ['another network', payment({ network: 'eip155:31337' }), {}, 'wrong_network'],
    ['an expired quote', payment(), { now: () => Promise.resolve(NOW + 301n) }, 'quote_expired'],
    [
      'a quote this server did not sign',
      payment(),
      { checks: { recoverQuoteSigner: () => Promise.resolve(BUYER), verifyBuyer: () => Promise.resolve(true) } },
      'quote_not_issued_here',
    ],
    [
      'a nonce that is not the call id',
      payment({ authorization: { validAfter: 0n, validBefore: NOW + 301n, nonce: QUOTE_ID } }),
      {},
      'nonce_not_call_id',
    ],
    [
      'an authorization that has expired',
      payment({ authorization: { validAfter: 0n, validBefore: NOW, nonce: CALL_ID } }),
      {},
      'authorization_window',
    ],
    [
      'an authorization not valid yet',
      payment({ authorization: { validAfter: NOW, validBefore: NOW + 301n, nonce: CALL_ID } }),
      {},
      'authorization_window',
    ],
    [
      'a buyer signature that does not verify',
      payment(),
      { checks: { recoverQuoteSigner: () => Promise.resolve(SIGNER), verifyBuyer: () => Promise.resolve(false) } },
      'bad_buyer_signature',
    ],
  ])('refuses %s, and sends nothing', async (_name, pay, extra, reason) => {
    const { adapter, deposit } = fakeAdapter();
    expect(await createPaidFlow(deps(adapter, extra as Partial<PaidFlowDeps>)).pay(pay)).toEqual({
      kind: 'invalid',
      reason,
    });
    expect(deposit).not.toHaveBeenCalled();
  });

  it('does not relay a call that is already paid', async () => {
    const { adapter, deposit } = fakeAdapter({ getEscrow: () => Promise.resolve(VIEWS.paid) });
    expect(await createPaidFlow(deps(adapter)).pay(payment())).toEqual({ kind: 'already_paid', callId: CALL_ID });
    expect(deposit).not.toHaveBeenCalled();
  });

  it.each([
    ['AlreadyExists', { kind: 'already_paid', callId: CALL_ID }],
    ['QuoteExpired', { kind: 'invalid', reason: 'QuoteExpired' }],
    ['0x12345678', { kind: 'invalid', reason: '0x12345678' }],
  ])('maps the escrow rejecting the deposit (%s)', async (name, expected) => {
    const deposit = vi.fn(() => Promise.reject(new AdapterError('revert', 'rejected', { name, args: [] })));
    const { adapter } = fakeAdapter({ deposit });
    expect(await createPaidFlow(deps(adapter)).pay(payment())).toEqual(expected);
  });

  it('reports the chain as unavailable when the relay or a read fails for another reason', async () => {
    const down = () => Promise.reject(new Error('connect ECONNREFUSED'));
    expect(await createPaidFlow(deps(fakeAdapter({ deposit: down }).adapter)).pay(payment())).toEqual({
      kind: 'chain_unavailable',
    });
    expect(await createPaidFlow(deps(fakeAdapter({ getEscrow: down }).adapter)).pay(payment())).toEqual({
      kind: 'chain_unavailable',
    });
    expect(await createPaidFlow(deps(fakeAdapter({ readDeposit: down }).adapter)).pay(payment())).toEqual({
      kind: 'chain_unavailable',
    });
  });

  it.each([
    ['no Deposited event', null],
    ['an event for another call', { callId: QUOTE_ID, buyer: BUYER, quoteId: QUOTE_ID, amount: DEFAULT_TERMS.amount }],
    ['an event for another buyer', { callId: CALL_ID, buyer: SIGNER, quoteId: QUOTE_ID, amount: DEFAULT_TERMS.amount }],
    ['an event with another amount', { callId: CALL_ID, buyer: BUYER, quoteId: QUOTE_ID, amount: 1n }],
  ])('issues no receipt when the chain shows %s', async (_name, event) => {
    const { adapter } = fakeAdapter({ readDeposit: () => Promise.resolve(event) });
    expect(await createPaidFlow(deps(adapter)).pay(payment())).toEqual({ kind: 'receipt_mismatch' });
  });
});
