// The paid flow with fakes for the chain and for signature checks: no key and no signer exist in these tests.
// Real EIP-712 signatures (by anvil dev accounts) are exercised in test/anvil/paid.test.ts.
import { AdapterError, receiveAuthorizationTypedData } from '@riw/adapter-base';
import {
  DEFAULT_TERMS,
  type DepositAuth,
  type Hex,
  ONE_USDC,
  STOCK_SYMBOLS,
  type SignedQuote,
  type StockSymbol,
  deriveCallId,
  stockOfQuoteId,
  stockQuoteId,
} from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LIMITS,
  RefusedError,
  type SigningLimits,
  blocked,
  createSigningGuard,
  needsOk,
} from '../src/limits.ts';
import { type PaidAdapter, type PaidFlowDeps, createPaidFlow } from '../src/paid.ts';
import type { DecodedPayment } from '../src/payment.ts';
import { VIEWS } from './fixtures/views.ts';

const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const USDC: Hex = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const SIGNER: Hex = '0x00000000000000000000000000000000000000aa';
const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
/** A quote id tagged with the default stock, NVDAc (the stock picker, 12 Dec 2026), then 24 bytes of 0x11. */
const QUOTE_ID: Hex = stockQuoteId('NVDAc', new Uint8Array(24).fill(0x11));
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
    const { requirements, callId } = await flow.quote(BUYER, 'NVDAc');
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

  it('tags the quote id with the stock the buyer picked, and says so in the requirements', async () => {
    const newQuoteId = vi.fn((stock: StockSymbol) => stockQuoteId(stock, new Uint8Array(24).fill(0x11)));
    const flow = createPaidFlow(deps(fakeAdapter().adapter, { newQuoteId }));
    const { requirements } = await flow.quote(BUYER, 'AMZNc');
    expect(newQuoteId).toHaveBeenCalledWith('AMZNc');
    expect(stockOfQuoteId(requirements.extra.quote.quoteId)).toBe('AMZNc');
    expect(requirements.extra.stock).toBe('AMZNc');
    expect(requirements.description).toBe(
      'One sealed call tagged AMZNc, paid into the escrow in test USDC (testnet demo). It settles on the MOCK FEED. Refunded unless it hits.',
    );
  });

  it.each(STOCK_SYMBOLS.map((s) => [s]))('%s: the signed quote id carries the stock', async (stock) => {
    const sign = vi.fn(() => Promise.resolve(QUOTE_SIG));
    const newQuoteId = (picked: StockSymbol) => stockQuoteId(picked, new Uint8Array(24).fill(0x22));
    const flow = createPaidFlow(deps(fakeAdapter().adapter, { signer: { address: SIGNER, sign }, newQuoteId }));
    const { requirements } = await flow.quote(BUYER, stock);
    expect(requirements.extra.stock).toBe(stock);
    expect(stockOfQuoteId(requirements.extra.quote.quoteId)).toBe(stock);
    expect(sign).toHaveBeenCalledWith(expect.objectContaining({ quoteId: requirements.extra.quote.quoteId }));
  });

  it('signs nothing when the quote id does not carry the stock picked', async () => {
    const sign = vi.fn(() => Promise.resolve(QUOTE_SIG));
    const flow = createPaidFlow(deps(fakeAdapter().adapter, { signer: { address: SIGNER, sign } }));
    await expect(flow.quote(BUYER, 'METAc')).rejects.toThrow('the quote id does not carry the stock METAc');
    expect(sign).not.toHaveBeenCalled();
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
        stock: 'NVDAc',
        quoteId: QUOTE_ID,
      },
    });
  });

  it('tags the receipt with the stock of the quote id this server signed, not anything the buyer adds', async () => {
    const quoteId = stockQuoteId('MSTRc', new Uint8Array(24).fill(0x11));
    const callId = deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: BUYER, quoteId });
    const { adapter } = fakeAdapter({
      readDeposit: () => Promise.resolve({ callId, buyer: BUYER, quoteId, amount: DEFAULT_TERMS.amount }),
    });
    const result = await createPaidFlow(deps(adapter)).pay(
      payment({
        quote: { ...signedQuote, quoteId },
        authorization: { validAfter: 0n, validBefore: NOW + 301n, nonce: callId },
      }),
    );
    expect(result).toMatchObject({ kind: 'paid', receipt: { callId, stock: 'MSTRc', quoteId } });
  });

  it.each([
    ['an untagged quote id', `0x${'11'.repeat(32)}`],
    ['the tag of a stock left out (SPXCc)', `0x5350584363000000${'11'.repeat(24)}`],
  ])('relays nothing for %s, even one this server signed: unknown_stock', async (_name, quoteId) => {
    const callId = deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: BUYER, quoteId: quoteId as Hex });
    const { adapter, deposit } = fakeAdapter();
    const result = await createPaidFlow(deps(adapter)).pay(
      payment({
        quote: { ...signedQuote, quoteId: quoteId as Hex },
        authorization: { validAfter: 0n, validBefore: NOW + 301n, nonce: callId },
      }),
    );
    expect(result).toEqual({ kind: 'invalid', reason: 'unknown_stock' });
    expect(deposit).not.toHaveBeenCalled();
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

