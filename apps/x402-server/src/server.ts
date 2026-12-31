import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { LOCAL_CHAIN_ID, caip2, createBaseAdapter, escrowAbi, quoteTypedData } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, newStockQuoteId } from '@riw/core';
import { type Account, type Chain, type Transport, type WalletClient, createPublicClient, http } from 'viem';
import { baseSepolia, foundry } from 'viem/chains';
import { createApp, markForRecording } from './app.ts';
import type { ServerConfig } from './config.ts';
import { parseCountryCsv } from './geo/dbip.ts';
import { createCountryResolver } from './geo/resolve.ts';
import { RefusedError, type SigningGuard } from './limits.ts';
import { checkPageNotice, noticeGuard } from './noticeCheck.ts';
import { type PaidFlow, type QuoteSigner, createPaidFlow } from './paid.ts';
import { type Fetch, createReferenceService } from './reference/service.ts';

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/**
 * What the paid flow needs. The server never creates these itself: whoever starts it decides how the keys are held.
 * `pnpm start` passes the demo signing key's wallets when one is configured (demoKey.ts, Base Sepolia only);
 * otherwise it passes none, so the running server holds no key and quotes answer 503.
 */
export interface ServerWallets {
  /** Signs quotes; must be the escrow's QUOTE_SIGNER (checked at startup). */
  quoteSigner: QuoteSigner;
  /** Sends the relayed deposits and pays their gas. */
  relayer: WalletClient<Transport, Chain, Account>;
  /** The pause switch and the caps on those two keys (limits.ts). */
  guard?: SigningGuard;
}

/** How the reference data (R2) is read: the global fetch and clock unless a test passes recorded sources. */
export interface ServerOptions {
  fetch?: Fetch;
  now?: () => number;
  /** How long each request to a source may take (default SOURCE_TIMEOUT_MS). Tests set a short one. */
  timeoutMs?: number;
}

/** Quote seconds: a quote and the buyer's authorization stay valid this long. */
export const QUOTE_TTL = 300n;

/**
 * R3: each request to a source gives up after this long: the Base Sepolia RPC (asked once more, then 502), the
 * Tokenized Stocks API and the Base mainnet RPC (the reference data then falls back to its cache).
 */
export const SOURCE_TIMEOUT_MS = 5_000;
/** One more try for a Base Sepolia RPC request that failed or timed out; then the route answers 502. */
const RPC_RETRIES = 1;

/** A QuoteSigner backed by a viem wallet client (in tests: an anvil dev account; anvil signs, no key involved). */
export function quoteSignerFromWallet(
  wallet: WalletClient<Transport, Chain, Account>,
  chainId: number,
  escrow: Hex,
): QuoteSigner {
  return {
    address: wallet.account.address,
    sign: (quote) => wallet.signTypedData({ account: wallet.account, ...quoteTypedData(chainId, escrow, quote) }),
  };
}

/** The page shell, or undefined when the directory has none yet (before `pnpm build:web`: the page answers 404). */
function readShell(webDir: string): string | undefined {
  try {
    return readFileSync(join(webDir, 'index.html'), 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Starts the HTTP server. Without `wallets`, the chain client is read-only and the server holds no key. The reference
 * data (R2) gets no wallet in any case: only its settings, a fetch and a clock.
 */
export async function startServer(
  config: ServerConfig,
  wallets?: ServerWallets,
  options: ServerOptions = {},
): Promise<RunningServer> {
  // The no-US notice check on the page, before anything else: a page shell that does not show the notice and the
  // disclaimer is not served, so the server does not start with one. (The route checks again on every request.)
  const shell = config.webDir === undefined ? undefined : readShell(config.webDir);
  if (shell !== undefined) {
    const check = checkPageNotice(shell);
    if (check.verdict !== 'allowed') throw new RefusedError(check);
    // Recording mode (28 Dec 2026): the page must take the mark that hides the stock symbols.
    if (config.recording === true && markForRecording(shell) === null) {
      throw new Error(
        'RECORDING=on: the page has no single <div id="app"> to mark, so it would show stock symbols; not started',
      );
    }
  }

  const { geo } = config;
  const resolveCountry = createCountryResolver(
    geo.source === 'ip-database'
      ? { db: parseCountryCsv(readFileSync(geo.dbPath, 'utf8')), trustedProxies: geo.trustedProxies }
      : { edgeHeader: geo.edgeHeader, trustedProxies: geo.trustedProxies },
  );

  const chain: Chain = config.deployment.chainId === LOCAL_CHAIN_ID ? foundry : baseSepolia;
  const escrow = config.deployment.escrow;
  const timeoutMs = options.timeoutMs ?? SOURCE_TIMEOUT_MS;
  const transport = http(config.rpcUrl, { timeout: timeoutMs, retryCount: RPC_RETRIES });
  const publicClient = createPublicClient({ chain, transport });
  const adapter = createBaseAdapter({
    publicClient,
    escrow,
    ...(wallets === undefined ? {} : { walletClient: wallets.relayer }),
  });

  let paid: PaidFlow | undefined;
  if (wallets !== undefined) {
    const [quoteSigner, usdc] = await Promise.all([
      publicClient.readContract({ address: escrow, abi: escrowAbi, functionName: 'QUOTE_SIGNER' }),
      publicClient.readContract({ address: escrow, abi: escrowAbi, functionName: 'USDC' }),
    ]);
    if (quoteSigner.toLowerCase() !== wallets.quoteSigner.address.toLowerCase()) {
      throw new Error("the quote signer is not the escrow's QUOTE_SIGNER: its quotes would be rejected");
    }
    paid = createPaidFlow({
      adapter,
      usdc: usdc.toLowerCase() as Hex,
      terms: DEFAULT_TERMS,
      quoteTtl: QUOTE_TTL,
      signer: wallets.quoteSigner,
      now: async () => (await publicClient.getBlock({ blockTag: 'latest' })).timestamp,
      newQuoteId: newStockQuoteId,
      ...(wallets.guard === undefined ? {} : { guard: wallets.guard }),
    });
  }

  const settings = config.reference;
  const reference =
    settings === undefined
      ? undefined
      : createReferenceService({
          stocks: settings.stocks,
          rpcUrl: settings.rpcUrl,
          fetch: options.fetch ?? fetch,
          now: options.now ?? Date.now,
          timeoutMs,
        });

  const app = createApp({
    resolveCountry,
    status: adapter,
    chain: caip2(chain.id),
    ...(paid === undefined ? {} : { paid }),
    ...(config.webDir === undefined ? {} : { webDir: config.webDir }),
    ...(reference === undefined ? {} : { reference }),
    ...(config.recording === true ? { recording: true } : {}),
  });

  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    // A port that is taken is one clear line for the operator, not an unhandled error that stops the process.
    const refuse = (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`${config.host}:${config.port} is in use: stop the other server or set PORT`)
          : error,
      );
    };
    // noticeGuard: no answer of the app leaves this server without the no-US notice and the disclaimer.
    const s = serve({ fetch: noticeGuard(app.fetch), hostname: config.host, port: config.port }, () => {
      s.off('error', refuse);
      resolve(s);
    });
    s.once('error', refuse);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${config.host}:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
