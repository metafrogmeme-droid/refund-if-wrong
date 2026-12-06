// The demo signing key for the x402 server (decided 6 Dec 2026): loaded from an environment variable or a file path
// only, Base Sepolia only, behind a pause switch and small caps. Every key in these tests is generated when the test
// runs and thrown away with it: no key is written in this repository.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { QuoteMessage } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, ONE_USDC } from '@riw/core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.ts';
import { type DemoSigning, type KeyIo, demoLines, demoWallets, loadDemoSigning, pauseSwitch } from '../src/demoKey.ts';
import { ALLOWED, DEFAULT_LIMITS, RefusedError } from '../src/limits.ts';
import { viemSignatureChecks } from '../src/paid.ts';
import { type FakeRpc, fakeRpc } from './fixtures/rpc.ts';

const KEY = generatePrivateKey();
const KEY_HEX = KEY.slice(2);
const ADDRESS = privateKeyToAccount(KEY).address;

const A = (n: number): Hex => `0x${n.toString(16).padStart(40, '0')}`;
const ESCROW = A(0xe5);
const KEY_FILE = '/home/operator/riw-keys/x402-demo.key';

function io(files: Record<string, string> = {}, extra: Partial<KeyIo> = {}): KeyIo {
  return {
    readText: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    ...extra,
  };
}

function load(env: Record<string, string> = {}, keyIo: KeyIo = io()): DemoSigning {
  const demo = loadDemoSigning({ DEMO_SIGNING_KEY: KEY, ...env }, keyIo);
  if (demo === undefined) throw new Error('expected a demo signing key');
  return demo;
}

/** The error a refused setting gives. */
function refusal(env: Record<string, string>, keyIo: KeyIo = io()): Error {
  try {
    loadDemoSigning(env, keyIo);
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected a refusal');
}

describe('loadDemoSigning: no key', () => {
  it('loads nothing unless a key is configured: the server then holds no key, and quotes answer 503', () => {
    expect(loadDemoSigning({}, io())).toBeUndefined();
    expect(loadDemoSigning({ DEMO_SIGNING_KEY: '', DEMO_SIGNING_KEY_FILE: '' }, io())).toBeUndefined();
    expect(loadDemoSigning({ DEMO_PAUSED: '1', DEMO_DAILY_CAP: '5' }, io())).toBeUndefined();
  });
});

describe('loadDemoSigning: the key', () => {
  it.each([
    ['as written by the generator', KEY],
    ['without 0x', KEY_HEX],
    ['in upper case', `0x${KEY_HEX.toUpperCase()}`],
    ['with spaces and a line break around it', `  ${KEY}\n`],
  ])('reads it from the environment variable DEMO_SIGNING_KEY (%s)', (_name, value) => {
    expect(loadDemoSigning({ DEMO_SIGNING_KEY: value }, io())?.account.address).toBe(ADDRESS);
  });

  it('reads it from the file that DEMO_SIGNING_KEY_FILE names', () => {
    const demo = loadDemoSigning({ DEMO_SIGNING_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: `${KEY_HEX}\n` }));
    expect(demo?.account.address).toBe(ADDRESS);
  });

  it('refuses a key given both ways at once', () => {
    const error = refusal({ DEMO_SIGNING_KEY: KEY, DEMO_SIGNING_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: KEY }));
    expect(error.message).toMatch(/not both/);
  });

  it.each([
    ['one digit short', KEY.slice(0, -1)],
    ['one digit long', `${KEY}0`],
    ['with a digit that is not hex', `${KEY.slice(0, -1)}g`],
    ['two keys', `${KEY} ${KEY}`],
    ['an empty 0x', '0x'],
    ['zero, which is no key', '00'.repeat(32)],
    ['above the curve order, which is no key', 'ff'.repeat(32)],
  ])('refuses a malformed key (%s), and does not repeat it', (_name, value) => {
    // What must not come back in the message: the start of what was given (or of the real key, for short values).
    const given = value.trim().replace(/^0x/, '');
    const needle = given.length >= 12 ? given.slice(0, 12) : KEY_HEX.slice(0, 12);
    for (const error of [
      refusal({ DEMO_SIGNING_KEY: value }),
      refusal({ DEMO_SIGNING_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: value })),
    ]) {
      expect(error.message).toMatch(/DEMO_SIGNING_KEY/);
      expect(error.message).toMatch(/64 hex digits|not a valid/);
      expect(error.message).not.toContain(needle);
      expect(error.message).not.toContain(KEY_HEX.slice(0, 12));
      expect(error.cause).toBeUndefined();
    }
  });

  it('reports a key file that cannot be read', () => {
    expect(refusal({ DEMO_SIGNING_KEY_FILE: '/home/operator/missing.key' }).message).toMatch(/ENOENT/);
  });

  it('keeps the key inside the account: nothing that could be printed holds it', () => {
    const demo = load({ DEMO_PAUSE_FILE: '/home/operator/riw-keys/PAUSE' });
    expect(inspect(demo, { depth: 10, showHidden: true })).not.toContain(KEY_HEX);
    expect(demoLines(demo).join('\n')).not.toContain(KEY_HEX);
  });
});

