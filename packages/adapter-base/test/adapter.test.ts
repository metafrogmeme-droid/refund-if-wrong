// Adapter checks that need no chain: everything here fails before any request reaches the RPC endpoint, except the
// chain-id check, which reads eth_chainId from a fake endpoint. The full flows run against anvil (test/anvil).
import { DEFAULT_TERMS, type DepositAuth, type Hex, UP } from '@riw/core';
import { type Chain, type EIP1193RequestFn, createPublicClient, createWalletClient, custom } from 'viem';
import { base, baseSepolia, foundry } from 'viem/chains';
import { describe, expect, it } from 'vitest';
import { createBaseAdapter } from '../src/adapter.ts';
import { ChainNotAllowedError } from '../src/chains.ts';
import { AdapterError, decodeRevert } from '../src/errors.ts';

const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
const RELAYER: Hex = '0x00000000000000000000000000000000000000cc';
const QUOTE_ID: Hex = `0x${'11'.repeat(32)}`;
const SALT: Hex = `0x${'22'.repeat(32)}`;

/** A fake EIP-1193 endpoint that records every method and answers eth_chainId with `chainId`. */
function fakeEndpoint(chainId: number) {
  const methods: string[] = [];
  const request = (({ method }: { method: string }) => {
    methods.push(method);
    if (method === 'eth_chainId') return Promise.resolve(`0x${chainId.toString(16)}`);
    return Promise.reject(new Error(`unexpected ${method}`));
  }) as EIP1193RequestFn;
  return { methods, transport: custom({ request }) };
}

function setup(sender: Hex = RELAYER, rpcChainId = 84532) {
  const endpoint = fakeEndpoint(rpcChainId);
  const publicClient = createPublicClient({ chain: baseSepolia, transport: endpoint.transport });
  const walletClient = createWalletClient({ chain: baseSepolia, transport: endpoint.transport, account: sender });
  const adapter = createBaseAdapter({ publicClient, walletClient, escrow: ESCROW });
  const quote = { quoteId: QUOTE_ID, buyer: BUYER, terms: DEFAULT_TERMS, expiry: 2_000_000_000n, signature: SALT };
  const callId = adapter.callIdOf(BUYER, QUOTE_ID);
  return { endpoint, adapter, quote, callId };
}

async function inputError(promise: Promise<unknown>, message: RegExp) {
  await expect(promise).rejects.toSatisfy((e) => e instanceof AdapterError && e.kind === 'input');
  await expect(promise).rejects.toThrow(message);
}

describe('chain guard', () => {
  it('refuses Base mainnet before any request', () => {
    const endpoint = fakeEndpoint(8453);
    const publicClient = createPublicClient({ chain: base, transport: endpoint.transport });
    expect(() => createBaseAdapter({ publicClient, escrow: ESCROW })).toThrow(ChainNotAllowedError);
    expect(endpoint.methods).toEqual([]);
  });

  it('refuses a wallet client on another chain', () => {
    const endpoint = fakeEndpoint(84532);
    // Widened to Chain on purpose: the types already keep the two clients on one chain; this checks the runtime guard.
    const sepolia: Chain = baseSepolia;
    const local: Chain = foundry;
    const publicClient = createPublicClient({ chain: sepolia, transport: endpoint.transport });
    const walletClient = createWalletClient({ chain: local, transport: endpoint.transport, account: RELAYER });
    expect(() => createBaseAdapter({ publicClient, walletClient, escrow: ESCROW })).toThrow(/different chains/);
  });

  it('refuses an RPC endpoint that serves another chain than configured, and sends nothing', async () => {
    const { adapter, endpoint } = setup(RELAYER, 8453);
    await expect(adapter.refund(`0x${'00'.repeat(32)}`)).rejects.toSatisfy(
      (e) => e instanceof AdapterError && e.kind === 'chain',
    );
    expect(endpoint.methods.every((m) => m === 'eth_chainId')).toBe(true);
  });

  it('names the chain in CAIP-2 form', () => {
    expect(setup().adapter.chainId).toBe('eip155:84532');
  });

  // R3 (7 Dec 2026): an RPC endpoint that was down for one request is asked again on the next one. A failed check is
  // not kept: otherwise one timeout would refuse every later read until a restart.
  it('asks for the chain id again after a check that failed, once the endpoint is back', async () => {
    const methods: string[] = [];
    let down = true;
    const request = (({ method }: { method: string }) => {
      methods.push(method);
      if (down) return Promise.reject(new Error('the endpoint is down'));
      if (method === 'eth_chainId') return Promise.resolve(`0x${(84532).toString(16)}`);
      return Promise.reject(new Error(`unexpected ${method}`));
    }) as EIP1193RequestFn;
    const publicClient = createPublicClient({ chain: baseSepolia, transport: custom({ request }, { retryCount: 0 }) });
    const adapter = createBaseAdapter({ publicClient, escrow: ESCROW });
    const callId: Hex = `0x${'00'.repeat(32)}`;

    await expect(adapter.getEscrow(callId)).rejects.toThrow(/the endpoint is down/);
    down = false;
    // The check passes now, so the read itself is sent (the fake does not answer it).
    await expect(adapter.getEscrow(callId)).rejects.toThrow(/unexpected eth_call/);
    expect(methods).toEqual(['eth_chainId', 'eth_chainId', 'eth_call']);
  });
});

