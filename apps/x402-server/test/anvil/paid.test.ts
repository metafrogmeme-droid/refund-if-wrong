// The paid x402 flow end to end on a throwaway local anvil chain: the real server on a local socket, real EIP-712
// signatures by anvil's unlocked dev accounts (anvil signs; no key exists anywhere), and the escrow deployed by
// contracts/script/Deploy.s.sol. Test USDC is the test-only mock token.
import { escrowAbi } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, stockOfQuoteId } from '@riw/core';
import { createWalletClient, http, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { afterEach, describe, expect, it } from 'vitest';
import { artifact } from '../../../../packages/adapter-base/test/anvil/globalSetup.ts';
import {
  adapterFor,
  balanceOf,
  buyer,
  ctx,
  feedA,
  mint,
  isolate,
  owner,
  publicClient,
  pusher,
  quoteSigner,
  relayer,
  seller,
  testClient,
  wallet,
  warp,
} from '../../../../packages/adapter-base/test/anvil/harness.ts';
import { ATTESTATION_HEADER, ATTESTATION_TEXT } from '../../src/app.ts';
import type { ServerConfig } from '../../src/config.ts';
import { demoWallets, loadDemoSigning } from '../../src/demoKey.ts';
import { type SigningGuard, type SigningLimits, createSigningGuard } from '../../src/limits.ts';
import {
  PAYMENT_HEADER,
  PAYMENT_RESPONSE_HEADER,
  type PaymentRequirements,
  authorizationTypedDataFromJson,
  encodePayment,
} from '../../src/payment.ts';
import { QUOTE_TTL, type RunningServer, quoteSignerFromWallet, startServer } from '../../src/server.ts';

const { amount } = DEFAULT_TERMS;
const other: Hex = (() => {
  const a = ctx.accounts[6];
  if (a === undefined) throw new Error('anvil account 6 missing');
  return a;
})();
const DE = { 'cf-ipcountry': 'DE' };
const ATTESTED = { ...DE, [ATTESTATION_HEADER]: ATTESTATION_TEXT };

isolate();

const config: ServerConfig = {
  host: '127.0.0.1',
  port: 0,
  geo: { source: 'edge-header', edgeHeader: 'cf-ipcountry', trustedProxies: 0 },
  rpcUrl: ctx.rpcUrl,
  deployment: {
    chainId: 31337,
    escrow: ctx.escrow,
    usdc: ctx.usdc,
    seller,
    quoteSigner,
    pusher,
    owner,
    feeds: ctx.feeds.map((address, i) => ({ address, label: `STOCK-${String.fromCharCode(65 + i)} / USD` })),
    deployBlock: 1n,
  },
};

let servers: RunningServer[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()));
  servers = [];
});

async function start(signerAccount: Hex = quoteSigner, guard?: SigningGuard): Promise<RunningServer> {
  const server = await startServer(config, {
    quoteSigner: quoteSignerFromWallet(wallet(signerAccount), 31337, ctx.escrow),
    relayer: wallet(relayer),
    ...(guard === undefined ? {} : { guard }),
  });
  servers.push(server);
  return server;
}

function askForQuote(server: RunningServer, who: Hex = buyer, stock?: string): Promise<Response> {
  return fetch(`${server.url}/calls/quote`, {
    method: 'POST',
    headers: { ...ATTESTED, 'content-type': 'application/json' },
    body: JSON.stringify(stock === undefined ? { buyer: who } : { buyer: who, stock }),
  });
}

async function requestQuote(server: RunningServer, who: Hex = buyer, stock?: string): Promise<PaymentRequirements> {
  const res = await askForQuote(server, who, stock);
  expect(res.status).toBe(402);
  const body = (await res.json()) as { accepts: PaymentRequirements[] };
  const [requirements] = body.accepts;
  if (requirements === undefined) throw new Error('no payment requirements');
  return requirements;
}

