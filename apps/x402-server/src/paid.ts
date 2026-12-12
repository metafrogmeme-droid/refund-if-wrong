import { AdapterError, type BaseAdapter, type QuoteMessage, quoteTypedData } from '@riw/adapter-base';
import {
  type CallTerms,
  type ChainRef,
  type Hex,
  type SignedQuote,
  type StockSymbol,
  requireStock,
  stockOfQuoteId,
} from '@riw/core';
import { recoverTypedDataAddress, verifyTypedData } from 'viem';
import { type Check, RefusedError, type SigningGuard } from './limits.ts';
import {
  type DecodedPayment,
  type PaymentRequirements,
  SCHEME,
  type TermsJson,
  quoteToJson,
  termsToJson,
  typedDataToJson,
} from './payment.ts';

/**
 * Signs quotes as the escrow's QUOTE_SIGNER. Injected: the paid flow never loads a key itself. The entry point wires
 * it to the demo signing key (demoKey.ts, Base Sepolia only, behind the guard below); tests use anvil's dev accounts.
 */
export interface QuoteSigner {
  readonly address: Hex;
  sign(quote: QuoteMessage): Promise<Hex>;
}

export type AuthorizationTypedData = Awaited<ReturnType<BaseAdapter['receiveAuthorization']>>;

/** Off-chain signature checks, injectable so unit tests need no key. */
export interface SignatureChecks {
  recoverQuoteSigner(chainId: number, escrow: Hex, quote: SignedQuote): Promise<Hex>;
  verifyBuyer(typedData: AuthorizationTypedData, signature: Hex, buyer: Hex): Promise<boolean>;
}

/** The real checks (viem): EIP-712 recovery for the quote, EOA signature verification for the buyer. */
export const viemSignatureChecks: SignatureChecks = {
  recoverQuoteSigner: (chainId, escrow, quote) =>
    recoverTypedDataAddress({ ...quoteTypedData(chainId, escrow, quote), signature: quote.signature }),
  verifyBuyer: (typedData, signature, buyer) => verifyTypedData({ ...typedData, signature, address: buyer }),
};

/** What the paid flow needs from the Base adapter (with the relayer's wallet). */
export type PaidAdapter = Pick<
  BaseAdapter,
  'chainId' | 'chainIdNumber' | 'escrow' | 'callIdOf' | 'receiveAuthorization' | 'getEscrow' | 'deposit' | 'readDeposit'
>;

export interface PaidFlowDeps {
  adapter: PaidAdapter;
  usdc: Hex;
  terms: CallTerms;
  /** How long a quote (and the buyer's authorization) stays valid, in seconds. */
  quoteTtl: bigint;
  signer: QuoteSigner;
  checks?: SignatureChecks;
  /** The chain's time (latest block): the escrow and the token both check block.timestamp. */
  now: () => Promise<bigint>;
  /** A fresh quote id tagged with the stock (core newStockQuoteId): the tag is signed with the quote, and on-chain. */
  newQuoteId: (stock: StockSymbol) => Hex;
  /**
   * The limits on the key that signs and relays (limits.ts): asked right before a quote is signed and right before a
   * deposit is relayed. Absent: this flow adds no limits of its own.
   */
  guard?: SigningGuard;
}

export interface Receipt {
  callId: Hex;
  buyer: Hex;
  chain: ChainRef;
  txHash: Hex;
  amount: string;
  terms: TermsJson;
  status: 'Paid';
  statusUrl: string;
  /** The stock the call is tagged with, read from the quote id this server signed. Reference data only. */
  stock: StockSymbol;
  /** The quote id: with the buyer it gives the call id, so anyone can check the stock (the seller agent's --quote-id). */
  quoteId: Hex;
}

export type PayResult =
  | { kind: 'paid'; receipt: Receipt }
  | { kind: 'invalid'; reason: string }
  | { kind: 'already_paid'; callId: Hex }
  | { kind: 'chain_unavailable' }
  | { kind: 'receipt_mismatch' }
  /** The guard did not allow the relay (the pause switch, or a cap). Nothing was sent to the chain. */
  | { kind: 'refused'; check: Check };

export interface PaidFlow {
  /**
   * A quote for one call tagged with the stock. Rejects with a RefusedError when the guard does not allow the quote;
   * nothing is signed then.
   */
  quote(buyer: Hex, stock: StockSymbol): Promise<{ requirements: PaymentRequirements; callId: Hex }>;
  pay(payment: DecodedPayment): Promise<PayResult>;
}

const invalid = (reason: string): PayResult => ({ kind: 'invalid', reason });
const unavailable: PayResult = { kind: 'chain_unavailable' };

/**
 * The paid part of the x402 flow (docs/PLAN.md section 7), stateless: the server recognises its own quotes by their
 * signature. A payment is relayed only after every off-chain check passes, and a receipt is issued only after the
 * Deposited event is read back from the chain.
 */
