// The agent's steps with a fake chain: no network, no key, no signer.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SettlementPreview } from '@riw/adapter-base';
import {
  DEFAULT_TERMS,
  DOWN,
  type EscrowView,
  type Hex,
  type TxRef,
  UP,
  computeCommitment,
  decodeSealEnvelope,
} from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import { type AgentDeps, type SellerReads, type SellerWrites, revealCall, sealCall, settleCall } from '../src/agent.ts';
import { createFileOpeningStore } from '../src/store.ts';
import { fixedStrategy } from '../src/strategy.ts';

const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const SELLER: Hex = '0x00000000000000000000000000000000000000aa';
const FEED: Hex = '0x00000000000000000000000000000000000000fe';
const OTHER_FEED: Hex = '0x00000000000000000000000000000000000000f0';
const TX: TxRef = { chain: 'eip155:84532', hash: `0x${'44'.repeat(32)}` };
const PAID_AT = 1_000n;
const SEALED_AT = 1_100n;
const TARGET = SEALED_AT + DEFAULT_TERMS.horizon;
const REVEAL_BY = TARGET + DEFAULT_TERMS.maxGap + DEFAULT_TERMS.revealWindow;

const base = {
  callId: CALL_ID,
  chainId: 84532n,
  contract: ESCROW,
  buyer: '0x00000000000000000000000000000000000000bb' as Hex,
  seller: SELLER,
  terms: DEFAULT_TERMS,
  paidAt: PAID_AT,
};
const paid: EscrowView = { ...base, status: 'Paid' };
const sealedWith = (commitment: Hex): EscrowView => ({ ...base, status: 'Sealed', commitment, sealedAt: SEALED_AT });

function setup(view: EscrowView | null, opts: { now?: bigint; live?: boolean; preview?: SettlementPreview } = {}) {
  const reads: SellerReads = {
    chainId: 'eip155:84532',
    chainIdNumber: 84532,
    escrow: ESCROW,
    getEscrow: vi.fn<SellerReads['getEscrow']>(() => Promise.resolve(view)),
    previewSettlement: vi.fn<SellerReads['previewSettlement']>(() =>
      Promise.resolve(opts.preview ?? { status: 'wait', side: 'exit', stallProofFrom: 9n }),
    ),
  };
  const writes = {
    seal: vi.fn<SellerWrites['seal']>(() => Promise.resolve(TX)),
    reveal: vi.fn<SellerWrites['reveal']>(() => Promise.resolve(TX)),
    settle: vi.fn<SellerWrites['settle']>(() => Promise.resolve(TX)),
  };
  const store = createFileOpeningStore(join(mkdtempSync(join(tmpdir(), 'riw-agent-')), 'openings'));
  const deps: AgentDeps = {
    chain: reads,
    store,
    feeds: [FEED],
    now: () => Promise.resolve(opts.now ?? PAID_AT + 10n),
    ...(opts.live === true ? { writes } : {}),
  };
  return { deps, writes, store, reads };
}

const up = fixedStrategy({ feed: FEED, direction: UP });

