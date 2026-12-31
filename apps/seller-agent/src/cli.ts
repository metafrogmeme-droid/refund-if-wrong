import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_PUBLIC_RPC,
  type Deployment,
  LOCAL_CHAIN_ID,
  createBaseAdapter,
  parseDeployment,
} from '@riw/adapter-base';
import { DISCLAIMER, DOWN, type Hex, UP, requireAddress } from '@riw/core';
import { type Chain, createPublicClient, createWalletClient, http } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { baseSepolia, foundry } from 'viem/chains';
import { type AgentDeps, type SellerReads, type SellerWrites, revealCall, sealCall, settleCall } from './agent.ts';
import { loadSellerKey } from './sellerKey.ts';
import { createFileOpeningStore } from './store.ts';
import { type Strategy, demoStrategy, fixedStrategy } from './strategy.ts';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

/** How the agent reaches the chain. */
export interface ChainAccess {
  reads: SellerReads;
  /** Only with the seller key (live mode). Absent: read-only, and nothing can be sent. */
  writes?: SellerWrites;
  /** The chain's time (latest block): the escrow's deadlines use block.timestamp. */
  now: () => Promise<bigint>;
}

export interface CliDeps {
  /** Reads the deployment file, and the key file in live mode. */
  readText(path: string): string;
  /** Chain access: read-only without an account; with the seller's account (live mode only) it can also send. */
  makeChain(deployment: Deployment, rpcUrl: string, account?: PrivateKeyAccount): ChainAccess;
  /** Asks the RPC endpoint which chain it serves. Live mode asks before the seller key is used, and stops without it. */
  rpcChainId?(rpcUrl: string): Promise<number>;
  /** The key file's mode bits (fs.statSync(path).mode). Left out where the system has none (Windows). */
  fileMode?(path: string): number;
  /** The repository's root: the default state directory is its .seller/, and a key file inside it is refused. */
  repoRoot?: string;
}

export const USAGE = `seller-agent <command> [callId] --quote-id <quoteId> [options]

Testnet demo seller agent. DRY RUN by default: it reads the chain and keeps openings in
<SELLER_STATE_DIR>/dry-run, but sends nothing. It never trades.

Commands:
  seal <callId>     pick the call, store its opening (0600), print the public seal
  reveal <callId>   check the stored opening against the on-chain commitment and reveal it
  settle <callId>   find the round proofs and preview (or send) the settlement
                    Each needs --quote-id: the call's quote id, on its receipt. It carries the stock the call is
                    tagged with (reference data only; the call settles on the MOCK FEED), and is checked against the
                    call id and the call's buyer before anything else.
  address           print the seller key's address (to fund it with test ETH); reads no chain
  help              this text

Options:
  --quote-id <quoteId>    the call's quote id from its receipt (0x + 64 hex digits); required for seal, reveal, settle
  --feed <address>        call this allowlisted feed (default: the first one)
  --direction up|down     call this direction (default: demo coin flip from the CSPRNG)
  --live                  send the step on Base Sepolia (84532) with the seller key; off by default

Environment: DEPLOYMENT_FILE (required), RPC_URL, SELLER_STATE_DIR (default: .seller at the repository root).
RECORDING=on: the output leaves the stock out, for the public video (off by default).
Live mode only: SELLER_KEY_FILE, a key file outside the repository that only its owner can read (chmod 600),
holding the key of the escrow's seller. SELLER_KEY is refused. Live openings are kept in <SELLER_STATE_DIR>/openings.
The opening (feed, direction, salt) is never printed before reveal; the salt never; the key never.`;

const CALL_ID = /^0x[0-9a-fA-F]{64}$/;
const COMMANDS = ['seal', 'reveal', 'settle'] as const;

/** A rule said no: exit 2, and the message says so in the check wording ("Blocked by your rule: ..."). */
class BlockedError extends Error {}

const offBaseSepolia = (chainId: number) =>
  new BlockedError(
    `Blocked by your rule: live mode runs on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}) only, not on chain ${chainId}. Nothing was sent.`,
  );