describe('loadDemoSigning: the key file', () => {
  const fromFile = (path: string, extra: Partial<KeyIo>) =>
    loadDemoSigning({ DEMO_SIGNING_KEY_FILE: path }, io({ [path]: KEY }, extra));

  it.each([0o644, 0o640, 0o604, 0o660, 0o666, 0o100644])('refuses a file others can read (mode %o)', (mode) => {
    expect(() => fromFile(KEY_FILE, { fileMode: () => mode })).toThrow(/chmod 600/);
  });

  it.each([0o600, 0o400, 0o100600])('accepts a file only its owner can read (mode %o)', (mode) => {
    expect(fromFile(KEY_FILE, { fileMode: () => mode })?.account.address).toBe(ADDRESS);
  });

  it('does not check the mode where the system has none', () => {
    expect(fromFile(KEY_FILE, {})?.account.address).toBe(ADDRESS);
  });

  it.each(['/work/repo/demo.key', '/work/repo/apps/x402-server/demo.key', '/work/elsewhere/../repo/keys/demo.key'])(
    'refuses a file inside the repository (%s), so it cannot be committed by mistake',
    (path) => {
      expect(() => fromFile(path, { repoRoot: '/work/repo' })).toThrow(/outside the repository/);
    },
  );

  it('refuses a relative path that lands inside the repository', () => {
    expect(() => fromFile('demo.key', { repoRoot: process.cwd() })).toThrow(/outside the repository/);
  });

  it.each([KEY_FILE, '/work/repo-keys/demo.key', '/work/demo.key'])('accepts a file outside it (%s)', (path) => {
    expect(fromFile(path, { repoRoot: '/work/repo' })?.account.address).toBe(ADDRESS);
  });

  it('the repository ignores key files and env files, should one land in it anyway', () => {
    const ignored = readFileSync(new URL('../../../.gitignore', import.meta.url), 'utf8').split('\n');
    for (const pattern of ['*.key', 'keys/', '.env', '.env.*']) expect(ignored).toContain(pattern);
  });
});

describe('loadDemoSigning: the limits', () => {
  it('uses the small defaults: 1.00 test USDC per quote and 25.00 test USDC per UTC day', () => {
    expect(load().limits).toEqual(DEFAULT_LIMITS);
    expect(load({ DEMO_PER_QUOTE_CAP: '', DEMO_DAILY_CAP: '' }).limits).toEqual(DEFAULT_LIMITS);
  });

  it('lets the settings lower them', () => {
    expect(load({ DEMO_PER_QUOTE_CAP: '0.5', DEMO_DAILY_CAP: '5' }).limits).toEqual({
      perQuoteCap: 500_000n,
      dailyCap: 5_000_000n,
    });
    expect(load({ DEMO_PER_QUOTE_CAP: '1', DEMO_DAILY_CAP: '25.00' }).limits).toEqual(DEFAULT_LIMITS);
  });

  it.each([
    [{ DEMO_PER_QUOTE_CAP: '1.01' }, /DEMO_PER_QUOTE_CAP/],
    [{ DEMO_PER_QUOTE_CAP: '100' }, /DEMO_PER_QUOTE_CAP/],
    [{ DEMO_DAILY_CAP: '25.000001' }, /DEMO_DAILY_CAP/],
    [{ DEMO_DAILY_CAP: '1000' }, /DEMO_DAILY_CAP/],
    [{ DEMO_PER_QUOTE_CAP: '0' }, /DEMO_PER_QUOTE_CAP/],
    [{ DEMO_DAILY_CAP: '0' }, /DEMO_DAILY_CAP/],
    [{ DEMO_PER_QUOTE_CAP: '-1' }, /DEMO_PER_QUOTE_CAP/],
    [{ DEMO_DAILY_CAP: 'unlimited' }, /DEMO_DAILY_CAP/],
    [{ DEMO_DAILY_CAP: '1e3' }, /DEMO_DAILY_CAP/],
  ])('refuses %j: a cap can be lowered, never raised or switched off', (env, error) => {
    expect(() => load(env)).toThrow(error);
  });
});