describe('input checks (nothing is sent)', () => {
  it('needs a wallet client for writes', async () => {
    const endpoint = fakeEndpoint(84532);
    const publicClient = createPublicClient({ chain: baseSepolia, transport: endpoint.transport });
    const adapter = createBaseAdapter({ publicClient, escrow: ESCROW });
    await expect(adapter.seal(`0x${'00'.repeat(32)}`, SALT)).rejects.toSatisfy(
      (e) => e instanceof AdapterError && e.kind === 'config',
    );
    await expect(
      adapter.signQuote({ buyer: BUYER, quoteId: QUOTE_ID, expiry: 1n, terms: DEFAULT_TERMS }),
    ).rejects.toThrow(/read-only/);
  });

  it('checks deposits against the quote', async () => {
    const { adapter, quote, callId, endpoint } = setup();
    const approve: DepositAuth = { kind: 'approve', quote };
    const eip3009: DepositAuth = {
      kind: 'eip3009',
      quote,
      validAfter: 0n,
      validBefore: 1n,
      nonce: callId,
      signature: `0x${'12'.repeat(64)}1b`,
    };
    await inputError(adapter.deposit(callId, DEFAULT_TERMS.amount), /signed quote/);
    await inputError(adapter.deposit(callId, DEFAULT_TERMS.amount + 1n, approve), /quoted amount/);
    await inputError(adapter.deposit(SALT, DEFAULT_TERMS.amount, approve), /callId does not match/);
    await inputError(adapter.deposit(callId, DEFAULT_TERMS.amount, approve), /sent by the buyer/);
    await inputError(adapter.deposit(callId, DEFAULT_TERMS.amount, { ...eip3009, nonce: SALT }), /nonce/);
    expect(endpoint.methods).toEqual([]);
  });

  it('checks reveal, settle and withdraw inputs', async () => {
    const { adapter, callId, endpoint } = setup();
    await expect(adapter.reveal(callId, { feed: SALT, direction: UP }, SALT)).rejects.toThrow(/feed/);
    await expect(adapter.reveal(callId, { feed: ESCROW, direction: 3 as typeof UP }, SALT)).rejects.toThrow();
    await inputError(adapter.settle(callId, { kind: 'opaque', scheme: 'pyth', data: '0x' }), /not pyth/);
    const proof = { roundId: 0n, type: 'firstAfter' } as const;
    await inputError(adapter.settle(callId, { kind: 'aggregatorV3', entry: proof, exit: proof }), /roundId/);
    const big = { roundId: 1n << 80n, type: 'firstAfter' } as const;
    await inputError(adapter.settle(callId, { kind: 'aggregatorV3', entry: big, exit: big }), /roundId/);
    await inputError(adapter.withdraw(BUYER), /credited account/);
    expect(endpoint.methods).toEqual([]);
  });
});

describe('decodeRevert', () => {
  it('passes other errors through unchanged', () => {
    const error = new Error('network down');
    expect(decodeRevert(error)).toBe(error);
    expect(decodeRevert('text')).toBe('text');
  });
});
