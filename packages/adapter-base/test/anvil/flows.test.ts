// End-to-end flows on a local anvil chain, against contracts deployed by contracts/script/Deploy.s.sol. Prices are
// synthetic test values pushed to the mock feeds; nothing here is market data.
import { DEFAULT_TERMS, DOWN, type Hex, UP } from '@riw/core';
import { createPublicClient, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import { describe, expect, it } from 'vitest';
import { escrowAbi } from '../../src/abi.ts';
import { createBaseAdapter } from '../../src/adapter.ts';
import { outcomeFromContract, voidReasonFromContract } from '../../src/convert.ts';
import { AdapterError } from '../../src/errors.ts';
import { quoteDigest } from '../../src/typedData.ts';
import {
  adapterFor,
  balanceOf,
  buyer,
  ctx,
  feedA,
  feedB,
  isolate,
  latestTimestamp,
  mint,
  openCall,
  owner,
  publicClient,
  push,
  quote,
  quoteSigner,
  relayer,
  scoredEvent,
  seal,
  seller,
  warp,
} from './harness.ts';

const { amount, horizon, maxGap, sealWindow } = DEFAULT_TERMS;
const relay = adapterFor(relayer);
const PRICE = 100_00000000n; // 100.00 with 8 decimals, synthetic

isolate();

async function rejectsWith(promise: Promise<unknown>, name: string): Promise<AdapterError> {
  const error = await promise.then(
    () => {
      throw new Error(`expected ${name}`);
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AdapterError);
  expect((error as AdapterError).contractError?.name).toBe(name);
  return error as AdapterError;
}

/** Deposit, seal, entry price, time to target, exit price, reveal. Returns the call id. */
async function revealedCall(direction: typeof UP | typeof DOWN, entry: bigint, exit: bigint | null): Promise<Hex> {
  const { callId } = await openCall();
  const salt = await seal(callId, feedA, direction);
  await push(feedA, entry);
  await warp(horizon);
  if (exit !== null) await push(feedA, exit);
  await relay.reveal(callId, { feed: feedA, direction }, salt);
  return callId;
}

describe('deployment by the deploy script', () => {
  it('wires the escrow, the roles and the labelled mock feeds as configured', async () => {
    const read = (functionName: 'SELLER' | 'QUOTE_SIGNER' | 'USDC' | 'owner') =>
      publicClient.readContract({ address: ctx.escrow, abi: escrowAbi, functionName });
    expect((await read('SELLER')).toLowerCase()).toBe(seller.toLowerCase());
    expect((await read('QUOTE_SIGNER')).toLowerCase()).toBe(quoteSigner.toLowerCase());
    expect((await read('USDC')).toLowerCase()).toBe(ctx.usdc.toLowerCase());
    expect((await read('owner')).toLowerCase()).toBe(owner.toLowerCase());
    const feeds = await publicClient.readContract({ address: ctx.escrow, abi: escrowAbi, functionName: 'feeds' });
    expect(feeds.map((f) => f.toLowerCase())).toEqual(ctx.feeds.map((f) => f.toLowerCase()));
    expect(feeds).toHaveLength(2);
  });

  it('reads the test USDC EIP-712 domain and checks it against DOMAIN_SEPARATOR', async () => {
    expect(await relay.usdcDomain()).toEqual({
      name: 'USDC',
      version: '2',
      chainId: 31337,
      verifyingContract: ctx.usdc.toLowerCase(),
    });
  });

  it('signs quotes exactly as the escrow hashes them', async () => {
    const signed = await quote();
    const onChain = await publicClient.readContract({
      address: ctx.escrow,
      abi: escrowAbi,
      functionName: 'quoteDigest',
      args: [
        {
          buyer: signed.buyer,
          quoteId: signed.quoteId,
          expiry: signed.expiry,
          terms: {
            amount: signed.terms.amount,
            horizon: Number(signed.terms.horizon),
            sealWindow: Number(signed.terms.sealWindow),
            maxGap: Number(signed.terms.maxGap),
            revealWindow: Number(signed.terms.revealWindow),
            settleWindow: Number(signed.terms.settleWindow),
            flatBandBps: Number(signed.terms.flatBandBps),
          },
        },
      ],
    });
    expect(quoteDigest(31337, ctx.escrow, signed)).toBe(onChain);
  });
});

describe('deposits', () => {
  it('relays a gasless EIP-3009 deposit: the escrow holds the amount, the buyer sent nothing', async () => {
    const buyerNonceBefore = await publicClient.getTransactionCount({ address: buyer });
    const { callId, signed } = await openCall();
    expect(await balanceOf(ctx.escrow)).toBe(amount);
    expect(await balanceOf(buyer)).toBe(0n);
    expect(await publicClient.getTransactionCount({ address: buyer })).toBe(buyerNonceBefore);
    const view = await relay.getEscrow(callId);
    expect(view).toMatchObject({
      status: 'Paid',
      buyer: buyer.toLowerCase(),
      seller: seller.toLowerCase(),
      chainId: 31337n,
      contract: ctx.escrow.toLowerCase(),
      terms: signed.terms,
    });
  });

  it('reads the Deposited event of a deposit transaction back from its receipt', async () => {
    const signed = await quote();
    await mint(buyer, amount);
    const buyerAdapter = adapterFor(buyer);
    await buyerAdapter.approve(amount);
    const callId = buyerAdapter.callIdOf(buyer, signed.quoteId);
    const tx = await buyerAdapter.deposit(callId, amount, { kind: 'approve', quote: signed });
    expect(await relay.readDeposit(tx.hash as Hex)).toEqual({
      callId,
      buyer: buyer.toLowerCase(),
      quoteId: signed.quoteId,
      amount,
    });
    // A transaction that emitted no Deposited event (the approval) reads as null.
    const approval = await buyerAdapter.approve(1n);
    expect(await relay.readDeposit(approval.hash as Hex)).toBeNull();
  });

  it('takes a deposit after an approval, sent by the buyer', async () => {
    const signed = await quote();
    await mint(buyer, amount);
    const buyerAdapter = adapterFor(buyer);
    await buyerAdapter.approve(amount);
    const callId = buyerAdapter.callIdOf(buyer, signed.quoteId);
    await buyerAdapter.deposit(callId, amount, { kind: 'approve', quote: signed });
    expect(await relay.getEscrow(callId)).toMatchObject({ status: 'Paid' });
  });

  it('decodes the escrow error when a quote is reused', async () => {
    const { callId, signed } = await openCall();
    await mint(buyer, amount);
    const buyerAdapter = adapterFor(buyer);
    await buyerAdapter.approve(amount);
    const error = await rejectsWith(
      buyerAdapter.deposit(callId, amount, { kind: 'approve', quote: signed }),
      'AlreadyExists',
    );
    expect(error.kind).toBe('revert');
    expect(error.contractError?.args).toEqual([callId]);
  });

  it('keeps the token error selector when the buyer signature is wrong', async () => {
    const signed = await quote();
    await mint(buyer, amount);
    const callId = relay.callIdOf(buyer, signed.quoteId);
    const validBefore = (await latestTimestamp()) + 3600n;
    const typed = await relay.receiveAuthorization(signed, 0n, validBefore);
    // Signed by someone other than the buyer.
    const { wallet } = await import('./harness.ts');
    const signature = await wallet(relayer).signTypedData({ account: relayer, ...typed });
    const error = await relay
      .deposit(callId, amount, {
        kind: 'eip3009',
        quote: signed,
        validAfter: 0n,
        validBefore,
        nonce: callId,
        signature,
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).kind).toBe('revert');
    expect(await relay.getEscrow(callId)).toBeNull();
  });
});

describe('settlement: the adapter preview and the contract agree', () => {
  it('HIT pays the seller, who withdraws', async () => {
    const callId = await revealedCall(UP, PRICE, PRICE + PRICE / 100n); // +1%
    const preview = await relay.previewSettlement(callId);
    if (preview.status !== 'ready') throw new Error(`not ready: ${preview.status}`);
    expect(preview.outcome).toBe('HIT');
    expect(preview.payee).toBe('seller');
    expect(preview.oracleRef).toEqual({
      kind: 'aggregatorV3',
      entry: { roundId: 1n, type: 'firstAfter' },
      exit: { roundId: 2n, type: 'firstAfter' },
    });

    const tx = await relay.settle(callId, preview.oracleRef);
    expect(tx.chain).toBe('eip155:31337');
    const scored = await scoredEvent(tx.hash as Hex);
    expect(outcomeFromContract(scored.outcome)).toBe(preview.outcome);
    expect(scored.entryPrice).toBe(PRICE);
    expect(scored.exitPrice).toBe(PRICE + PRICE / 100n);

    expect(await relay.getEscrow(callId)).toMatchObject({
      status: 'Settled',
      settlement: 'PaidToSeller',
      reason: 'Hit',
      outcome: 'HIT',
      reveal: { plaintext: { feed: feedA.toLowerCase(), direction: UP } },
    });
    await adapterFor(seller).withdraw(seller);
    expect(await balanceOf(seller)).toBe(amount);
    expect(await balanceOf(ctx.escrow)).toBe(0n);
  });

  it('MISS refunds the buyer, who withdraws', async () => {
    const callId = await revealedCall(DOWN, PRICE, PRICE + PRICE / 100n);
    const preview = await relay.previewSettlement(callId);
    if (preview.status !== 'ready') throw new Error('not ready');
    expect([preview.outcome, preview.payee]).toEqual(['MISS', 'buyer']);
    const scored = await scoredEvent((await relay.settle(callId, preview.oracleRef)).hash as Hex);
    expect(outcomeFromContract(scored.outcome)).toBe('MISS');
    expect(await relay.getEscrow(callId)).toMatchObject({ settlement: 'Refunded', reason: 'Miss' });
    await adapterFor(buyer).withdraw(buyer);
    expect(await balanceOf(buyer)).toBe(amount);
  });

  it('FLAT (inside the 10 bps band) refunds the buyer', async () => {
    const callId = await revealedCall(UP, PRICE, PRICE + PRICE / 2000n); // +5 bps
    const preview = await relay.previewSettlement(callId);
    if (preview.status !== 'ready') throw new Error('not ready');
    expect([preview.outcome, preview.payee]).toEqual(['FLAT', 'buyer']);
    const scored = await scoredEvent((await relay.settle(callId, preview.oracleRef)).hash as Hex);
    expect(outcomeFromContract(scored.outcome)).toBe('FLAT');
    expect(await relay.getEscrow(callId)).toMatchObject({ settlement: 'Refunded', reason: 'Flat' });
  });

  it('waits while the exit price is missing, then a stall proof makes the call VOID (refund)', async () => {
    const callId = await revealedCall(UP, PRICE, null);
    const waiting = await relay.previewSettlement(callId);
    expect(waiting).toMatchObject({ status: 'wait', side: 'exit' });

    await warp(maxGap + 1n);
    const preview = await relay.previewSettlement(callId);
    if (preview.status !== 'ready') throw new Error('not ready');
    expect(preview.oracleRef.exit).toEqual({ roundId: 1n, type: 'stall' });
    expect([preview.outcome, preview.payee]).toEqual(['VOID', 'buyer']);
    const scored = await scoredEvent((await relay.settle(callId, preview.oracleRef)).hash as Hex);
    expect(outcomeFromContract(scored.outcome)).toBe('VOID');
    expect(voidReasonFromContract(scored.exitVoid)).toBe('Stalled');
    expect(voidReasonFromContract(scored.entryVoid)).toBeNull();
    expect(await relay.getEscrow(callId)).toMatchObject({ settlement: 'Refunded', reason: 'Void', outcome: 'VOID' });
  });

  it('reports a feed that never reported as unprovable (the call refunds after settleBy)', async () => {
    const { callId } = await openCall();
    const salt = await seal(callId, feedB, UP);
    await warp(horizon);
    await relay.reveal(callId, { feed: feedB, direction: UP }, salt);
    expect(await relay.previewSettlement(callId)).toEqual({ status: 'unprovable', side: 'entry', reason: 'NoRounds' });
  });

  it('rejects a malformed proof with the decoded contract error, and nothing settles', async () => {
    const callId = await revealedCall(UP, PRICE, PRICE + 1n);
    const proof = { roundId: 1n, type: 'firstAfter' } as const; // round 1 is before the target
    await rejectsWith(
      relay.settle(callId, { kind: 'aggregatorV3', entry: proof, exit: proof }),
      'RoundBeforeReference',
    );
    expect(await relay.getEscrow(callId)).toMatchObject({ status: 'Revealed' });
  });

  it('refuses to preview a call that is not revealed', async () => {
    const { callId } = await openCall();
    await expect(relay.previewSettlement(callId)).rejects.toThrow(/not Revealed/);
    await expect(relay.previewSettlement(`0x${'00'.repeat(32)}`)).rejects.toThrow(/does not exist/);
  });
});

describe('state machine errors and timeouts', () => {
  it('decodes TooEarly for a reveal before the target time', async () => {
    const { callId } = await openCall();
    const salt = await seal(callId, feedA, UP);
    const error = await rejectsWith(relay.reveal(callId, { feed: feedA, direction: UP }, salt), 'TooEarly');
    expect(error.contractError?.args[0]).toBe(callId);
  });

  it('only the seller can seal', async () => {
    const { callId } = await openCall();
    await rejectsWith(relay.seal(callId, `0x${'11'.repeat(32)}`), 'NotSeller');
  });

  it('refunds a call the seller never sealed', async () => {
    const { callId } = await openCall();
    await warp(sealWindow + 1n);
    await relay.refund(callId);
    expect(await relay.getEscrow(callId)).toMatchObject({
      status: 'Settled',
      settlement: 'Refunded',
      reason: 'NotSealed',
    });
    await adapterFor(buyer).withdraw(buyer);
    expect(await balanceOf(buyer)).toBe(amount);
  });

  it('returns null for an unknown call', async () => {
    expect(await relay.getEscrow(`0x${'00'.repeat(32)}`)).toBeNull();
  });
});

describe('chain checks against a live endpoint', () => {
  it('refuses an endpoint that serves a different chain than configured', async () => {
    const mislabelled = createPublicClient({ chain: baseSepolia, transport: http(ctx.rpcUrl) });
    const adapter = createBaseAdapter({ publicClient: mislabelled, escrow: ctx.escrow });
    await expect(adapter.getEscrow(`0x${'00'.repeat(32)}`)).rejects.toSatisfy(
      (e) => e instanceof AdapterError && e.kind === 'chain',
    );
  });
});
