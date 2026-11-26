import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  BASE_SEPOLIA_PUBLIC_RPC,
  type Deployment,
  LOCAL_CHAIN_ID,
  createBaseAdapter,
  parseDeployment,
} from '@riw/adapter-base';
import { DISCLAIMER, DOWN, type Hex, UP, requireAddress } from '@riw/core';
import { type Chain, createPublicClient, http } from 'viem';
import { baseSepolia, foundry } from 'viem/chains';
import { type AgentDeps, type SellerReads, revealCall, sealCall, settleCall } from './agent.ts';
import { createFileOpeningStore } from './store.ts';
import { type Strategy, demoStrategy, fixedStrategy } from './strategy.ts';

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

export interface CliDeps {
  readText(path: string): string;
  /** Read-only chain access. The CLI never builds a wallet (live mode is parked). */
  makeChain(deployment: Deployment, rpcUrl: string): { reads: SellerReads; now: () => Promise<bigint> };
}

export const USAGE = `seller-agent <command> <callId> [options]

Testnet demo seller agent. DRY RUN by default: it reads the chain and keeps openings in
<SELLER_STATE_DIR>/dry-run, but sends nothing. It never trades.

Commands:
  seal <callId>     pick the call, store its opening (0600), print the public seal
  reveal <callId>   check the stored opening against the on-chain commitment and reveal it
  settle <callId>   find the round proofs and preview (or send) the settlement
  help              this text

Options:
  --feed <address>        call this allowlisted feed (default: the first one)
  --direction up|down     call this direction (default: demo coin flip from the CSPRNG)
  --live                  parked: refused until demo key delivery is decided

Environment: DEPLOYMENT_FILE (required), RPC_URL, SELLER_STATE_DIR (default .seller).
The opening (feed, direction, salt) is never printed before reveal; the salt never.`;

const CALL_ID = /^0x[0-9a-fA-F]{64}$/;
const COMMANDS = ['seal', 'reveal', 'settle'] as const;

const defaultCliDeps: CliDeps = {
  readText: (path) => readFileSync(path, 'utf8'),
  makeChain(deployment, rpcUrl) {
    const chain: Chain = deployment.chainId === LOCAL_CHAIN_ID ? foundry : baseSepolia;
    const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
    return {
      reads: createBaseAdapter({ publicClient, escrow: deployment.escrow }),
      now: async () => (await publicClient.getBlock({ blockTag: 'latest' })).timestamp,
    };
  },
};

function json(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

class UsageError extends Error {}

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

/** The seller agent's command line. Returns the exit code: 0 done, 1 error, 2 refused (parked live mode). */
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
    if (!COMMANDS.some((c) => c === command)) throw new UsageError(`unknown command "${command}"`);
    if (values.live === true) {
      io.err(
        'live mode is parked: how the seller key is delivered for the demo is an open question. Nothing was read or sent.',
      );
      return 2;
    }
    const callId = positionals[1];
    if (callId === undefined || !CALL_ID.test(callId)) throw new UsageError('expected a call id (0x + 64 hex digits)');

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

    const { reads, now } = deps.makeChain(deployment, rpcUrl);
    const stateDir =
      env.SELLER_STATE_DIR !== undefined && env.SELLER_STATE_DIR !== '' ? env.SELLER_STATE_DIR : '.seller';
    const agent: AgentDeps = { chain: reads, store: createFileOpeningStore(join(stateDir, 'dry-run')), feeds, now };

    const id = callId as Hex;
    const result =
      command === 'seal' && strategy !== undefined
        ? await sealCall(agent, id, strategy)
        : command === 'reveal'
          ? await revealCall(agent, id)
          : await settleCall(agent, id);
    io.out(json(result));
    return 0;
  } catch (error) {
    io.err(`error: ${oneLine(error)}`);
    return 1;
  }
}