describe('loadDemoSigning: the pause switch', () => {
  it.each([
    [{}, false],
    [{ DEMO_PAUSED: '' }, false],
    [{ DEMO_PAUSED: '0' }, false],
    [{ DEMO_PAUSED: 'false' }, false],
    [{ DEMO_PAUSED: '1' }, true],
    [{ DEMO_PAUSED: 'true' }, true],
    [{ DEMO_PAUSED: 'TRUE' }, true],
  ])('DEMO_PAUSED %j starts paused: %j', (env, paused) => {
    expect(load(env).startPaused).toBe(paused);
  });

  it('refuses a DEMO_PAUSED it cannot read, instead of guessing', () => {
    expect(() => load({ DEMO_PAUSED: 'maybe' })).toThrow(/DEMO_PAUSED/);
  });

  it('takes the pause file from DEMO_PAUSE_FILE', () => {
    expect(load({ DEMO_PAUSE_FILE: '/home/operator/riw-keys/PAUSE' }).pauseFile).toBe('/home/operator/riw-keys/PAUSE');
    expect(load()).not.toHaveProperty('pauseFile');
  });
});

describe('pauseSwitch', () => {
  it('is on while the pause file exists, and is looked at every time', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'riw-pause-')), 'PAUSE');
    const paused = pauseSwitch({ startPaused: false, pauseFile: file }, statSync);
    expect(paused()).toBe(false);
    writeFileSync(file, '');
    expect(paused()).toBe(true);
    rmSync(file);
    expect(paused()).toBe(false);
  });

  it('stays on when DEMO_PAUSED started it paused, with or without a pause file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'riw-pause-')), 'PAUSE');
    expect(pauseSwitch({ startPaused: true, pauseFile: file }, statSync)()).toBe(true);
    expect(pauseSwitch({ startPaused: true }, statSync)()).toBe(true);
  });

  it('is off without DEMO_PAUSED and without a pause file', () => {
    expect(pauseSwitch({ startPaused: false }, statSync)()).toBe(false);
  });

  it('counts as on when the pause file cannot be looked at: only "no such file" means off', () => {
    const denied = () => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    };
    expect(pauseSwitch({ startPaused: false, pauseFile: '/root/PAUSE' }, denied)()).toBe(true);
    const odd = () => {
      throw new Error('no code at all');
    };
    expect(pauseSwitch({ startPaused: false, pauseFile: '/root/PAUSE' }, odd)()).toBe(true);
  });
});

describe('demoLines', () => {
  it('tells the operator the address, the chain, the limits and the pause switch', () => {
    const lines = demoLines(load({ DEMO_PAUSE_FILE: '/home/operator/riw-keys/PAUSE', DEMO_DAILY_CAP: '5' })).join('\n');
    expect(lines).toContain(ADDRESS);
    expect(lines).toContain('Base Sepolia (84532) only');
    expect(lines).toContain('1.00 test USDC per quote');
    expect(lines).toContain('5.00 test USDC per UTC day');
    expect(lines).toContain('DEMO_PAUSE_FILE');
    expect(lines).not.toMatch(/\bsafe|scam/i);
  });

  it('says so when there is no pause file, and when the key starts paused', () => {
    expect(demoLines(load()).join('\n')).toMatch(/no pause file/);
    expect(demoLines(load({ DEMO_PAUSED: '1' })).join('\n')).toMatch(/DEMO_PAUSED/);
  });
});

