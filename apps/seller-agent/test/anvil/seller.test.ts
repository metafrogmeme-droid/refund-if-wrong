// The seller agent's steps on a throwaway local anvil chain, against the escrow deployed by Deploy.s.sol. The
// "live" writes use anvil's unlocked dev account for the seller (anvil signs; no key exists). The CLI's --live runs on
// Base Sepolia (84532) only: against this local chain it is blocked before anything is sent, which the last tests
// check. Prices are synthetic values pushed to the mock feed.
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_TERMS, type Hex, type StockSymbol, UP, newStockQuoteId, randomSalt } from '@riw/core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import {
  adapterFor,
  ctx,
  feedA,
  isolate,
  openCall,
  owner,
  publicClient,
  push,
  pusher,
  quoteSigner,
  relayer,
  seller,
  warp,
} from '../../../../packages/adapter-base/test/anvil/harness.ts';
import { type AgentDeps, revealCall, sealCall, settleCall } from '../../src/agent.ts';
import { runCli } from '../../src/cli.ts';
import { createFileOpeningStore } from '../../src/store.ts';
import { fixedStrategy } from '../../src/strategy.ts';

isolate();

const PRICE = 100_00000000n;
const now = async () => (await publicClient.getBlock()).timestamp;

/** A paid call whose quote id carries the stock, as the x402 server's quotes do (core/stock.ts). */
async function openTagged(stock: StockSymbol = 'NVDAc'): Promise<{ callId: Hex; quoteId: Hex }> {
  const { callId, signed } = await openCall(DEFAULT_TERMS, newStockQuoteId(stock));
  return { callId, quoteId: signed.quoteId };
}

function agent(live: boolean): AgentDeps {
  const sellerAdapter = adapterFor(seller);
  return {
    chain: sellerAdapter,
    ...(live ? { writes: sellerAdapter } : {}),
    store: createFileOpeningStore(join(mkdtempSync(join(tmpdir(), 'riw-seller-')), 'openings')),
    feeds: [feedA],
    now,
  };
}

describe('seller agent on anvil', () => {
  it('seals, reveals and settles a paid call end to end; the outcome matches the preview', async () => {
    const { callId, quoteId } = await openTagged('TSLAc');
    const deps = agent(true);

    const sealed = await sealCall(deps, callId, fixedStrategy({ feed: feedA, direction: UP }), quoteId);
    if (sealed.kind !== 'sealed') throw new Error(`not sealed: ${sealed.reason}`);
    expect(sealed.stock).toBe('TSLAc');
    expect(sealed.tx?.chain).toBe('eip155:31337');
    const view = await adapterFor(relayer).getEscrow(callId);
    expect(view).toMatchObject({ status: 'Sealed', commitment: sealed.commitment });
    expect(statSync(join(deps.store.dir, `${callId}.json`)).mode & 0o777).toBe(0o600);

    await push(feedA, PRICE); // entry: first round after the seal
    expect(await revealCall(deps, callId, quoteId)).toMatchObject({ kind: 'skipped', reason: 'too_early' });
    await warp(DEFAULT_TERMS.horizon);
    await push(feedA, PRICE + PRICE / 100n); // exit: +1%, synthetic

    expect(await revealCall(deps, callId, quoteId)).toMatchObject({
      kind: 'revealed',
      dryRun: false,
      plaintext: { feed: feedA, direction: 'UP' },
    });
    expect(await settleCall(deps, callId, quoteId)).toMatchObject({
      kind: 'settled',
      stock: 'TSLAc',
      outcome: 'HIT',
      payee: 'seller',
    });
    expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({
      status: 'Settled',
      settlement: 'PaidToSeller',
      outcome: 'HIT',
    });
  });

  it('dry run: stores the opening but leaves the call untouched on-chain', async () => {
    const { callId, quoteId } = await openTagged();
    expect(await sealCall(agent(false), callId, fixedStrategy({ feed: feedA, direction: UP }), quoteId)).toMatchObject({
      kind: 'sealed',
      dryRun: true,
      tx: null,
    });
    expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({ status: 'Paid' });
  });

  it('after a crash between storing and sealing, the next run seals with the stored opening', async () => {
    const { callId, quoteId } = await openTagged();
    const deps = agent(true);
    const stored = {
      chainId: 31337n,
      contract: deps.chain.escrow,
      publisher: seller.toLowerCase() as Hex,
      callId,
      feed: feedA.toLowerCase() as Hex,
      direction: UP,
      salt: randomSalt(),
    } as const;
    await deps.store.save('eip155:31337', stored);
    const sealed = await sealCall(deps, callId, fixedStrategy({ feed: feedA, direction: 2 }), quoteId);
    expect(sealed).toMatchObject({ kind: 'sealed', reusedOpening: true });
    await warp(DEFAULT_TERMS.horizon);
    expect(await revealCall(deps, callId, quoteId)).toMatchObject({ kind: 'revealed', plaintext: { direction: 'UP' } });
  });

  it('a wallet that is not the seller cannot seal: the escrow rejects it in the simulation, nothing is sent', async () => {
    const { callId, quoteId } = await openTagged();
    const deps = { ...agent(true), writes: adapterFor(relayer) };
    await expect(sealCall(deps, callId, fixedStrategy({ feed: feedA, direction: UP }), quoteId)).rejects.toThrow(
      /NotSeller/,
    );
    expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({ status: 'Paid' });
  });
});