export function createPaidFlow(deps: PaidFlowDeps): PaidFlow {
  const { adapter } = deps;
  const checks = deps.checks ?? viemSignatureChecks;

  return {
    async quote(buyer, stockInput) {
      const stock = requireStock(stockInput);
      const quoteId = deps.newQuoteId(stock);
      if (stockOfQuoteId(quoteId) !== stock) throw new Error(`the quote id does not carry the stock ${stock}`);
      const expiry = (await deps.now()) + deps.quoteTtl;
      const message: QuoteMessage = { buyer, quoteId, expiry, terms: deps.terms };
      // The guard is asked last, right before the key signs: a quote that failed earlier uses none of the day's total.
      const admitted = deps.guard?.admitQuote(deps.terms.amount);
      if (admitted !== undefined && admitted.verdict !== 'allowed') throw new RefusedError(admitted);
      const signed: SignedQuote = { ...message, signature: await deps.signer.sign(message) };
      const callId = adapter.callIdOf(buyer, quoteId);
      // EIP-3009 needs block.timestamp < validBefore; the escrow needs block.timestamp <= expiry. Same last second.
      const validBefore = expiry + 1n;
      const typedData = await adapter.receiveAuthorization(signed, 0n, validBefore);
      return {
        callId,
        requirements: {
          scheme: SCHEME,
          network: adapter.chainId,
          maxAmountRequired: deps.terms.amount.toString(),
          resource: '/calls/quote',
          description: `One sealed call tagged ${stock}, paid into the escrow in test USDC (testnet demo). It settles on the MOCK FEED. Refunded unless it hits.`,
          mimeType: 'application/json',
          payTo: adapter.escrow,
          maxTimeoutSeconds: Number(deps.quoteTtl),
          asset: deps.usdc,
          extra: {
            callId,
            stock,
            quote: quoteToJson(signed),
            authorization: {
              validAfter: '0',
              validBefore: validBefore.toString(),
              typedData: typedDataToJson(typedData),
            },
          },
        },
      };
    },

    async pay(payment) {
      if (payment.network !== adapter.chainId) return invalid('wrong_network');
      const { quote, authorization, signature } = payment;
      let now: bigint;
      try {
        now = await deps.now();
      } catch {
        return unavailable;
      }
      if (now > quote.expiry) return invalid('quote_expired');

      let signer: Hex;
      try {
        signer = await checks.recoverQuoteSigner(adapter.chainIdNumber, adapter.escrow, quote);
      } catch {
        return invalid('quote_not_issued_here');
      }
      if (signer.toLowerCase() !== deps.signer.address.toLowerCase()) return invalid('quote_not_issued_here');
      // The stock comes from the quote id this server signed; a quote id without a stock on the list is not relayed.
      const stock = stockOfQuoteId(quote.quoteId);
      if (stock === null) return invalid('unknown_stock');

      const callId = adapter.callIdOf(quote.buyer, quote.quoteId);
      if (authorization.nonce !== callId) return invalid('nonce_not_call_id');
      if (!(authorization.validAfter < now && now < authorization.validBefore)) return invalid('authorization_window');

      let typedData: AuthorizationTypedData;
      try {
        typedData = await adapter.receiveAuthorization(quote, authorization.validAfter, authorization.validBefore);
      } catch {
        return unavailable;
      }
      let buyerSigned: boolean;
      try {
        buyerSigned = await checks.verifyBuyer(typedData, signature, quote.buyer);
      } catch {
        buyerSigned = false;
      }
      if (!buyerSigned) return invalid('bad_buyer_signature');

      try {
        if ((await adapter.getEscrow(callId)) !== null) return { kind: 'already_paid', callId };
      } catch {
        return unavailable;
      }

      // Every check passed. The guard is the last word before the relayer's key sends anything.
      const admitted = deps.guard?.admitRelay(quote.terms.amount);
      if (admitted !== undefined && admitted.verdict !== 'allowed') return { kind: 'refused', check: admitted };

      let txHash: Hex;
      try {
        const tx = await adapter.deposit(callId, quote.terms.amount, {
          kind: 'eip3009',
          quote,
          ...authorization,
          signature,
        });
        txHash = tx.hash as Hex;
      } catch (error) {
        if (error instanceof AdapterError && error.kind === 'revert') {
          const name = error.contractError?.name ?? 'rejected';
          return name === 'AlreadyExists' ? { kind: 'already_paid', callId } : invalid(name);
        }
        return unavailable;
      }

      let event: Awaited<ReturnType<PaidAdapter['readDeposit']>>;
      try {
        event = await adapter.readDeposit(txHash);
      } catch {
        return unavailable;
      }
      if (
        event?.callId !== callId ||
        event.buyer.toLowerCase() !== quote.buyer.toLowerCase() ||
        event.amount !== quote.terms.amount
      ) {
        return { kind: 'receipt_mismatch' };
      }
      return {
        kind: 'paid',
        receipt: {
          callId,
          buyer: quote.buyer,
          chain: adapter.chainId,
          txHash,
          amount: quote.terms.amount.toString(),
          terms: termsToJson(quote.terms),
          status: 'Paid',
          statusUrl: `/calls/${callId}`,
          stock,
          quoteId: quote.quoteId,
        },
      };
    },
  };
}
