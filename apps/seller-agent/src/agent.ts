import type { BaseAdapter, SettlementPreview } from '@riw/adapter-base';
import {
  type EscrowView,
  type Hex,
  type Opening,
  type Outcome,
  type Payee,
  type StockSymbol,
  type TxRef,
  UP,
  computeCommitment,
  encodeSealEnvelope,
  randomSalt,
  revealBy,
  requireBytes32,
  sealDeadline,
  stockOfCall,
  stockOfQuoteId,
  targetTime,
  verifyOpening,
} from '@riw/core';
import type { OpeningStore } from './store.ts';
import type { Strategy } from './strategy.ts';

/** Chain reads the agent needs (the Base adapter; read-only in a dry run). */
export type SellerReads = Pick<BaseAdapter, 'chainId' | 'chainIdNumber' | 'escrow' | 'getEscrow' | 'previewSettlement'>;
/** Chain writes, only in live mode (the Base adapter with the seller's wallet). */
export type SellerWrites = Pick<BaseAdapter, 'seal' | 'reveal' | 'settle'>;

export interface AgentDeps {
  chain: SellerReads;
  /** Present only in live mode. Absent: a dry run, and nothing is sent. */
  writes?: SellerWrites;
  store: OpeningStore;
  /** The allowlisted feeds calls may use (from the deployment file). */
  feeds: readonly Hex[];
  /** The chain's time (latest block): the escrow's deadlines use block.timestamp. */
  now: () => Promise<bigint>;
}

export interface Skipped {
  kind: 'skipped';
  reason: string;
  /** For `too_early`: the first second the step is allowed. */
  notBefore?: string;
}

export type SealResult =
  | Skipped
  | {
      kind: 'sealed';
      dryRun: boolean;
      callId: Hex;
      /** The stock the call is tagged with (from its quote id). Reference data only: it settles on the MOCK FEED. */
      stock: StockSymbol;
      commitment: Hex;
      /** The public seal (seal format v1 envelope): safe to publish and to hand to the buyer. */
      envelope: string;
      /** True when an opening stored by an earlier run was used again (one salt per call). */
      reusedOpening: boolean;
      tx: TxRef | null;
    };

export type RevealResult =
  | Skipped
  | {
      kind: 'revealed';
      dryRun: boolean;
      callId: Hex;
      stock: StockSymbol;
      plaintext: { feed: Hex; direction: 'UP' | 'DOWN' };
      tx: TxRef | null;
    };

export type SettleResult =
  | Skipped
  | { kind: 'waiting'; callId: Hex; stock: StockSymbol; preview: Record<string, string> }
  | {
      kind: 'settled';
      dryRun: boolean;
      callId: Hex;
      stock: StockSymbol;
      outcome: Outcome;
      payee: Payee;
      tx: TxRef | null;
    };

const skipped = (reason: string): Skipped => ({ kind: 'skipped', reason });
const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

/**
 * The stock a call is tagged with (the stock picker, 12 Dec 2026), from the quote id on its receipt: only when the call
 * id was made from that quote id and the call's buyer, and the quote id carries a stock on the list.
 */
function stockOf(deps: AgentDeps, callId: Hex, view: EscrowView, quoteIdInput: Hex): StockSymbol | Skipped {
  const quoteId = requireBytes32(quoteIdInput, 'quoteId');
  const stock = stockOfCall({
    chainId: BigInt(deps.chain.chainIdNumber),
    escrow: deps.chain.escrow,
    buyer: view.buyer,
    quoteId,
    callId,
  });
  if (stock !== null) return stock;
  return skipped(stockOfQuoteId(quoteId) === null ? 'unknown_stock' : 'quote_id_not_for_call');
}

/**
 * Seals a paid call. The opening is written to the store before the seal is sent, so a crash can never leave a
 * commitment on-chain without its salt. An opening already stored for the call is used again, never replaced.
 */
