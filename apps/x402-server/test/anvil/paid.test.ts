// The paid x402 flow end to end on a throwaway local anvil chain: the real server on a local socket, real EIP-712
// signatures by anvil's unlocked dev accounts (anvil signs; no key exists anywhere), and the escrow deployed by
// contracts/script/Deploy.s.sol. Test USDC is the test-only mock token.
import { DEFAULT_TERMS, type Hex } from '@riw/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  adapterFor,
  balanceOf,
  buyer,
  ctx,
  mint,
  isolate,
  owner,
  publicClient,
  pusher,
  quoteSigner,
  relayer,
  seller,
  wallet,
  warp,
} from '../../../../packages/adapter-base/test/anvil/harness.ts';
import { ATTESTATION_HEADER, ATTESTATION_TEXT } from '../../src/app.ts';
import type { ServerConfig } from '../../src/config.ts';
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
  geo: { edgeHeader: 'cf-ipcountry', trustedProxies: 0 },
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

async function start(signerAccount: Hex = quoteSigner): Promise<RunningServer> {
  const server = await startServer(config, {
    quoteSigner: quoteSignerFromWallet(wallet(signerAccount), 31337, ctx.escrow),
    relayer: wallet(relayer),
  });
  servers.push(server);
  return server;
}

async function requestQuote(server: RunningServer, who: Hex = buyer): Promise<PaymentRequirements> {
  const res = await fetch(`${server.url}/calls/quote`, {
    method: 'POST',
    headers: { ...ATTESTED, 'content-type': 'application/json' },
    body: JSON.stringify({ buyer: who }),
  });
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
    expect(receipt).toMatchObject({ callId: req.extra.callId, status: 'Paid', buyer: buyer.toLowerCase() });
    expect(JSON.parse(atob(res.headers.get(PAYMENT_RESPONSE_HEADER) ?? ''))).toMatchObject({
      success: true,
      transaction: receipt.txHash,
      network: 'eip155:31337',
    });

    // On-chain: the escrow holds the amount for this call, and the buyer sent no transaction.
    expect(await adapterFor(relayer).readDeposit(receipt.txHash)).toMatchObject({ callId: req.extra.callId, amount });
    expect(await balanceOf(ctx.escrow)).toBe(amount);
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