describe('demoWallets', () => {
  const NOON = 20_000 * 86_400_000 + 43_200_000;

  let rpcs: FakeRpc[] = [];
  afterEach(async () => {
    await Promise.all(rpcs.map((rpc) => rpc.close()));
    rpcs = [];
  });
  async function rpcFor(chainId: number): Promise<FakeRpc> {
    const rpc = await fakeRpc(chainId, { quoteSigner: ADDRESS, usdc: A(2) });
    rpcs.push(rpc);
    return rpc;
  }

  function config(chainId: number, rpcUrl: string): ServerConfig {
    return {
      host: '127.0.0.1',
      port: 0,
      geo: { source: 'edge-header', edgeHeader: 'cf-ipcountry', trustedProxies: 0 },
      rpcUrl,
      deployment: {
        chainId,
        escrow: ESCROW,
        usdc: A(2),
        seller: A(3),
        quoteSigner: ADDRESS,
        pusher: A(5),
        owner: A(6),
        feeds: [{ address: A(7), label: 'STOCK-A / USD' }],
        deployBlock: 1n,
      },
    };
  }

  const quiet = { isPaused: () => false, clock: () => NOON, say: () => undefined };

  it.each([
    [31337, 'a local anvil chain'],
    [8453, 'Base mainnet'],
    [1, 'Ethereum mainnet'],
    [11155111, 'Sepolia'],
  ])('refuses a deployment on chain %i (%s), before asking the RPC anything', async (chainId) => {
    const rpc = await rpcFor(chainId);
    const refused = demoWallets(load(), config(chainId, rpc.url), quiet);
    await expect(refused).rejects.toBeInstanceOf(RefusedError);
    await expect(refused).rejects.toThrow(
      `Blocked by your rule: the demo signing key runs on Base Sepolia (84532) only, not on chain ${chainId}`,
    );
    expect(rpc.methods).toEqual([]);
  });

  it('refuses an RPC that answers for another chain, whatever the deployment file says', async () => {
    const rpc = await rpcFor(8453);
    const refused = demoWallets(load(), config(84532, rpc.url), quiet);
    await expect(refused).rejects.toBeInstanceOf(RefusedError);
    await expect(refused).rejects.toThrow(
      'Blocked by your rule: the demo signing key runs on Base Sepolia (84532) only, not on chain 8453',
    );
    expect(rpc.methods).toEqual(['eth_chainId']);
  });

  it('refuses when the RPC does not answer, without repeating its URL', async () => {
    const error: unknown = await demoWallets(load(), config(84532, 'http://127.0.0.1:1/rpc-key-in-url'), quiet).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/chain id/);
    expect((error as Error).message).not.toContain('rpc-key-in-url');
    expect((error as Error).cause).toBeUndefined();
  });

  it('on Base Sepolia, the one key signs quotes and relays, behind the pause switch and the caps', async () => {
    const rpc = await rpcFor(84532);
    const said: string[] = [];
    let paused = false;
    const wallets = await demoWallets(load({ DEMO_DAILY_CAP: '2' }), config(84532, rpc.url), {
      isPaused: () => paused,
      clock: () => NOON,
      say: (line) => {
        said.push(line);
      },
    });

    expect(wallets.quoteSigner.address).toBe(ADDRESS);
    expect(wallets.relayer.account.address).toBe(ADDRESS);
    expect(wallets.relayer.chain.id).toBe(84532);

    // The quote signature is made by the key, and it is bound to Base Sepolia and to this escrow.
    const quote: QuoteMessage = {
      buyer: A(0xbb),
      quoteId: `0x${'11'.repeat(32)}`,
      expiry: 1_700_000_300n,
      terms: DEFAULT_TERMS,
    };
    const signature = await wallets.quoteSigner.sign(quote);
    const signed = { ...quote, signature };
    expect(await viemSignatureChecks.recoverQuoteSigner(84532, ESCROW, signed)).toBe(ADDRESS);
    expect(await viemSignatureChecks.recoverQuoteSigner(8453, ESCROW, signed)).not.toBe(ADDRESS);
    expect(await viemSignatureChecks.recoverQuoteSigner(84532, A(0xe6), signed)).not.toBe(ADDRESS);

    // The limits are the configured ones, and the operator is told each answer once, when it changes.
    expect(wallets.guard.admitQuote(ONE_USDC)).toBe(ALLOWED);
    expect(wallets.guard.admitQuote(ONE_USDC)).toBe(ALLOWED);
    expect(wallets.guard.admitQuote(ONE_USDC).verdict).toBe('blocked');
    paused = true;
    expect(wallets.guard.admitRelay(ONE_USDC).verdict).toBe('needs_ok');
    expect(said).toEqual([
      'Allowed: within your limits',
      "Blocked by your rule: this quote would take today's total above the daily cap of 2.00 test USDC; the count starts again at 00:00 UTC",
      'Needs your OK: the pause switch is on, so nothing is signed or relayed',
    ]);
    // Signing a quote asked nothing of the RPC beyond the chain id at startup.
    expect(rpc.methods).toEqual(['eth_chainId']);
  });
});