/** What a buyer's client does: sign the authorization from the 402 response and build the X-PAYMENT header. */
async function paymentHeader(req: PaymentRequirements, signer: Hex = buyer, quote = req.extra.quote): Promise<string> {
  const typed = authorizationTypedDataFromJson(req.extra.authorization.typedData);
  const signature = await wallet(signer).signTypedData({ account: signer, ...typed });
  return encodePayment({
    x402Version: 1,
    scheme: 'escrow-3009',
    network: req.network,
    payload: {
      quote,
      authorization: {
        validAfter: req.extra.authorization.validAfter,
        validBefore: req.extra.authorization.validBefore,
        nonce: req.extra.callId,
      },
      signature,
    },
  });
}

function pay(server: RunningServer, header: string, headers: Record<string, string> = ATTESTED) {
  return fetch(`${server.url}/calls/quote`, { method: 'POST', headers: { ...headers, [PAYMENT_HEADER]: header } });
}

const txCount = (address: Hex) => publicClient.getTransactionCount({ address });

describe('x402 escrow-3009 on anvil', () => {
  it('a call quoted for AMZNc carries AMZNc in the quote, the receipt and the Deposited event', async () => {
    const server = await start();
    await mint(buyer, amount);
    const req = await requestQuote(server, buyer, 'AMZNc');
    expect(req.extra.stock).toBe('AMZNc');
    expect(stockOfQuoteId(req.extra.quote.quoteId)).toBe('AMZNc');
    const res = await pay(server, await paymentHeader(req));
    expect(res.status).toBe(200);
    const { receipt } = (await res.json()) as { receipt: { txHash: Hex; stock: string } };
    expect(receipt.stock).toBe('AMZNc');
    const deposit = await adapterFor(relayer).readDeposit(receipt.txHash);
    expect(deposit === null ? null : stockOfQuoteId(deposit.quoteId)).toBe('AMZNc');
  });

  it('quotes, then relays the buyer-signed payment, and issues the receipt only after Deposited', async () => {
    const server = await start();
    await mint(buyer, amount);
    const req = await requestQuote(server);
    expect(req).toMatchObject({
      scheme: 'escrow-3009',
      network: 'eip155:31337',
      maxAmountRequired: '1000000',
      payTo: ctx.escrow.toLowerCase(),
      asset: ctx.usdc.toLowerCase(),
      maxTimeoutSeconds: Number(QUOTE_TTL),
    });
    expect(req.extra.authorization.typedData.message).toMatchObject({
      from: buyer.toLowerCase(),
      to: ctx.escrow.toLowerCase(),
      value: '1000000',
      nonce: req.extra.callId,
    });

    const buyerTxsBefore = await txCount(buyer);
    const res = await pay(server, await paymentHeader(req));
    expect(res.status).toBe(200);
    const { receipt } = (await res.json()) as { receipt: { callId: Hex; txHash: Hex; status: string } };
    expect(receipt).toMatchObject({
      callId: req.extra.callId,
      status: 'Paid',
      buyer: buyer.toLowerCase(),
      stock: 'NVDAc',
      quoteId: req.extra.quote.quoteId,
    });
    expect(JSON.parse(atob(res.headers.get(PAYMENT_RESPONSE_HEADER) ?? ''))).toMatchObject({
      success: true,
      transaction: receipt.txHash,
      network: 'eip155:31337',
    });

    // On-chain: the escrow holds the amount for this call, and the buyer sent no transaction.
    expect(await adapterFor(relayer).readDeposit(receipt.txHash)).toMatchObject({ callId: req.extra.callId, amount });
    expect(await balanceOf(ctx.escrow)).toBe(amount);
    // The stock tag (12 Dec 2026): no stock asked for is NVDAc, and the tag is on-chain in the Deposited event.
    const deposit = await adapterFor(relayer).readDeposit(receipt.txHash);
    expect(deposit === null ? null : stockOfQuoteId(deposit.quoteId)).toBe('NVDAc');
    expect(await txCount(buyer)).toBe(buyerTxsBefore);
    const status = await fetch(`${server.url}/calls/${req.extra.callId}`, { headers: DE });
    expect(await status.json()).toMatchObject({ status: 'Paid', callId: req.extra.callId });
  });

  it('refuses a replayed payment (409) and moves nothing more', async () => {
    const server = await start();
    await mint(buyer, amount * 2n);
    const header = await paymentHeader(await requestQuote(server));
    expect((await pay(server, header)).status).toBe(200);
    const replay = await pay(server, header);
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error: 'already_paid' });
    expect(await balanceOf(ctx.escrow)).toBe(amount);
  });

  it('refuses a signature by anyone but the buyer off-chain, before any transaction', async () => {
    const server = await start();
    await mint(buyer, amount);
    const req = await requestQuote(server);
    const relayerTxs = await txCount(relayer);
    const res = await pay(server, await paymentHeader(req, other));
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: 'invalid_payment', reason: 'bad_buyer_signature' });
    expect(await txCount(relayer)).toBe(relayerTxs);
    expect(await adapterFor(relayer).getEscrow(req.extra.callId)).toBeNull();
  });

  it('refuses a quote this server did not sign (here: a tampered expiry)', async () => {
    const server = await start();
    await mint(buyer, amount);
    const req = await requestQuote(server);
    const tampered = { ...req.extra.quote, expiry: String(BigInt(req.extra.quote.expiry) + 3600n) };
    const res = await pay(server, await paymentHeader(req, buyer, tampered));
    expect(await res.json()).toMatchObject({ error: 'invalid_payment', reason: 'quote_not_issued_here' });
  });

  it('refuses an expired quote', async () => {
    const server = await start();
    await mint(buyer, amount);
    const req = await requestQuote(server);
    const header = await paymentHeader(req);
    await warp(QUOTE_TTL + 1n);
    const res = await pay(server, header);
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ reason: 'quote_expired' });
  });

  it('refuses a buyer without enough test USDC from the simulation, so no transaction is sent', async () => {
    const server = await start();
    const req = await requestQuote(server); // nothing minted
    const relayerTxs = await txCount(relayer);
    const res = await pay(server, await paymentHeader(req));
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: 'invalid_payment' });
    expect(await txCount(relayer)).toBe(relayerTxs);
  });

  it('runs both gates again on the paid retry', async () => {
    const server = await start();
    await mint(buyer, amount);
    const header = await paymentHeader(await requestQuote(server));
    expect((await pay(server, header, { 'cf-ipcountry': 'US', [ATTESTATION_HEADER]: ATTESTATION_TEXT })).status).toBe(
      451,
    );
    expect((await pay(server, header, DE)).status).toBe(403);
    expect(await balanceOf(ctx.escrow)).toBe(0n);
  });

  it("refuses to start with a quote signer that is not the escrow's QUOTE_SIGNER", async () => {
    await expect(start(other)).rejects.toThrow(/QUOTE_SIGNER/);
  });
});

