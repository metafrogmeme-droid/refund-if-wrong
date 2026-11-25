import {
  type CallTerms,
  type ChainRef,
  type EscrowView,
  type Hex,
  type RevealInfo,
  type SealInfo,
  UP,
  revealBy,
  sealDeadline,
  settleBy,
  targetTime,
} from '@riw/core';

/** JSON-safe status of one call. Times are Unix seconds as decimal strings; amounts are 6-decimal base units. */
export interface StatusBody {
  callId: Hex;
  chain: ChainRef;
  status: EscrowView['status'];
  buyer: Hex;
  seller: Hex;
  terms: Record<keyof CallTerms, string>;
  paidAt: string;
  deadlines: { sealBy: string; target?: string; revealBy?: string; settleBy?: string };
  seal: { commitment: Hex; sealedAt: string } | null;
  /** The plaintext call: only present once it has been revealed on-chain. */
  reveal: { feed: Hex; direction: 'UP' | 'DOWN'; revealedAt: string } | null;
  settlement: { result: string; reason: string; outcome: string | null; settledAt: string } | null;
}

function terms(t: CallTerms): StatusBody['terms'] {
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

function sealOf(view: EscrowView): SealInfo | undefined {
  if (view.status === 'Sealed' || view.status === 'Revealed') return view;
  return view.status === 'Settled' ? view.seal : undefined;
}

function revealOf(view: EscrowView): RevealInfo | undefined {
  if (view.status === 'Revealed') return view;
  return view.status === 'Settled' ? view.reveal : undefined;
}

/**
 * The public status of a call, built only from the on-chain record. Before reveal it carries the commitment and
 * nothing that could give the call away (threat model T7); the server never holds the opening.
 */
export function statusBody(view: EscrowView, chain: ChainRef): StatusBody {
  const seal = sealOf(view);
  const reveal = revealOf(view);
  const deadlines: StatusBody['deadlines'] = { sealBy: sealDeadline(view.paidAt, view.terms).toString() };
  if (seal !== undefined) {
    deadlines.target = targetTime(seal.sealedAt, view.terms).toString();
    deadlines.revealBy = revealBy(seal.sealedAt, view.terms).toString();
    deadlines.settleBy = settleBy(seal.sealedAt, view.terms).toString();
  }
  return {
    callId: view.callId,
    chain,
    status: view.status,
    buyer: view.buyer,
    seller: view.seller,
    terms: terms(view.terms),
    paidAt: view.paidAt.toString(),
    deadlines,
    seal: seal === undefined ? null : { commitment: seal.commitment, sealedAt: seal.sealedAt.toString() },
    reveal:
      reveal === undefined
        ? null
        : {
            feed: reveal.plaintext.feed,
            direction: reveal.plaintext.direction === UP ? 'UP' : 'DOWN',
            revealedAt: reveal.revealedAt.toString(),
          },
    settlement:
      view.status === 'Settled'
        ? {
            result: view.settlement,
            reason: view.reason,
            outcome: view.outcome ?? null,
            settledAt: view.settledAt.toString(),
          }
        : null,
  };
}