export async function sealCall(
  deps: AgentDeps,
  callIdInput: Hex,
  strategy: Strategy,
  quoteId: Hex,
): Promise<SealResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
  const stock = stockOf(deps, callId, view, quoteId);
  if (typeof stock !== 'string') return stock;
  if (view.status !== 'Paid') return skipped('not_paid');
  if ((await deps.now()) > sealDeadline(view.paidAt, view.terms)) return skipped('seal_window_closed');

  let opening: Opening;
  let reusedOpening = false;
  const stored = await deps.store.load(callId);
  if (stored !== null) {
    const o = stored.opening;
    const ours =
      o.chainId === BigInt(deps.chain.chainIdNumber) &&
      same(o.contract, deps.chain.escrow) &&
      same(o.publisher, view.seller);
    if (!ours) return skipped('opening_mismatch');
    opening = o;
    reusedOpening = true;
  } else {
    const call = strategy({ callId, feeds: deps.feeds });
    if (!deps.feeds.some((f) => same(f, call.feed))) return skipped('feed_not_allowed');
    opening = {
      chainId: BigInt(deps.chain.chainIdNumber),
      contract: deps.chain.escrow,
      publisher: view.seller,
      callId,
      feed: call.feed,
      direction: call.direction,
      salt: randomSalt(),
    };
    await deps.store.save(deps.chain.chainId, opening);
  }

  const commitment = computeCommitment(opening);
  const tx = deps.writes === undefined ? null : await deps.writes.seal(callId, commitment);
  return {
    kind: 'sealed',
    dryRun: deps.writes === undefined,
    callId,
    stock,
    commitment,
    envelope: encodeSealEnvelope({
      chain: deps.chain.chainId,
      chainId: opening.chainId,
      contract: opening.contract,
      publisher: opening.publisher,
      callId,
      commitment,
    }),
    reusedOpening,
    tx,
  };
}

/** Reveals a sealed call from its stored opening, between the target time and revealBy. Never returns the salt. */
export async function revealCall(deps: AgentDeps, callIdInput: Hex, quoteId: Hex): Promise<RevealResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
  const stock = stockOf(deps, callId, view, quoteId);
  if (typeof stock !== 'string') return stock;
  if (view.status !== 'Sealed') return skipped('not_sealed');
  const stored = await deps.store.load(callId);
  if (stored === null) return skipped('no_opening');
  if (!verifyOpening(view.commitment, stored.opening)) return skipped('opening_mismatch');

  const now = await deps.now();
  const target = targetTime(view.sealedAt, view.terms);
  if (now < target) return { kind: 'skipped', reason: 'too_early', notBefore: target.toString() };
  if (now > revealBy(view.sealedAt, view.terms)) return skipped('reveal_window_closed');

  const { feed, direction, salt } = stored.opening;
  const tx = deps.writes === undefined ? null : await deps.writes.reveal(callId, { feed, direction }, salt);
  return {
    kind: 'revealed',
    dryRun: deps.writes === undefined,
    callId,
    stock,
    plaintext: { feed, direction: direction === UP ? 'UP' : 'DOWN' },
    tx,
  };
}

function previewJson(preview: Exclude<SettlementPreview, { status: 'ready' }>): Record<string, string> {
  return preview.status === 'wait'
    ? { status: preview.status, side: preview.side, stallProofFrom: preview.stallProofFrom.toString() }
    : { status: preview.status, side: preview.side, reason: preview.reason };
}

/** Settles a revealed call with the round proofs the adapter finds (anyone may settle; the seller usually does). */
export async function settleCall(deps: AgentDeps, callIdInput: Hex, quoteId: Hex): Promise<SettleResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
  const stock = stockOf(deps, callId, view, quoteId);
  if (typeof stock !== 'string') return stock;
  if (view.status !== 'Revealed') return skipped('not_revealed');
  const preview = await deps.chain.previewSettlement(callId);
  if (preview.status !== 'ready') return { kind: 'waiting', callId, stock, preview: previewJson(preview) };
  const tx = deps.writes === undefined ? null : await deps.writes.settle(callId, preview.oracleRef);
  return {
    kind: 'settled',
    dryRun: deps.writes === undefined,
    callId,
    stock,
    outcome: preview.outcome,
    payee: preview.payee,
    tx,
  };
}