// The demo signing key's limits (decided 6 Dec 2026), through the real server and a real chain. The signers here are
// still anvil's dev accounts; the last test uses a key held by this process, as the demo server does.
describe('x402 escrow-3009 on anvil, behind the signing limits', () => {
  const limits = (dailyCap: bigint): SigningLimits => ({ perQuoteCap: amount, dailyCap });

  it("stops quoting once the day's total is used up (503), and still relays what it quoted", async () => {
    const guard = createSigningGuard({ limits: limits(2n * amount), isPaused: () => false, clock: Date.now });
    const server = await start(quoteSigner, guard);
    await mint(buyer, amount);
    const first = await requestQuote(server);
    await requestQuote(server);

    const third = await askForQuote(server);
    expect(third.status).toBe(503);
    expect(await third.json()).toEqual({ error: 'quote_limit_reached' });

    expect((await pay(server, await paymentHeader(first))).status).toBe(200);
    expect(await balanceOf(ctx.escrow)).toBe(amount);
  });

  it('refuses a quote above the per-quote cap before anything is signed', async () => {
    const guard = createSigningGuard({
      limits: { perQuoteCap: amount - 1n, dailyCap: 25n * amount },
      isPaused: () => false,
      clock: Date.now,
    });
    const res = await askForQuote(await start(quoteSigner, guard));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'quote_limit_reached' });
  });

  it('the pause switch: no quote and no relay while it is on, both again once it is off', async () => {
    let paused = false;
    const guard = createSigningGuard({ limits: limits(25n * amount), isPaused: () => paused, clock: Date.now });
    const server = await start(quoteSigner, guard);
    await mint(buyer, amount);
    const header = await paymentHeader(await requestQuote(server));
    const relayerTxs = await txCount(relayer);

    paused = true;
    const quote = await askForQuote(server);
    expect(quote.status).toBe(503);
    expect(await quote.json()).toEqual({ error: 'quotes_paused' });
    const payment = await pay(server, header);
    expect(payment.status).toBe(503);
    expect(await payment.json()).toEqual({ error: 'quotes_paused', detail: 'nothing was relayed' });
    expect(await txCount(relayer)).toBe(relayerTxs);
    expect(await balanceOf(ctx.escrow)).toBe(0n);
    // The gates and the read-only routes do not depend on the switch.
    expect((await fetch(`${server.url}/notice`, { headers: DE })).status).toBe(200);
    expect((await askForQuote(server)).headers.get('x-notice')).toBe('Not available to US persons.');

    paused = false;
    expect((await pay(server, header)).status).toBe(200);
    expect(await balanceOf(ctx.escrow)).toBe(amount);
    await requestQuote(server);
  });

  it('a key held by the server process signs the quote and relays the deposit, as the demo key does', async () => {
    // Generated here, used on this throwaway chain only, and gone with the test: no key is written anywhere.
    const account = privateKeyToAccount(generatePrivateKey());
    await testClient.setBalance({ address: account.address, value: parseEther('1') });

    // An escrow whose QUOTE_SIGNER is that key (the shared one names anvil's account 2).
    const { bytecode } = artifact('RefundIfWrongEscrow.sol', 'RefundIfWrongEscrow');
    const hash = await wallet(owner).deployContract({
      abi: escrowAbi,
      bytecode,
      args: [ctx.usdc, seller, account.address, owner, [{ feed: feedA, minAnswer: 1n, maxAnswer: 10n ** 14n }]],
    });
    const escrow = (await publicClient.waitForTransactionReceipt({ hash })).contractAddress;
    if (!escrow) throw new Error('the escrow was not deployed');

    const own = createWalletClient({ account, chain: foundry, transport: http(ctx.rpcUrl) });
    const guard = createSigningGuard({ limits: limits(25n * amount), isPaused: () => false, clock: Date.now });
    const server = await startServer(
      { ...config, deployment: { ...config.deployment, escrow, quoteSigner: account.address } },
      { quoteSigner: quoteSignerFromWallet(own, 31337, escrow), relayer: own, guard },
    );
    servers.push(server);

    await mint(buyer, amount);
    const req = await requestQuote(server);
    expect(req.payTo).toBe(escrow.toLowerCase());
    const buyerTxs = await txCount(buyer);
    const res = await pay(server, await paymentHeader(req));
    expect(res.status).toBe(200);
    const { receipt } = (await res.json()) as { receipt: { callId: Hex; txHash: Hex; status: string } };
    expect(receipt).toMatchObject({ callId: req.extra.callId, status: 'Paid' });

    // On-chain: the key sent exactly one transaction (the relay), the buyer none, and the new escrow holds the amount.
    expect(await txCount(account.address)).toBe(1);
    expect(await txCount(buyer)).toBe(buyerTxs);
    expect(await balanceOf(escrow)).toBe(amount);
    expect(await balanceOf(ctx.escrow)).toBe(0n);
    const tx = await publicClient.getTransaction({ hash: receipt.txHash });
    expect(tx.from.toLowerCase()).toBe(account.address.toLowerCase());
    expect(tx.chainId).toBe(31337);
  });

  it('the demo signing key itself refuses this chain: it runs on Base Sepolia (84532) only', async () => {
    const demo = loadDemoSigning({ DEMO_SIGNING_KEY: generatePrivateKey() }, { readText: () => '' });
    if (demo === undefined) throw new Error('expected a demo signing key');
    const before = await publicClient.getBlockNumber();
    await expect(
      demoWallets(demo, config, { isPaused: () => false, clock: Date.now, say: () => undefined }),
    ).rejects.toThrow(
      'Blocked by your rule: the demo signing key runs on Base Sepolia (84532) only, not on chain 31337',
    );
    expect(await publicClient.getBlockNumber()).toBe(before);
  });
});
