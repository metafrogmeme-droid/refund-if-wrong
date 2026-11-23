import type { Hex } from './bytes.ts';
import type { CallPlaintext, CallTerms, ChainRef, EscrowView, TxRef } from './types.ts';

/** How a price proof reaches the chain. Each adapter brings its own kind; the core only needs the checked prices. */
export type OracleRef =
  | {
      /** Chainlink-style AggregatorV3 round proofs (Proof of Call design). */
      kind: 'aggregatorV3';
      entry: RoundProof;
      exit: RoundProof;
    }
  | {
      /** Anything else (e.g. signed update data on another chain), passed through to the adapter. */
      kind: 'opaque';
      scheme: string;
      data: Hex;
    };

export interface RoundProof {
  roundId: bigint;
  /** `firstAfter`: the first round at or after the reference time. `stall`: the latest round, older than it. */
  type: 'firstAfter' | 'stall';
}

/** A quote signed by the seller's quote key. The escrow only accepts deposits that carry one. */
export interface SignedQuote {
  quoteId: Hex;
  buyer: Hex;
  terms: CallTerms;
  expiry: bigint;
  signature: Hex;
}

/** How the buyer's payment reaches the escrow. */
export type DepositAuth =
  | { kind: 'approve'; quote: SignedQuote }
  | {
      /** EIP-3009 `receiveWithAuthorization`, with `nonce == callId`. */
      kind: 'eip3009';
      quote: SignedQuote;
      validAfter: bigint;
      validBefore: bigint;
      nonce: Hex;
      signature: Hex;
    };

export type Account = Hex;

/**
 * The one interface every chain implements. The core decides; adapters and contracts enforce.
 * Method list from CLAUDE_BRIEF.md section 5, plus `withdraw` for the pull-payment pattern.
 */
export interface ChainAdapter {
  readonly chainId: ChainRef;
  deposit(callId: Hex, amount: bigint, auth?: DepositAuth): Promise<TxRef>;
  seal(callId: Hex, commit: Hex): Promise<TxRef>;
  reveal(callId: Hex, call: CallPlaintext, salt: Hex): Promise<TxRef>;
  settle(callId: Hex, oracleRef: OracleRef): Promise<TxRef>;
  refund(callId: Hex): Promise<TxRef>;
  getEscrow(callId: Hex): Promise<EscrowView | null>;
  withdraw(account: Account): Promise<TxRef>;
}
