// The demo signing key for the x402 server (decided 6 Dec 2026): one throwaway key that signs quotes as the escrow's
// QUOTE_SIGNER and relays the buyers' deposits. It is for the Base Sepolia demo only and holds test ETH for gas only.
// It comes from an environment variable or from a file outside the repository, never from the repository, and it runs
// behind a pause switch and small caps (limits.ts). On any chain but Base Sepolia (84532) it refuses to run.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { BASE_SEPOLIA_CHAIN_ID, quoteTypedData } from '@riw/adapter-base';
import type { Hex } from '@riw/core';
import { type Chain, createPublicClient, createWalletClient, http } from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import type { ServerConfig } from './config.ts';
import {
  DEFAULT_LIMITS,
  RefusedError,
  type SigningGuard,
  type SigningLimits,
  checkChain,
  createSigningGuard,
  formatUsdc,
  parseUsdc,
} from './limits.ts';
import type { ServerWallets } from './server.ts';

/** How the key file is reached. Injected, so tests need no file and no key on disk. */
export interface KeyIo {
  readText(path: string): string;
  /** The file's mode bits (fs.statSync(path).mode). Left out where the system has none (Windows). */
  fileMode?(path: string): number;
  /** The repository's root. A key file inside it is refused, so it cannot be committed by mistake. */
  repoRoot?: string;
}

export interface DemoSigning {
  /** The key lives inside this account's closures. No property holds it, so nothing that prints this prints the key. */
  account: PrivateKeyAccount;
  limits: SigningLimits;
  /** DEMO_PAUSED: the pause switch is on from startup, until a restart without it. */
  startPaused: boolean;
  /** DEMO_PAUSE_FILE: the pause switch is on while this file exists. */
  pauseFile?: string;
}

const KEY = /^(?:0x)?([0-9a-fA-F]{64})$/;
const NOT_REPEATED = 'the value given is not repeated here';

const given = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Reads the key text from the one place it was given in. `name` is the setting to name in an error. */
function keyText(env: Record<string, string | undefined>, io: KeyIo): { text: string; name: string } | undefined {
  const inline = given(env.DEMO_SIGNING_KEY);
  const file = given(env.DEMO_SIGNING_KEY_FILE);
  if (inline !== undefined && file !== undefined) {
    throw new Error('set DEMO_SIGNING_KEY_FILE or DEMO_SIGNING_KEY, not both');
  }
  if (inline !== undefined) return { text: inline, name: 'DEMO_SIGNING_KEY' };
  if (file === undefined) return undefined;

  if (io.repoRoot !== undefined && isInside(io.repoRoot, file)) {
    throw new Error(
      'DEMO_SIGNING_KEY_FILE must name a file outside the repository, so that the key cannot be committed',
    );
  }
  if (io.fileMode !== undefined && (io.fileMode(file) & 0o077) !== 0) {
    throw new Error('DEMO_SIGNING_KEY_FILE can be read by other users of this machine: run chmod 600 on it first');
  }
  return { text: io.readText(file), name: 'the key in DEMO_SIGNING_KEY_FILE' };
}

function account(text: string, name: string): PrivateKeyAccount {
  const match = KEY.exec(text.trim());
  if (match === null) throw new Error(`${name} must be 64 hex digits, with or without 0x (${NOT_REPEATED})`);
  try {
    return privateKeyToAccount(`0x${match[1] ?? ''}`);
  } catch {
    // The library's own error is dropped on purpose: nothing about the value may travel in a message or a cause.
    throw new Error(`${name} is not a valid private key (${NOT_REPEATED})`);
  }
}

/** A cap from the settings. It can lower the default, never raise it or switch it off. */
function cap(value: string | undefined, name: string, fallback: bigint): bigint {
  const text = given(value);
  if (text === undefined) return fallback;
  const units = parseUsdc(text, name);
  if (units <= 0n || units > fallback) {
    throw new Error(`${name} must be above 0 and at most ${formatUsdc(fallback)} test USDC: it can only lower the cap`);
  }
  return units;
}

function startPaused(value: string | undefined): boolean {
  const text = (value ?? '').toLowerCase();
  if (text === '' || text === '0' || text === 'false') return false;
  if (text === '1' || text === 'true') return true;
  throw new Error('DEMO_PAUSED must be 1 or true (start paused), or 0, false or unset');
}

/**
 * Loads the demo signing key and its limits from the settings. Without DEMO_SIGNING_KEY_FILE and DEMO_SIGNING_KEY it
 * loads nothing: the server then holds no key, and quotes answer 503.
 */
