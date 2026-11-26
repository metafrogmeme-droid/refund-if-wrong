import type { BaseAdapter, SettlementPreview } from '@riw/adapter-base';
import {
  type Hex,
  type Opening,
  type Outcome,
  type Payee,
  type TxRef,
  UP,
  computeCommitment,
  encodeSealEnvelope,
  randomSalt,
  revealBy,
  requireBytes32,
  sealDeadline,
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
      plaintext: { feed: Hex; direction: 'UP' | 'DOWN' };
      tx: TxRef | null;
    };

export type SettleResult =
  | Skipped
  | { kind: 'waiting'; callId: Hex; preview: Record<string, string> }
  | { kind: 'settled'; dryRun: boolean; callId: Hex; outcome: Outcome; payee: Payee; tx: TxRef | null };

const skipped = (reason: string): Skipped => ({ kind: 'skipped', reason });
const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

/**
 * Seals a paid call. The opening is written to the store before the seal is sent, so a crash can never leave a
 * commitment on-chain without its salt. An opening already stored for the call is used again, never replaced.
 */
export async function sealCall(deps: AgentDeps, callIdInput: Hex, strategy: Strategy): Promise<SealResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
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
export async function revealCall(deps: AgentDeps, callIdInput: Hex): Promise<RevealResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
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
export async function settleCall(deps: AgentDeps, callIdInput: Hex): Promise<SettleResult> {
  const callId = requireBytes32(callIdInput, 'callId');
  const view = await deps.chain.getEscrow(callId);
  if (view === null) return skipped('not_found');
  if (view.status !== 'Revealed') return skipped('not_revealed');
  const preview = await deps.chain.previewSettlement(callId);
  if (preview.status !== 'ready') return { kind: 'waiting', callId, preview: previewJson(preview) };
  const tx = deps.writes === undefined ? null : await deps.writes.settle(callId, preview.oracleRef);
  return {
    kind: 'settled',
    dryRun: deps.writes === undefined,
    callId,
    outcome: preview.outcome,
    payee: preview.payee,
    tx,
  };
}