// The demo signing key's limits (decided 6 Dec 2026): the guard is asked right before a quote is signed and right
// before a deposit is relayed. Without a guard (every test above), nothing changes.
describe('with the signing guard', () => {
  const PAUSED = needsOk('the pause switch is on, so nothing is signed or relayed');

  function guarded(limits: SigningLimits = DEFAULT_LIMITS, isPaused: () => boolean = () => false) {
    const sign = vi.fn(() => Promise.resolve(QUOTE_SIG));
    const { adapter, deposit } = fakeAdapter();
    const guard = createSigningGuard({ limits, isPaused, clock: () => 0 });
    const flow = createPaidFlow(deps(adapter, { signer: { address: SIGNER, sign }, guard }));
    return { flow, sign, deposit, guard };
  }

  it('quote: asks the guard for the quoted amount, once, and then signs', async () => {
    const { flow, sign, guard } = guarded();
    const admitQuote = vi.spyOn(guard, 'admitQuote');
    await flow.quote(BUYER, 'NVDAc');
    expect(admitQuote).toHaveBeenCalledExactlyOnceWith(DEFAULT_TERMS.amount);
    expect(sign).toHaveBeenCalledOnce();
  });

  it('quote: signs nothing while the pause switch is on', async () => {
    const { flow, sign } = guarded(DEFAULT_LIMITS, () => true);
    const refused = flow.quote(BUYER, 'NVDAc');
    await expect(refused).rejects.toBeInstanceOf(RefusedError);
    await expect(refused).rejects.toThrow('Needs your OK: the pause switch is on, so nothing is signed or relayed');
    expect(sign).not.toHaveBeenCalled();
  });

  it('quote: signs nothing above the per-quote cap', async () => {
    const { flow, sign } = guarded({ perQuoteCap: ONE_USDC - 1n, dailyCap: 25n * ONE_USDC });
    await expect(flow.quote(BUYER, 'NVDAc')).rejects.toThrow(
      'Blocked by your rule: 1.00 test USDC is above the per-quote cap of 0.999999 test USDC',
    );
    expect(sign).not.toHaveBeenCalled();
  });

  it("quote: stops signing once the day's total is used up", async () => {
    const { flow, sign } = guarded({ perQuoteCap: ONE_USDC, dailyCap: 2n * ONE_USDC });
    await flow.quote(BUYER, 'NVDAc');
    await flow.quote(BUYER, 'NVDAc');
    const refused = flow.quote(BUYER, 'NVDAc');
    await expect(refused).rejects.toBeInstanceOf(RefusedError);
    await expect(refused).rejects.toThrow(/^Blocked by your rule: .*daily cap of 2\.00 test USDC/);
    expect(sign).toHaveBeenCalledTimes(2);
  });

  it("quote: one that fails before signing uses up none of the day's total", async () => {
    const now = vi.fn<() => Promise<bigint>>(() => Promise.resolve(NOW));
    now.mockRejectedValueOnce(new Error('rpc down'));
    const { adapter } = fakeAdapter();
    const guard = createSigningGuard({
      limits: { perQuoteCap: ONE_USDC, dailyCap: ONE_USDC },
      isPaused: () => false,
      clock: () => 0,
    });
    const flow = createPaidFlow(deps(adapter, { now, guard }));
    await expect(flow.quote(BUYER, 'NVDAc')).rejects.toThrow('rpc down');
    await expect(flow.quote(BUYER, 'NVDAc')).resolves.toMatchObject({ callId: CALL_ID });
    await expect(flow.quote(BUYER, 'NVDAc')).rejects.toBeInstanceOf(RefusedError);
  });

  it('pay: relays nothing while the pause switch is on, even a quote this server signed', async () => {
    const { flow, deposit } = guarded(DEFAULT_LIMITS, () => true);
    expect(await flow.pay(payment())).toEqual({ kind: 'refused', check: PAUSED });
    expect(deposit).not.toHaveBeenCalled();
  });

  it('pay: relays nothing above the per-quote cap', async () => {
    const { flow, deposit } = guarded({ perQuoteCap: ONE_USDC - 1n, dailyCap: 25n * ONE_USDC });
    expect(await flow.pay(payment())).toEqual({
      kind: 'refused',
      check: blocked('1.00 test USDC is above the per-quote cap of 0.999999 test USDC'),
    });
    expect(deposit).not.toHaveBeenCalled();
  });

  it("pay: relaying a quote uses up none of the day's total (the quote was counted when it was signed)", async () => {
    const { flow, deposit } = guarded({ perQuoteCap: ONE_USDC, dailyCap: ONE_USDC });
    await flow.quote(BUYER, 'NVDAc');
    await expect(flow.quote(BUYER, 'NVDAc')).rejects.toBeInstanceOf(RefusedError);
    expect(await flow.pay(payment())).toMatchObject({ kind: 'paid' });
    expect(await flow.pay(payment())).toMatchObject({ kind: 'paid' });
    expect(deposit).toHaveBeenCalledTimes(2);
  });

  it('pay: the guard is the last check: a payment that is not valid is refused for its own reason', async () => {
    const { adapter, deposit } = fakeAdapter();
    const guard = createSigningGuard({ limits: DEFAULT_LIMITS, isPaused: () => true, clock: () => 0 });
    const admitRelay = vi.spyOn(guard, 'admitRelay');
    const flow = createPaidFlow(deps(adapter, { guard, now: () => Promise.resolve(NOW + 301n) }));
    expect(await flow.pay(payment())).toEqual({ kind: 'invalid', reason: 'quote_expired' });
    expect(admitRelay).not.toHaveBeenCalled();
    expect(deposit).not.toHaveBeenCalled();
  });

  it('pay: a call that is already paid is reported as such, not as refused', async () => {
    const { adapter } = fakeAdapter({ getEscrow: () => Promise.resolve(VIEWS.paid) });
    const guard = createSigningGuard({ limits: DEFAULT_LIMITS, isPaused: () => true, clock: () => 0 });
    expect(await createPaidFlow(deps(adapter, { guard })).pay(payment())).toEqual({
      kind: 'already_paid',
      callId: CALL_ID,
    });
  });
});