export function loadDemoSigning(env: Record<string, string | undefined>, io: KeyIo): DemoSigning | undefined {
  const key = keyText(env, io);
  if (key === undefined) return undefined;
  const pauseFile = given(env.DEMO_PAUSE_FILE);
  return {
    account: account(key.text, key.name),
    limits: {
      perQuoteCap: cap(env.DEMO_PER_QUOTE_CAP, 'DEMO_PER_QUOTE_CAP', DEFAULT_LIMITS.perQuoteCap),
      dailyCap: cap(env.DEMO_DAILY_CAP, 'DEMO_DAILY_CAP', DEFAULT_LIMITS.dailyCap),
    },
    startPaused: startPaused(env.DEMO_PAUSED),
    ...(pauseFile === undefined ? {} : { pauseFile }),
  };
}

/**
 * The pause switch, as a function that is asked before every signature and every relay. It is on when the key started
 * paused, and while the pause file exists. A pause file that cannot be looked at counts as on: only "no such file"
 * means off.
 */
export function pauseSwitch(
  demo: Pick<DemoSigning, 'startPaused' | 'pauseFile'>,
  stat: (path: string) => unknown,
): () => boolean {
  const { pauseFile } = demo;
  if (demo.startPaused) return () => true;
  if (pauseFile === undefined) return () => false;
  return () => {
    try {
      stat(pauseFile);
      return true;
    } catch (error) {
      return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
    }
  };
}

/** What the operator is told at startup about the key: its address, its chain, its limits and its pause switch. */
export function demoLines(demo: DemoSigning): string[] {
  const { perQuoteCap, dailyCap } = demo.limits;
  const pause = demo.startPaused
    ? 'on since startup (DEMO_PAUSED): restart without it to sign and relay'
    : demo.pauseFile === undefined
      ? 'no pause file is set (DEMO_PAUSE_FILE), so the only way to pause is to stop the server'
      : 'create the file that DEMO_PAUSE_FILE names to pause, and remove it to carry on';
  return [
    `demo signing key: ${demo.account.address} signs quotes and relays deposits, on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}) only`,
    `demo signing key limits: ${formatUsdc(perQuoteCap)} test USDC per quote, ${formatUsdc(dailyCap)} test USDC per UTC day (counted in memory: a restart starts the count again)`,
    `demo signing key pause switch: ${pause}`,
  ];
}

export interface DemoWalletDeps {
  /** The pause switch (pauseSwitch above). */
  isPaused: () => boolean;
  /** Milliseconds since the epoch (Date.now), for the UTC day of the daily cap. */
  clock: () => number;
  /** The operator's console. It gets the text of a check once, each time the answer changes, and nothing else. */
  say: (line: string) => void;
}

/**
 * Turns the demo signing key into what the server needs: the quote signer, the relayer and the guard that holds both
 * to the limits. It refuses a deployment that is not on Base Sepolia, and an RPC that answers for another chain,
 * before the key is used for anything.
 */
export async function demoWallets(
  demo: DemoSigning,
  config: ServerConfig,
  deps: DemoWalletDeps,
): Promise<ServerWallets & { guard: SigningGuard }> {
  const declared = checkChain(config.deployment.chainId);
  if (declared.verdict !== 'allowed') throw new RefusedError(declared);

  const chain: Chain = baseSepolia;
  let answered: number;
  try {
    answered = await createPublicClient({ chain, transport: http(config.rpcUrl) }).getChainId();
  } catch {
    // Not the library's error: its message carries the RPC URL, which can hold an API key.
    throw new Error('the RPC did not give its chain id, so the demo signing key is not used');
  }
  const actual = checkChain(answered);
  if (actual.verdict !== 'allowed') throw new RefusedError(actual);

  const escrow: Hex = config.deployment.escrow;
  return {
    quoteSigner: {
      address: demo.account.address,
      // The chain id in the signed domain is the constant, not a setting: a quote from this key is a Base Sepolia quote.
      sign: (quote) => demo.account.signTypedData(quoteTypedData(BASE_SEPOLIA_CHAIN_ID, escrow, quote)),
    },
    relayer: createWalletClient({ account: demo.account, chain, transport: http(config.rpcUrl) }),
    guard: createSigningGuard({
      limits: demo.limits,
      isPaused: deps.isPaused,
      clock: deps.clock,
      onChange: (check) => {
        deps.say(check.text);
      },
    }),
  };
}
