// Escrow views in every state, shared by the status and app tests. Synthetic values only.
import { DEFAULT_TERMS, DOWN, type EscrowView, type Hex, UP } from '@riw/core';

export const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
export const FEED: Hex = '0x00000000000000000000000000000000000000fe';
export const SALT_LIKE: Hex = `0x${'5a'.repeat(32)}`;
const base = {
  callId: CALL_ID,
  chainId: 84532n,
  contract: '0x00000000000000000000000000000000000000e5' as Hex,
  buyer: '0x00000000000000000000000000000000000000bb' as Hex,
  seller: '0x00000000000000000000000000000000000000aa' as Hex,
  terms: DEFAULT_TERMS,
  paidAt: 1_000n,
};
export const seal: { commitment: Hex; sealedAt: bigint } = { commitment: `0x${'cd'.repeat(32)}`, sealedAt: 1_100n };

export const VIEWS = {
  paid: { ...base, status: 'Paid' },
  sealed: { ...base, ...seal, status: 'Sealed' },
  revealed: { ...base, ...seal, status: 'Revealed', plaintext: { feed: FEED, direction: UP }, revealedAt: 3_000n },
  settledHit: {
    ...base,
    status: 'Settled',
    settlement: 'PaidToSeller',
    reason: 'Hit',
    settledAt: 3_100n,
    seal,
    reveal: { plaintext: { feed: FEED, direction: DOWN }, revealedAt: 3_000n },
    outcome: 'HIT',
  },
  refundedUnsealed: { ...base, status: 'Settled', settlement: 'Refunded', reason: 'NotSealed', settledAt: 2_000n },
} satisfies Record<string, EscrowView>;
