// Shared setup for the anvil tests: clients per role, snapshot isolation and the steps of a call's life.
import {
  type CallTerms,
  DEFAULT_TERMS,
  type Direction,
  type Hex,
  type SignedQuote,
  computeCommitment,
  randomSalt,
} from '@riw/core';
import { createPublicClient, createTestClient, createWalletClient, http, parseAbi, parseEventLogs } from 'viem';
import { foundry } from 'viem/chains';
import { afterEach, beforeEach, inject } from 'vitest';
import { mockPriceFeedAbi, escrowAbi } from '../../src/abi.ts';
import { createBaseAdapter } from '../../src/adapter.ts';
import type { AnvilContext } from './globalSetup.ts';

export const ctx: AnvilContext = inject('anvil');

const transport = http(ctx.rpcUrl);
export const publicClient = createPublicClient({ chain: foundry, transport });
export const testClient = createTestClient({ chain: foundry, mode: 'anvil', transport });
export const wallet = (account: Hex) => createWalletClient({ chain: foundry, transport, account });

function at(list: Hex[], i: number, label: string): Hex {
  const value = list[i];
  if (value === undefined) throw new Error(`no ${label} ${i} from the anvil setup`);
  return value;
}
const account = (i: number) => at(ctx.accounts, i, 'account');

export const owner = account(0);
export const seller = account(1);
export const quoteSigner = account(2);
export const pusher = account(3);
export const relayer = account(4);
export const buyer = account(5);

export const adapterFor = (a: Hex) => createBaseAdapter({ publicClient, walletClient: wallet(a), escrow: ctx.escrow });

export const feedA = at(ctx.feeds, 0, 'feed');
export const feedB = at(ctx.feeds, 1, 'feed');

export const usdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function balanceOf(address account) view returns (uint256)',
]);

/** Each test starts from the freshly deployed state. */
export function isolate(): void {
  let id: Hex | undefined;
  beforeEach(async () => {
    id = await testClient.snapshot();
  });
  afterEach(async () => {
    if (id !== undefined) await testClient.revert({ id });
  });
}

export async function latestTimestamp(): Promise<bigint> {
  return (await publicClient.getBlock()).timestamp;
}

export async function warp(seconds: bigint): Promise<void> {
  await testClient.increaseTime({ seconds: Number(seconds) });
  await testClient.mine({ blocks: 1 });
}

export async function balanceOf(a: Hex): Promise<bigint> {
  return publicClient.readContract({ address: ctx.usdc, abi: usdcAbi, functionName: 'balanceOf', args: [a] });
}

export async function mint(to: Hex, amount: bigint): Promise<void> {
  const hash = await wallet(owner).writeContract({
    address: ctx.usdc,
    abi: usdcAbi,
    functionName: 'mint',
    args: [to, amount],
  });
  await publicClient.waitForTransactionReceipt({ hash });
}

/** The pusher adds a synthetic price round to a mock feed. */
export async function push(feed: Hex, answer: bigint): Promise<void> {
  const hash = await wallet(pusher).writeContract({
    address: feed,
    abi: mockPriceFeedAbi,
    functionName: 'push',
    args: [answer],
  });
  await publicClient.waitForTransactionReceipt({ hash });
}

/** The quote signer signs a fresh quote for the buyer (a random quote id unless one is given, e.g. stock-tagged). */
export async function quote(
  terms: CallTerms = DEFAULT_TERMS,
  who: Hex = buyer,
  quoteId: Hex = randomSalt(),
): Promise<SignedQuote> {
  const expiry = (await latestTimestamp()) + 3600n;
  return adapterFor(quoteSigner).signQuote({ buyer: who, quoteId, expiry, terms });
}

/** The buyer signs an EIP-3009 authorization and the relayer deposits it: the buyer sends no transaction. */
export async function openCall(
  terms: CallTerms = DEFAULT_TERMS,
  quoteId: Hex = randomSalt(),
): Promise<{ callId: Hex; signed: SignedQuote }> {
  const signed = await quote(terms, buyer, quoteId);
  await mint(buyer, terms.amount);
  const relay = adapterFor(relayer);
  const validBefore = (await latestTimestamp()) + 3600n;
  const typed = await relay.receiveAuthorization(signed, 0n, validBefore);
  const signature = await wallet(buyer).signTypedData({ account: buyer, ...typed });
  const callId = relay.callIdOf(buyer, signed.quoteId);
  await relay.deposit(callId, terms.amount, {
    kind: 'eip3009',
    quote: signed,
    validAfter: 0n,
    validBefore,
    nonce: callId,
    signature,
  });
  return { callId, signed };
}

/** The seller seals a call; returns the salt needed to reveal it. */
export async function seal(callId: Hex, feed: Hex, direction: Direction): Promise<Hex> {
  const salt = randomSalt();
  const commitment = computeCommitment({
    chainId: 31337n,
    contract: ctx.escrow,
    publisher: seller,
    callId,
    feed,
    direction,
    salt,
  });
  await adapterFor(seller).seal(callId, commitment);
  return salt;
}

/** The decoded Scored event of a settle transaction. */
export async function scoredEvent(hash: Hex) {
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const [event] = parseEventLogs({ abi: escrowAbi, logs: receipt.logs, eventName: 'Scored' });
  if (event === undefined) throw new Error('no Scored event');
  return event.args;
}
