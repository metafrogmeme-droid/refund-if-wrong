import {
  type CallTerms,
  type EscrowView,
  type Hex,
  type Outcome,
  type SealInfo,
  type Settlement,
  type SettleReason,
  type VoidReason,
  DOWN,
  UP,
  requireAddress,
} from '@riw/core';

/** The escrow's `Terms` struct, as viem encodes and decodes it. */
export interface ContractTerms {
  amount: bigint;
  horizon: number;
  sealWindow: number;
  maxGap: number;
  revealWindow: number;
  settleWindow: number;
  flatBandBps: number;
}

/** The escrow's `Escrow` struct, as `getEscrow` returns it through viem. */
export interface ContractEscrow {
  buyer: Hex;
  status: number;
  settlement: number;
  reason: number;
  direction: number;
  paidAt: bigint;
  sealedAt: bigint;
  revealedAt: bigint;
  settledAt: bigint;
  feed: Hex;
  commitment: Hex;
  terms: ContractTerms;
}

const UINT16_MAX = 0xffffn;
const UINT32_MAX = 0xffff_ffffn;
const UINT128_MAX = (1n << 128n) - 1n;

function toUint(value: bigint, max: bigint, label: string): number {
  if (value < 0n || value > max) throw new RangeError(`${label}: ${value} does not fit the contract's field`);
  return Number(value);
}

/** Core terms to the contract struct. Fails on values the contract's field types cannot hold. */
export function toContractTerms(terms: CallTerms): ContractTerms {
  if (terms.amount < 0n || terms.amount > UINT128_MAX) throw new RangeError('amount does not fit uint128');
  return {
    amount: terms.amount,
    horizon: toUint(terms.horizon, UINT32_MAX, 'horizon'),
    sealWindow: toUint(terms.sealWindow, UINT32_MAX, 'sealWindow'),
    maxGap: toUint(terms.maxGap, UINT32_MAX, 'maxGap'),
    revealWindow: toUint(terms.revealWindow, UINT32_MAX, 'revealWindow'),
    settleWindow: toUint(terms.settleWindow, UINT32_MAX, 'settleWindow'),
    flatBandBps: toUint(terms.flatBandBps, UINT16_MAX, 'flatBandBps'),
  };
}

export function fromContractTerms(t: ContractTerms): CallTerms {
  return {
    amount: t.amount,
    horizon: BigInt(t.horizon),
    sealWindow: BigInt(t.sealWindow),
    maxGap: BigInt(t.maxGap),
    revealWindow: BigInt(t.revealWindow),
    settleWindow: BigInt(t.settleWindow),
    flatBandBps: BigInt(t.flatBandBps),
  };
}

// Enum orders exactly as declared in RefundIfWrongEscrow.sol. Index 0 is the contract's `None`.
const STATUS = [undefined, 'Paid', 'Sealed', 'Revealed', 'Settled'] as const;
const SETTLEMENT: readonly (Settlement | undefined)[] = [undefined, 'PaidToSeller', 'Refunded'];
const REASON: readonly (SettleReason | undefined)[] = [
  undefined,
  'Hit',
  'Miss',
  'Flat',
  'Void',
  'NotSealed',
  'NotRevealed',
  'NotSettled',
];
const OUTCOME: readonly (Outcome | undefined)[] = [undefined, 'HIT', 'MISS', 'FLAT', 'VOID'];
const VOID_REASON: readonly (VoidReason | undefined)[] = [
  undefined,
  'NonPositive',
  'Overflow',
  'StaleRound',
  'FutureTimestamp',
  'Stalled',
  'OutOfBounds',
];

function lookup<T>(table: readonly (T | undefined)[], index: number, label: string): T {
  const value = table[index];
  if (value === undefined) throw new RangeError(`unexpected ${label} ${index} from the contract`);
  return value;
}

/** The contract's `Outcome` enum (from the `Scored` event). */
export function outcomeFromContract(value: number): Outcome {
  return lookup(OUTCOME, value, 'outcome');
}

/** The contract's `VoidReason` enum; `None` (0) means the price was usable. */
export function voidReasonFromContract(value: number): VoidReason | null {
  return value === 0 ? null : lookup(VOID_REASON, value, 'void reason');
}

/** Which outcome a settled call's reason records. Timeout refunds have no outcome. */
function outcomeOfReason(reason: SettleReason): Outcome | undefined {
  switch (reason) {
    case 'Hit':
      return 'HIT';
    case 'Miss':
      return 'MISS';
    case 'Flat':
      return 'FLAT';
    case 'Void':
      return 'VOID';
    default:
      return undefined;
  }
}

function direction(value: number): typeof UP | typeof DOWN {
  if (value === UP || value === DOWN) return value;
  throw new RangeError(`unexpected direction ${value} from the contract`);
}

/** The contract's record of one call, as the core's `EscrowView`. Hex values are lowercased like the core's. */
export function escrowViewFromContract(
  callId: Hex,
  chainId: bigint,
  contract: Hex,
  seller: Hex,
  e: ContractEscrow,
): EscrowView {
  const base = {
    callId: callId.toLowerCase() as Hex,
    chainId,
    contract: requireAddress(contract, 'contract'),
    buyer: requireAddress(e.buyer, 'buyer'),
    seller: requireAddress(seller, 'seller'),
    terms: fromContractTerms(e.terms),
    paidAt: e.paidAt,
  };
  const seal: SealInfo | undefined =
    e.sealedAt === 0n ? undefined : { commitment: e.commitment.toLowerCase() as Hex, sealedAt: e.sealedAt };
  const reveal =
    e.revealedAt === 0n
      ? undefined
      : {
          plaintext: { feed: requireAddress(e.feed, 'feed'), direction: direction(e.direction) },
          revealedAt: e.revealedAt,
        };

  const status = lookup(STATUS, e.status, 'status');
  switch (status) {
    case 'Paid':
      return { ...base, status };
    case 'Sealed':
      if (seal === undefined) throw new RangeError('sealed call without a seal time');
      return { ...base, ...seal, status };
    case 'Revealed':
      if (seal === undefined || reveal === undefined) throw new RangeError('revealed call without seal or reveal');
      return { ...base, ...seal, ...reveal, status };
    case 'Settled': {
      const reason = lookup(REASON, e.reason, 'reason');
      const outcome = outcomeOfReason(reason);
      return {
        ...base,
        status,
        settlement: lookup(SETTLEMENT, e.settlement, 'settlement'),
        reason,
        settledAt: e.settledAt,
        ...(seal === undefined ? {} : { seal }),
        ...(reveal === undefined ? {} : { reveal }),
        ...(outcome === undefined ? {} : { outcome }),
      };
    }
  }
}