describe('sealCall', () => {
  it('dry run: stores the opening, computes the commitment and envelope, sends nothing', async () => {
    const { deps, writes, store } = setup(paid);
    const result = await sealCall(deps, CALL_ID, up);
    if (result.kind !== 'sealed') throw new Error(result.kind);
    const stored = await store.load(CALL_ID);
    if (stored === null) throw new Error('no opening stored');
    expect(stored.opening).toMatchObject({
      chainId: 84532n,
      contract: ESCROW,
      publisher: SELLER,
      feed: FEED,
      direction: UP,
    });
    expect(stored.opening.salt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(result).toMatchObject({ dryRun: true, tx: null, reusedOpening: false, callId: CALL_ID });
    expect(result.commitment).toBe(computeCommitment(stored.opening));
    expect(decodeSealEnvelope(result.envelope)).toEqual({
      chain: 'eip155:84532',
      chainId: 84532n,
      contract: ESCROW,
      publisher: SELLER,
      callId: CALL_ID,
      commitment: result.commitment,
    });
    expect(writes.seal).not.toHaveBeenCalled();
  });

  it('live: saves the opening before sending the seal', async () => {
    const { deps, writes, store } = setup(paid, { live: true });
    writes.seal.mockImplementation(async () => {
      expect(await store.load(CALL_ID)).not.toBeNull();
      return TX;
    });
    const result = await sealCall(deps, CALL_ID, up);
    expect(result).toMatchObject({ kind: 'sealed', dryRun: false, tx: TX });
    if (result.kind === 'sealed') expect(writes.seal).toHaveBeenCalledWith(CALL_ID, result.commitment);
  });

  it('reuses a stored opening (e.g. after a crash before the seal was sent) instead of making a new salt', async () => {
    const { deps, store } = setup(paid);
    const first = await sealCall(deps, CALL_ID, up);
    const again = await sealCall(deps, CALL_ID, fixedStrategy({ feed: FEED, direction: DOWN }));
    expect(again).toMatchObject({ kind: 'sealed', reusedOpening: true });
    if (first.kind === 'sealed' && again.kind === 'sealed') expect(again.commitment).toBe(first.commitment);
    expect((await store.load(CALL_ID))?.opening.direction).toBe(UP);
  });

  it.each([
    ['an unknown call', null, PAID_AT, 'not_found'],
    ['a call that is not Paid', sealedWith(`0x${'cd'.repeat(32)}`), PAID_AT, 'not_paid'],
    ['a closed seal window', paid, PAID_AT + DEFAULT_TERMS.sealWindow + 1n, 'seal_window_closed'],
  ])('skips %s and stores nothing', async (_name, view, now, reason) => {
    const { deps, store, writes } = setup(view, { now, live: true });
    expect(await sealCall(deps, CALL_ID, up)).toMatchObject({ kind: 'skipped', reason });
    expect(await store.load(CALL_ID)).toBeNull();
    expect(writes.seal).not.toHaveBeenCalled();
  });

  it('seals right up to the last second of the window', async () => {
    const { deps } = setup(paid, { now: PAID_AT + DEFAULT_TERMS.sealWindow });
    expect(await sealCall(deps, CALL_ID, up)).toMatchObject({ kind: 'sealed' });
  });

  it('refuses a call on a feed that is not on the configured list', async () => {
    const { deps, store } = setup(paid);
    expect(await sealCall(deps, CALL_ID, fixedStrategy({ feed: OTHER_FEED, direction: UP }))).toMatchObject({
      kind: 'skipped',
      reason: 'feed_not_allowed',
    });
    expect(await store.load(CALL_ID)).toBeNull();
  });
});

async function sealedSetup(opts: { now: bigint; live?: boolean; preview?: SettlementPreview }) {
  const first = setup(paid);
  const sealed = await sealCall(first.deps, CALL_ID, up);
  if (sealed.kind !== 'sealed') throw new Error('setup');
  const second = setup(sealedWith(sealed.commitment), opts);
  const stored = await first.store.load(CALL_ID);
  if (stored === null) throw new Error('setup');
  await second.store.save(stored.chain, stored.opening);
  return { ...second, commitment: sealed.commitment, salt: stored.opening.salt };
}

describe('revealCall', () => {
  it('dry run: checks the opening against the on-chain commitment, sends nothing', async () => {
    const { deps, writes } = await sealedSetup({ now: TARGET });
    expect(await revealCall(deps, CALL_ID)).toEqual({
      kind: 'revealed',
      dryRun: true,
      callId: CALL_ID,
      plaintext: { feed: FEED, direction: 'UP' },
      tx: null,
    });
    expect(writes.reveal).not.toHaveBeenCalled();
  });

  it('live: reveals with the stored salt', async () => {
    const { deps, writes, salt } = await sealedSetup({ now: REVEAL_BY, live: true });
    expect(await revealCall(deps, CALL_ID)).toMatchObject({ kind: 'revealed', dryRun: false, tx: TX });
    expect(writes.reveal).toHaveBeenCalledWith(CALL_ID, { feed: FEED, direction: UP }, salt);
  });

  it('waits for the target time and stops after revealBy', async () => {
    expect(await revealCall((await sealedSetup({ now: TARGET - 1n })).deps, CALL_ID)).toEqual({
      kind: 'skipped',
      reason: 'too_early',
      notBefore: TARGET.toString(),
    });
    expect(await revealCall((await sealedSetup({ now: REVEAL_BY + 1n })).deps, CALL_ID)).toMatchObject({
      kind: 'skipped',
      reason: 'reveal_window_closed',
    });
  });

  it('skips calls that are unknown, not sealed, without an opening, or whose opening does not match', async () => {
    expect(await revealCall(setup(null).deps, CALL_ID)).toMatchObject({ reason: 'not_found' });
    expect(await revealCall(setup(paid).deps, CALL_ID)).toMatchObject({ reason: 'not_sealed' });
    expect(await revealCall(setup(sealedWith(`0x${'cd'.repeat(32)}`), { now: TARGET }).deps, CALL_ID)).toMatchObject({
      reason: 'no_opening',
    });
    const { deps, store } = setup(sealedWith(`0x${'cd'.repeat(32)}`), { now: TARGET, live: true });
    const other = await sealedSetup({ now: TARGET });
    const stored = await other.store.load(CALL_ID);
    if (stored === null) throw new Error('setup');
    await store.save(stored.chain, stored.opening);
    expect(await revealCall(deps, CALL_ID)).toMatchObject({ kind: 'skipped', reason: 'opening_mismatch' });
  });
});

describe('settleCall', () => {
  const revealed: EscrowView = {
    ...base,
    status: 'Revealed',
    commitment: `0x${'cd'.repeat(32)}`,
    sealedAt: SEALED_AT,
    plaintext: { feed: FEED, direction: UP },
    revealedAt: TARGET,
  };
  const ready: SettlementPreview = {
    status: 'ready',
    oracleRef: {
      kind: 'aggregatorV3',
      entry: { roundId: 1n, type: 'firstAfter' },
      exit: { roundId: 2n, type: 'firstAfter' },
    },
    entry: {
      status: 'ready',
      proof: { roundId: 1n, type: 'firstAfter' },
      round: {} as never,
      check: { ok: true, price: 1n },
    },
    exit: {
      status: 'ready',
      proof: { roundId: 2n, type: 'firstAfter' },
      round: {} as never,
      check: { ok: true, price: 2n },
    },
    outcome: 'HIT',
    payee: 'seller',
  };

  it('dry run: previews the outcome with the core rules, sends nothing', async () => {
    const { deps, writes } = setup(revealed, { preview: ready });
    expect(await settleCall(deps, CALL_ID)).toEqual({
      kind: 'settled',
      dryRun: true,
      callId: CALL_ID,
      outcome: 'HIT',
      payee: 'seller',
      tx: null,
    });
    expect(writes.settle).not.toHaveBeenCalled();
  });

  it('live: settles with the previewed round proofs', async () => {
    const { deps, writes } = setup(revealed, { preview: ready, live: true });
    expect(await settleCall(deps, CALL_ID)).toMatchObject({ kind: 'settled', dryRun: false, tx: TX });
    expect(writes.settle).toHaveBeenCalledWith(CALL_ID, ready.oracleRef);
  });

  it('reports when the proofs are not ready yet, and skips calls that are not revealed', async () => {
    expect(await settleCall(setup(revealed).deps, CALL_ID)).toEqual({
      kind: 'waiting',
      callId: CALL_ID,
      preview: { status: 'wait', side: 'exit', stallProofFrom: '9' },
    });
    expect(await settleCall(setup(paid).deps, CALL_ID)).toMatchObject({ kind: 'skipped', reason: 'not_revealed' });
    expect(await settleCall(setup(null).deps, CALL_ID)).toMatchObject({ kind: 'skipped', reason: 'not_found' });
  });
});