export const defaultCliDeps = {
  readText: (path: string) => readFileSync(path, 'utf8'),
  makeChain(deployment: Deployment, rpcUrl: string, account?: PrivateKeyAccount): ChainAccess {
    // A wallet is built for Base Sepolia only, whatever calls this: runCli has checked the chain twice by then.
    if (account !== undefined && deployment.chainId !== BASE_SEPOLIA_CHAIN_ID) throw offBaseSepolia(deployment.chainId);
    const chain: Chain = deployment.chainId === LOCAL_CHAIN_ID ? foundry : baseSepolia;
    const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
    const now = async () => (await publicClient.getBlock({ blockTag: 'latest' })).timestamp;
    if (account === undefined) return { reads: createBaseAdapter({ publicClient, escrow: deployment.escrow }), now };
    // The adapter checks the RPC's chain again before its first write, and simulates every write before sending it.
    const walletClient = createWalletClient({ account, chain, transport: http(rpcUrl) });
    const adapter = createBaseAdapter({ publicClient, walletClient, escrow: deployment.escrow });
    return { reads: adapter, writes: adapter, now };
  },
  rpcChainId: (rpcUrl: string) => createPublicClient({ transport: http(rpcUrl) }).getChainId(),
} satisfies CliDeps;

function json(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

class UsageError extends Error {}

/**
 * Recording mode (decided on 28 Dec 2026: the public video names no real ticker, and scenes 8 to 10 show this output).
 * RECORDING=on leaves the stock out of the printed result; the call is still checked against its quote id.
 */
function recordingMode(env: Record<string, string | undefined>): boolean {
  const value = (env.RECORDING ?? '').trim().toLowerCase();
  if (value !== '' && value !== 'on' && value !== 'off')
    throw new UsageError('RECORDING must be on or off (unset: off)');
  return value === 'on';
}

function withoutStock(result: object): object {
  return Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'stock'));
}

/**
 * One line, without request details: viem's full messages can include the RPC URL, which may carry an API key, so
 * only the short message is printed.
 */
function oneLine(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const short = (error as { shortMessage?: unknown }).shortMessage;
  const text = typeof short === 'string' ? short : error.message;
  return text.split('\n')[0] ?? text;
}

const given = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

/**
 * Live mode's checks, before the seller key is used for anything: the deployment is on Base Sepolia, the key is set
 * and is the escrow's seller, and the RPC answers for Base Sepolia. Another chain is blocked, whatever the files say.
 */
async function liveAccount(
  deployment: Deployment,
  rpcUrl: string,
  env: Record<string, string | undefined>,
  deps: CliDeps,
): Promise<PrivateKeyAccount> {
  if (deployment.chainId !== BASE_SEPOLIA_CHAIN_ID) throw offBaseSepolia(deployment.chainId);
  const account = loadSellerKey(env, deps);
  if (account === undefined) {
    throw new Error('live mode needs the seller key: set SELLER_KEY_FILE (docs/DEPLOY.md step 1). Nothing was sent.');
  }
  if (account.address.toLowerCase() !== deployment.seller.toLowerCase()) {
    throw new Error(
      `the seller key's address ${account.address} is not the escrow's seller in the deployment file. Nothing was sent.`,
    );
  }
  let answered: number;
  try {
    if (deps.rpcChainId === undefined) throw new Error('no chain id check');
    answered = await deps.rpcChainId(rpcUrl);
  } catch {
    // Not the library's error: its message carries the RPC URL, which can hold an API key.
    throw new Error('the RPC did not give its chain id, so the seller key is not used. Nothing was sent.');
  }
  if (answered !== BASE_SEPOLIA_CHAIN_ID) throw offBaseSepolia(answered);
  return account;
}