describe('the seller agent CLI on anvil, with its default chain access', () => {
  const deploymentFor = (chainId: number, sellerAddress: Hex) =>
    JSON.stringify({
      chainId,
      escrow: ctx.escrow,
      usdc: ctx.usdc,
      seller: sellerAddress,
      quoteSigner,
      pusher,
      owner,
      feeds: [{ address: feedA, label: 'MOCK FEED A' }],
      deployBlock: '0',
    });

  async function cli(argv: string[], deployment: string, env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'riw-cli-anvil-'));
    const file = join(dir, 'deployment.json');
    writeFileSync(file, deployment);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      argv,
      { DEPLOYMENT_FILE: file, RPC_URL: ctx.rpcUrl, SELLER_STATE_DIR: join(dir, 'state'), ...env },
      { out: (l) => out.push(l), err: (l) => err.push(l) },
    );
    return { code, out, err, state: join(dir, 'state') };
  }

  const BLOCKED_31337 =
    'Blocked by your rule: live mode runs on Base Sepolia (84532) only, not on chain 31337. Nothing was sent.';

  it('a dry run reads the chain and sends nothing', async () => {
    const { callId, quoteId } = await openTagged();
    const run = await cli(['seal', callId, '--quote-id', quoteId], deploymentFor(31337, seller));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.out.join('\n'))).toMatchObject({ kind: 'sealed', dryRun: true, tx: null, stock: 'NVDAc' });
    expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({ status: 'Paid' });
  });

  it('--live is blocked on the local chain, before the seller key is asked for', async () => {
    const { callId, quoteId } = await openTagged();
    const run = await cli(['seal', callId, '--quote-id', quoteId, '--live'], deploymentFor(31337, seller));
    expect(run.code).toBe(2);
    expect(run.err).toContain(BLOCKED_31337);
    expect(existsSync(run.state)).toBe(false);
    expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({ status: 'Paid' });
  });

  it('--live is blocked when the deployment file says Base Sepolia but the RPC answers for another chain', async () => {
    const { callId, quoteId } = await openTagged();
    // A key made for this test only, in a key file outside the repository that only its owner can read, and deleted
    // with the test. The deployment file names its address as the seller, so every check before the RPC's passes; the
    // RPC (anvil, 31337) then blocks it.
    const key = generatePrivateKey();
    const keyDir = mkdtempSync(join(tmpdir(), 'riw-seller-key-'));
    const keyFile = join(keyDir, 'seller.key');
    writeFileSync(keyFile, `${key.slice(2)}\n`, { mode: 0o600 });
    try {
      const run = await cli(
        ['seal', callId, '--quote-id', quoteId, '--live'],
        deploymentFor(84532, privateKeyToAccount(key).address),
        {
          SELLER_KEY_FILE: keyFile,
        },
      );
      expect(run.code).toBe(2);
      expect(run.err).toContain(BLOCKED_31337);
      expect(existsSync(run.state)).toBe(false);
      expect(await adapterFor(relayer).getEscrow(callId)).toMatchObject({ status: 'Paid' });
    } finally {
      rmSync(keyDir, { recursive: true, force: true });
    }
  });
});
