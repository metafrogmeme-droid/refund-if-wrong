import type { Hex } from './bytes.ts';

/** CAIP-2 chain reference, e.g. "eip155:84532" for Base Sepolia. */
export type ChainRef = `${string}:${string}`;

export const UP = 1;
export const DOWN = 2;
/** Encoded exactly as in Proof of Call: UP = 1, DOWN = 2. */
export type Direction = typeof UP | typeof DOWN;

/** What a call says. Hidden behind the commitment until reveal. */
export interface CallPlaintext {
  /** The price feed (asset) the call is about: a 20-byte address or a 32-byte id. */
  feed: Hex;
  direction: Direction;
}

/** Everything needed to recompute and open a seal. Only `salt` is secret, and only until reveal. */
export interface Opening extends CallPlaintext {
  /** The numeric chain id written into the commitment (on EVM chains: `block.chainid`). */
  chainId: bigint;
  /** The escrow contract (or program/account) the call was sealed in. */
  contract: Hex;
  /** The seller who sealed the call. */
  publisher: Hex;
  callId: Hex;
  salt: Hex;
}

/** Per-call terms, snapshotted at deposit. Times are seconds, amounts are 6-decimal test USDC base units. */
export interface CallTerms {
  amount: bigint;
  /** From seal to target (the exit reference time). */
  horizon: bigint;
  /** How long after payment the seller may seal. */
  sealWindow: bigint;
  /** Longest accepted gap between a reference time and the price round that proves it. */
  maxGap: bigint;
  /** Extra time after `target + maxGap` in which the call may be revealed. */
  revealWindow: bigint;
  /** Extra time after `revealBy` in which a revealed call may be settled. */
  settleWindow: bigint;
  /** A move of at most this many basis points counts as FLAT. */
  flatBandBps: bigint;
}

export type Outcome = 'HIT' | 'MISS' | 'FLAT' | 'VOID';
export type Settlement = 'PaidToSeller' | 'Refunded';
/** Why a call reached its terminal state. */
export type SettleReason = 'Hit' | 'Miss' | 'Flat' | 'Void' | 'NotSealed' | 'NotRevealed' | 'NotSettled';
export type EscrowStatus = 'Paid' | 'Sealed' | 'Revealed' | 'Settled';

interface EscrowBase {
  callId: Hex;
  chainId: bigint;
  contract: Hex;
  buyer: Hex;
  seller: Hex;
  terms: CallTerms;
  paidAt: bigint;
}

export interface SealInfo {
  commitment: Hex;
  sealedAt: bigint;
}

export interface RevealInfo {
  plaintext: CallPlaintext;
  revealedAt: bigint;
}

export type PaidRecord = EscrowBase & { status: 'Paid' };
export type SealedRecord = EscrowBase & SealInfo & { status: 'Sealed' };
export type RevealedRecord = EscrowBase & SealInfo & RevealInfo & { status: 'Revealed' };
export type SettledRecord = EscrowBase & {
  status: 'Settled';
  settlement: Settlement;
  reason: SettleReason;
  settledAt: bigint;
  seal?: SealInfo;
  reveal?: RevealInfo;
  outcome?: Outcome;
};

/** One escrowed call. Exactly one terminal state: `Settled` with `PaidToSeller` or `Refunded`. */
export type EscrowRecord = PaidRecord | SealedRecord | RevealedRecord | SettledRecord;

/** What an adapter reads back from the chain. Same shape as the core record. */
export type EscrowView = EscrowRecord;

export interface TxRef {
  chain: ChainRef;
  hash: string;
}