function strategyFrom(feed: string | undefined, direction: string | undefined, feeds: readonly Hex[]): Strategy {
  if (direction !== undefined && direction !== 'up' && direction !== 'down') {
    throw new UsageError('--direction must be up or down');
  }
  if (feed === undefined && direction === undefined) return demoStrategy();
  let chosenFeed: Hex | undefined;
  try {
    chosenFeed = feed === undefined ? feeds[0] : requireAddress(feed, 'feed');
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : 'bad --feed');
  }
  if (chosenFeed === undefined) throw new UsageError('no feed configured');
  const demo = demoStrategy();
  return (input) => {
    const dir = direction === undefined ? demo(input).direction : direction === 'up' ? UP : DOWN;
    return fixedStrategy({ feed: chosenFeed, direction: dir })(input);
  };
}

/**
 * The seller agent's command line. Returns the exit code: 0 done, 1 error, 2 blocked by a rule. Without --live it is a
 * dry run: nothing is sent, and the seller key is not even read.
 */
export async function runCli(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CliIo,
  deps: CliDeps = defaultCliDeps,
): Promise<number> {
  io.err(DISCLAIMER);
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        live: { type: 'boolean' },
        'quote-id': { type: 'string' },
        feed: { type: 'string' },
        direction: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const command = positionals[0];
    if (command === undefined || command === 'help' || values.help === true) {
      io.out(USAGE);
      return 0;
    }
    const recording = recordingMode(env);
    if (command === 'address') {
      const account = loadSellerKey(env, deps);
      if (account === undefined) throw new Error('no seller key: set SELLER_KEY_FILE first (docs/DEPLOY.md step 1)');
      io.out(account.address);
      return 0;
    }
    if (!COMMANDS.some((c) => c === command)) throw new UsageError(`unknown command "${command}"`);
    const callId = positionals[1];
    if (callId === undefined || !CALL_ID.test(callId)) throw new UsageError('expected a call id (0x + 64 hex digits)');
    const quoteId = values['quote-id'];
    if (quoteId === undefined || !CALL_ID.test(quoteId)) {
      throw new UsageError("expected --quote-id <quoteId>: the quote id on the call's receipt (0x + 64 hex digits)");
    }

    const deploymentFile = env.DEPLOYMENT_FILE;
    if (deploymentFile === undefined || deploymentFile === '') {
      throw new UsageError('DEPLOYMENT_FILE is required (see docs/DEPLOY.md)');
    }
    const deployment = parseDeployment(deps.readText(deploymentFile));
    const feeds = deployment.feeds.map((f) => f.address);
    const strategy = command === 'seal' ? strategyFrom(values.feed, values.direction, feeds) : undefined;
    const rpcUrl =
      env.RPC_URL !== undefined && env.RPC_URL !== ''
        ? env.RPC_URL
        : deployment.chainId === LOCAL_CHAIN_ID
          ? 'http://127.0.0.1:8545'
          : BASE_SEPOLIA_PUBLIC_RPC;

    let account: PrivateKeyAccount | undefined;
    if (values.live === true) {
      account = await liveAccount(deployment, rpcUrl, env, deps);
      io.err(`live mode: the seller key ${account.address} sends this step on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID})`);
    }
    const { reads, writes, now } = deps.makeChain(deployment, rpcUrl, account);
    // A live step never runs as a dry run, and a dry run never sends.
    if (account !== undefined && writes === undefined) throw new Error('live mode: the chain access has no wallet');
    const stateDir =
      given(env.SELLER_STATE_DIR) ?? (deps.repoRoot === undefined ? '.seller' : join(deps.repoRoot, '.seller'));
    const store = createFileOpeningStore(join(stateDir, account === undefined ? 'dry-run' : 'openings'));
    const agent: AgentDeps = {
      chain: reads,
      ...(account === undefined || writes === undefined ? {} : { writes }),
      store,
      feeds,
      now,
    };

    const id = callId as Hex;
    const quote = quoteId as Hex;
    const result =
      command === 'seal' && strategy !== undefined
        ? await sealCall(agent, id, strategy, quote)
        : command === 'reveal'
          ? await revealCall(agent, id, quote)
          : await settleCall(agent, id, quote);
    io.out(json(recording ? withoutStock(result) : result));
    return 0;
  } catch (error) {
    if (error instanceof BlockedError) {
      io.err(error.message);
      return 2;
    }
    io.err(`error: ${oneLine(error)}`);
    return 1;
  }
}
