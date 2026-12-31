import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDeployment } from '@riw/adapter-base';
import {
  DEFAULT_TERMS,
  DISCLAIMER,
  DOWN,
  type EscrowView,
  STOCK_SYMBOLS,
  type Hex,
  type TxRef,
  deriveCallId,
  stockQuoteId,
} from '@riw/core';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it, vi } from 'vitest';
import { fakeRpc } from '../../x402-server/test/fixtures/rpc.ts';
import type { SellerReads, SellerWrites } from '../src/agent.ts';
import { type CliDeps, USAGE, defaultCliDeps, runCli } from '../src/cli.ts';
import { createFileOpeningStore } from '../src/store.ts';

const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const SELLER: Hex = '0x00000000000000000000000000000000000000aa';
const FEED: Hex = '0x00000000000000000000000000000000000000fe';
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
// The receipt's quote id carries the call's stock; the agent is given it with --quote-id and checks it is this call's.
const QUOTE_ID = stockQuoteId('MSTRc', new Uint8Array(24).fill(0x11));
const CALL_ID = deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: A(0xbb) as Hex, quoteId: QUOTE_ID });
const QUOTE = ['--quote-id', QUOTE_ID] as const;

const deploymentJson = JSON.stringify({
  chainId: 84532,
  escrow: ESCROW,
  usdc: A(2),
  seller: SELLER,
  quoteSigner: A(4),
  pusher: A(5),
  owner: A(6),
  feeds: [{ address: FEED, label: 'STOCK-A / USD' }],
  deployBlock: '1',
});

const base = {
  callId: CALL_ID,
  chainId: 84532n,
  contract: ESCROW,
  buyer: A(0xbb) as Hex,
  seller: SELLER,
  terms: DEFAULT_TERMS,
  paidAt: 1_000n,
};

function harness(view: EscrowView | null, now = 1_010n, extraEnv: Record<string, string> = {}) {
  const state = { view };
  const reads: SellerReads = {
    chainId: 'eip155:84532',
    chainIdNumber: 84532,
    escrow: ESCROW,
    getEscrow: () => Promise.resolve(state.view),
    previewSettlement: () => Promise.resolve({ status: 'unprovable', side: 'entry', reason: 'NoRounds' }),
  };
  const makeChain = vi.fn(() => ({ reads, now: () => Promise.resolve(now) }));
  const deps: CliDeps = { readText: () => deploymentJson, makeChain };
  const root = mkdtempSync(join(tmpdir(), 'riw-cli-'));
  const env = { DEPLOYMENT_FILE: 'deployments/base-sepolia.json', SELLER_STATE_DIR: root, ...extraEnv };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const run = (...argv: string[]) => runCli(argv, env, io, deps);
  return { run, out, err, root, state, makeChain };
}

const parse = (lines: string[]) => JSON.parse(lines.join('\n')) as Record<string, unknown>;

describe('runCli', () => {
  it('prints usage, with dry run as the default', async () => {
    const h = harness(null);
    expect(await h.run('help')).toBe(0);
    expect(h.out.join('\n')).toMatch(/dry run/i);
    expect(await h.run()).toBe(0);
  });

  it('seal (dry run): prints only the public seal, keeps the opening in the dry-run store', async () => {
    const h = harness({ ...base, status: 'Paid' });
    expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(0);
    const result = parse(h.out);
    expect(result).toMatchObject({ kind: 'sealed', dryRun: true, tx: null, callId: CALL_ID, stock: 'MSTRc' });
    expect(typeof result.commitment).toBe('string');
    expect(readdirSync(join(h.root, 'dry-run'))).toEqual([`${CALL_ID}.json`]);
    expect(existsSync(join(h.root, 'openings'))).toBe(false);

    // Threat model T7: the opening (feed, direction, salt) never reaches the output before reveal.
    const stored = await createFileOpeningStore(join(h.root, 'dry-run')).load(CALL_ID);
    if (stored === null) throw new Error('no opening');
    const printed = [...h.out, ...h.err].join('\n');
    expect(printed).not.toContain(stored.opening.salt);
    expect(printed).not.toContain(stored.opening.salt.slice(2));
    expect(printed).not.toContain(FEED);
    expect(printed).not.toMatch(/"salt"|"feed"|"direction"/);
  });

  it('seal --feed --direction picks the call explicitly', async () => {
    const h = harness({ ...base, status: 'Paid' });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--feed', FEED, '--direction', 'down')).toBe(0);
    const stored = await createFileOpeningStore(join(h.root, 'dry-run')).load(CALL_ID);
    expect(stored?.opening).toMatchObject({ feed: FEED, direction: DOWN });
  });

  it('reveal (dry run) after the target time shows the call, never the salt', async () => {
    const h = harness({ ...base, status: 'Paid' });
    await h.run('seal', CALL_ID, ...QUOTE);
    const sealed = parse(h.out);
    h.out.length = 0;
    h.state.view = { ...base, status: 'Sealed', commitment: sealed.commitment as Hex, sealedAt: 1_005n };
    const later = harness(h.state.view, 1_005n + DEFAULT_TERMS.horizon);
    // Same store: point the second run at the first run's state directory.
    const out: string[] = [];
    const code = await runCli(
      ['reveal', CALL_ID, ...QUOTE],
      { DEPLOYMENT_FILE: 'x', SELLER_STATE_DIR: h.root },
      { out: (l) => out.push(l), err: () => undefined },
      { readText: () => deploymentJson, makeChain: later.makeChain },
    );
    expect(code).toBe(0);
    const revealed = parse(out);
    expect(revealed).toMatchObject({ kind: 'revealed', dryRun: true });
    expect(['UP', 'DOWN']).toContain((revealed.plaintext as { direction: string }).direction);
    expect(out.join('\n')).not.toMatch(/"salt"/);
  });

  it('settle (dry run) reports the preview', async () => {
    const h = harness({
      ...base,
      status: 'Revealed',
      commitment: `0x${'cd'.repeat(32)}`,
      sealedAt: 1_005n,
      plaintext: { feed: FEED, direction: DOWN },
      revealedAt: 3_000n,
    });
    expect(await h.run('settle', CALL_ID, ...QUOTE)).toBe(0);
    expect(parse(h.out)).toMatchObject({ kind: 'waiting', preview: { status: 'unprovable', reason: 'NoRounds' } });
  });

  it("seal with a quote id that is not this call's: skipped, nothing stored", async () => {
    const h = harness({ ...base, status: 'Paid' });
    const other = stockQuoteId('MSTRc', new Uint8Array(24).fill(0x22));
    expect(await h.run('seal', CALL_ID, '--quote-id', other)).toBe(0);
    expect(parse(h.out)).toEqual({ kind: 'skipped', reason: 'quote_id_not_for_call' });
    expect(existsSync(join(h.root, 'dry-run'))).toBe(false);
  });

  it('the usage names recording mode', () => {
    expect(USAGE).toMatch(/RECORDING=on/);
  });

  it('the usage asks for the quote id from the receipt', () => {
    expect(USAGE).toMatch(/--quote-id <quoteId>/);
    expect(USAGE).toMatch(/receipt/);
  });

  it('prints the disclaimer on every run', async () => {
    const h = harness({ ...base, status: 'Paid' });
    await h.run('seal', CALL_ID, ...QUOTE);
    expect(h.err).toContain(DISCLAIMER);
  });

  it.each([
    [['seal'], /call id/],
    [['seal', '0x1234'], /call id/],
    [['seal', CALL_ID, ...QUOTE, '--direction', 'sideways'], /direction/],
    [['seal', CALL_ID, ...QUOTE, '--feed', '0x12'], /feed/],
    [['launch', CALL_ID], /unknown command/],
    [['seal', CALL_ID], /--quote-id/],
    [['reveal', CALL_ID], /--quote-id/],
    [['settle', CALL_ID], /--quote-id/],
    [['seal', CALL_ID, '--quote-id', '0x1234'], /--quote-id/],
    [['seal', CALL_ID, '--quote-id', 'NVDAc'], /--quote-id/],
    [['seal', CALL_ID, ...QUOTE, '--nope'], /Unknown option|unknown/i],
  ])('exits 1 for %j', async (argv, message) => {
    const h = harness({ ...base, status: 'Paid' });
    expect(await h.run(...argv)).toBe(1);
    expect(h.err.join('\n')).toMatch(message);
  });

  it('exits 1 without a deployment file, and when the chain cannot be read', async () => {
    const h = harness(null);
    const err: string[] = [];
    expect(
      await runCli(
        ['seal', CALL_ID, ...QUOTE],
        {},
        { out: () => undefined, err: (l) => err.push(l) },
        {
          readText: () => deploymentJson,
          makeChain: h.makeChain,
        },
      ),
    ).toBe(1);
    expect(err.join('\n')).toMatch(/DEPLOYMENT_FILE/);

    const broken = harness(null);
    const failing: CliDeps = {
      readText: () => deploymentJson,
      makeChain: () => ({
        reads: {
          ...harness(null).makeChain().reads,
          getEscrow: () => Promise.reject(new Error('connect ECONNREFUSED')),
        },
        now: () => Promise.resolve(0n),
      }),
    };
    const errors: string[] = [];
    expect(
      await runCli(
        ['seal', CALL_ID, ...QUOTE],
        { DEPLOYMENT_FILE: 'x', SELLER_STATE_DIR: broken.root },
        {
          out: () => undefined,
          err: (l) => errors.push(l),
        },
        failing,
      ),
    ).toBe(1);
    expect(errors.join('\n')).toMatch(/ECONNREFUSED/);

    // Only the short first line of a library error is printed (full viem messages can include the RPC URL).
    const viemLike = Object.assign(new Error('HTTP request failed.\n\nURL: https://rpc.example/?key=secret'), {
      shortMessage: 'HTTP request failed.',
    });
    const quiet: string[] = [];
    expect(
      await runCli(
        ['seal', CALL_ID, ...QUOTE],
        { DEPLOYMENT_FILE: 'x', SELLER_STATE_DIR: broken.root },
        { out: () => undefined, err: (l) => quiet.push(l) },
        {
          readText: () => deploymentJson,
          makeChain: () => ({
            reads: { ...harness(null).makeChain().reads, getEscrow: () => Promise.reject(viemLike) },
            now: () => Promise.resolve(0n),
          }),
        },
      ),
    ).toBe(1);
    expect(quiet.join('\n')).toContain('HTTP request failed.');
    expect(quiet.join('\n')).not.toContain('secret');
  });
});

// Live mode (decided on 6 Dec 2026): Base Sepolia (84532) only, off by default, and only with the seller key from a key
// file outside the repository (a key file only, decided on 7 Dec 2026: SELLER_KEY is refused). The key here is
// generated when the test runs and thrown away with it.
const SELLER_KEY = generatePrivateKey();
const SELLER_KEY_HEX = SELLER_KEY.slice(2);
const SELLER_ADDRESS = privateKeyToAccount(SELLER_KEY).address;
const KEY_FILE = '/home/operator/riw-keys/seller.key';
const DEPLOYMENT_FILE = '/home/operator/riw/deployments/base-sepolia.json';
const TX: TxRef = { chain: 'eip155:84532', hash: `0x${'44'.repeat(32)}` };

interface LiveOptions {
  /** The chain the deployment file names. */
  chainId?: number;
  /** The escrow's seller in the deployment file (default: the seller key's address). */
  seller?: Hex;
  /** What the RPC answers to eth_chainId, or how it fails. Null: no way to ask it. */
  rpcChainId?: number | Error | null;
  /** False: a chain access that ignores the account and has no wallet. 'always': one that sends even without it. */
  withWallet?: boolean | 'always';
  keyMode?: number;
  env?: Record<string, string>;
}

function live(view: EscrowView | null, opts: LiveOptions = {}) {
  const state = { view, now: 1_010n };
  const deployment = JSON.parse(deploymentJson) as Record<string, unknown>;
  const files: Record<string, string> = {
    [DEPLOYMENT_FILE]: JSON.stringify({
      ...deployment,
      chainId: opts.chainId ?? 84532,
      seller: opts.seller ?? SELLER_ADDRESS,
    }),
    [KEY_FILE]: `${SELLER_KEY_HEX}\n`,
  };
  const reads: SellerReads = {
    chainId: 'eip155:84532',
    chainIdNumber: 84532,
    escrow: ESCROW,
    getEscrow: () => Promise.resolve(state.view),
    previewSettlement: () => Promise.resolve({ status: 'unprovable', side: 'entry', reason: 'NoRounds' }),
  };
  const writes = {
    seal: vi.fn<SellerWrites['seal']>(() => Promise.resolve(TX)),
    reveal: vi.fn<SellerWrites['reveal']>(() => Promise.resolve(TX)),
    settle: vi.fn<SellerWrites['settle']>(() => Promise.resolve(TX)),
  };
  const makeChain = vi.fn<CliDeps['makeChain']>((_deployment, _rpcUrl, account) => ({
    reads,
    now: () => Promise.resolve(state.now),
    ...((account !== undefined && opts.withWallet !== false) || opts.withWallet === 'always' ? { writes } : {}),
  }));
  const rpcChainId = vi.fn<NonNullable<CliDeps['rpcChainId']>>(() => {
    const answer = opts.rpcChainId ?? 84532;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  const readText = vi.fn((path: string) => {
    const text = files[path];
    if (text === undefined) throw new Error(`ENOENT ${path}`);
    return text;
  });
  const deps: CliDeps = {
    readText,
    makeChain,
    ...(opts.rpcChainId === null ? {} : { rpcChainId }),
    fileMode: () => opts.keyMode ?? 0o600,
    repoRoot: '/work/repo',
  };
  const root = mkdtempSync(join(tmpdir(), 'riw-live-'));
  const env = { DEPLOYMENT_FILE, SELLER_STATE_DIR: root, SELLER_KEY_FILE: KEY_FILE, ...opts.env };
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const run = (...argv: string[]) => runCli(argv, env, io, deps);
  const printed = () => [...out, ...err].join('\n');
  return { run, out, err, root, state, writes, makeChain, rpcChainId, readText, printed };
}

const paidToKey: EscrowView = { ...base, seller: SELLER_ADDRESS, status: 'Paid' };

describe('runCli: live mode (Base Sepolia only, off by default)', () => {
  it('the usage says live mode is off by default and runs on Base Sepolia only', () => {
    expect(USAGE).toMatch(/--live[^\n]*Base Sepolia \(84532\)/);
    expect(USAGE).toMatch(/off by default/);
    expect(USAGE).toMatch(/SELLER_KEY_FILE, a key file outside the repository/);
    expect(USAGE).toMatch(/SELLER_KEY is refused/);
  });

  it('is off by default: without --live nothing is sent, and the seller key is not even read', async () => {
    const h = live(paidToKey);
    expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(0);
    expect(parse(h.out)).toMatchObject({ kind: 'sealed', dryRun: true, tx: null });
    expect(h.readText).not.toHaveBeenCalledWith(KEY_FILE);
    expect(h.makeChain.mock.calls[0]?.[2]).toBeUndefined();
    expect(h.rpcChainId).not.toHaveBeenCalled();
    expect(h.writes.seal).not.toHaveBeenCalled();
    expect(readdirSync(join(h.root, 'dry-run'))).toEqual([`${CALL_ID}.json`]);
    expect(existsSync(join(h.root, 'openings'))).toBe(false);
  });

  it('a dry run sends nothing even when the chain access could send', async () => {
    const h = live(paidToKey, { withWallet: 'always' });
    expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(0);
    expect(parse(h.out)).toMatchObject({ kind: 'sealed', dryRun: true, tx: null });
    expect(h.writes.seal).not.toHaveBeenCalled();
  });

  it('seals on Base Sepolia with the seller key: the opening goes to the live store first, then the seal is sent', async () => {
    const h = live(paidToKey);
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(0);
    const result = parse(h.out);
    expect(result).toMatchObject({ kind: 'sealed', dryRun: false, tx: TX });
    expect(h.writes.seal).toHaveBeenCalledTimes(1);
    expect(h.writes.seal).toHaveBeenCalledWith(CALL_ID, result.commitment);
    expect(readdirSync(join(h.root, 'openings'))).toEqual([`${CALL_ID}.json`]);
    expect(existsSync(join(h.root, 'dry-run'))).toBe(false);
    expect(h.makeChain.mock.calls[0]?.[2]?.address).toBe(SELLER_ADDRESS);
    expect(h.err).toContain(`live mode: the seller key ${SELLER_ADDRESS} sends this step on Base Sepolia (84532)`);
    // The key itself is never printed, and neither is the opening before reveal (threat model T7).
    expect(h.printed()).not.toContain(SELLER_KEY_HEX.slice(0, 12));
    expect(h.printed()).not.toMatch(/"salt"|"feed"|"direction"/);
  });

  it('reveals live from the live store once the target time has come', async () => {
    const h = live(paidToKey);
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(0);
    const sealed = parse(h.out);
    h.out.length = 0;
    h.state.view = { ...paidToKey, status: 'Sealed', commitment: sealed.commitment as Hex, sealedAt: 1_005n };
    h.state.now = 1_005n + DEFAULT_TERMS.horizon;
    expect(await h.run('reveal', CALL_ID, ...QUOTE, '--live')).toBe(0);
    expect(parse(h.out)).toMatchObject({ kind: 'revealed', dryRun: false, tx: TX });
    expect(h.writes.reveal).toHaveBeenCalledTimes(1);
    expect(h.printed()).not.toMatch(/"salt"/);
  });

  it('refuses a local test chain before the key is read: live mode runs on Base Sepolia (84532) only', async () => {
    const h = live(paidToKey, { chainId: 31337 });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(2);
    expect(h.err).toContain(
      'Blocked by your rule: live mode runs on Base Sepolia (84532) only, not on chain 31337. Nothing was sent.',
    );
    expect(h.readText).not.toHaveBeenCalledWith(KEY_FILE);
    expect(h.rpcChainId).not.toHaveBeenCalled();
    expect(h.makeChain).not.toHaveBeenCalled();
  });

  it('never gets as far as a mainnet deployment: the deployment file itself is refused', async () => {
    const h = live(paidToKey, { chainId: 8453 });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/chain 8453 is not allowed/);
    expect(h.readText).not.toHaveBeenCalledWith(KEY_FILE);
    expect(h.makeChain).not.toHaveBeenCalled();
  });

  it.each([31337, 8453, 1])(
    'refuses an RPC that answers for chain %i, whatever the deployment file says',
    async (chainId) => {
      const h = live(paidToKey, { rpcChainId: chainId });
      expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(2);
      expect(h.err).toContain(
        `Blocked by your rule: live mode runs on Base Sepolia (84532) only, not on chain ${chainId}. Nothing was sent.`,
      );
      expect(h.makeChain).not.toHaveBeenCalled();
      expect(existsSync(join(h.root, 'openings'))).toBe(false);
    },
  );

  it('refuses when the RPC gives no chain id, without repeating its URL', async () => {
    const failure = Object.assign(new Error('HTTP request failed.\n\nURL: https://rpc.example/?key=secret'), {
      shortMessage: 'HTTP request failed.',
    });
    const h = live(paidToKey, { rpcChainId: failure });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/the RPC did not give its chain id, so the seller key is not used/);
    expect(h.printed()).not.toContain('secret');
    expect(h.makeChain).not.toHaveBeenCalled();

    // Without a way to ask the RPC at all, live mode stops the same way.
    const unasked = live(paidToKey, { rpcChainId: null });
    expect(await unasked.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(unasked.err.join('\n')).toMatch(/the RPC did not give its chain id/);
    expect(unasked.makeChain).not.toHaveBeenCalled();
  });

  it("refuses a key that is not the escrow's seller, before anything is sent", async () => {
    const other = A(0xaa) as Hex;
    const h = live(paidToKey, { seller: other });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/not the escrow's seller/);
    expect(h.rpcChainId).not.toHaveBeenCalled();
    expect(h.makeChain).not.toHaveBeenCalled();
    expect(existsSync(join(h.root, 'openings'))).toBe(false);
  });

  it('needs the seller key: --live without SELLER_KEY_FILE sends nothing', async () => {
    const h = live(paidToKey, { env: { SELLER_KEY_FILE: '' } });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/live mode needs the seller key: set SELLER_KEY_FILE/);
    expect(h.makeChain).not.toHaveBeenCalled();
  });

  it('refuses the variable SELLER_KEY, even next to a key file: the key comes from a key file only', async () => {
    const h = live(paidToKey, { env: { SELLER_KEY } });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/SELLER_KEY is not read: the seller key comes from a key file only/);
    expect(h.readText).not.toHaveBeenCalledWith(KEY_FILE);
    expect(h.rpcChainId).not.toHaveBeenCalled();
    expect(h.makeChain).not.toHaveBeenCalled();
    expect(existsSync(join(h.root, 'openings'))).toBe(false);
  });

  it('refuses a key file that other users of the machine can read', async () => {
    const h = live(paidToKey, { keyMode: 0o644 });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/chmod 600/);
    expect(h.makeChain).not.toHaveBeenCalled();
  });

  it('stops when the chain access has no wallet: a live step is never run as a dry run', async () => {
    const h = live(paidToKey, { withWallet: false });
    expect(await h.run('seal', CALL_ID, ...QUOTE, '--live')).toBe(1);
    expect(h.err.join('\n')).toMatch(/no wallet/);
    expect(existsSync(join(h.root, 'openings'))).toBe(false);
  });

  it('address: prints the seller key address and starts nothing', async () => {
    const h = live(null);
    expect(await h.run('address')).toBe(0);
    expect(h.out).toEqual([SELLER_ADDRESS]);
    expect(h.readText).not.toHaveBeenCalledWith(DEPLOYMENT_FILE);
    expect(h.makeChain).not.toHaveBeenCalled();
    expect(h.rpcChainId).not.toHaveBeenCalled();
    expect(h.printed()).not.toContain(SELLER_KEY_HEX.slice(0, 12));
  });

  it('address: says so when no key is set', async () => {
    const h = live(null, { env: { SELLER_KEY_FILE: '' } });
    expect(await h.run('address')).toBe(1);
    expect(h.err.join('\n')).toMatch(/no seller key: set SELLER_KEY_FILE/);
  });

  it('address: refuses the variable SELLER_KEY the same way', async () => {
    const h = live(null, { env: { SELLER_KEY, SELLER_KEY_FILE: '' } });
    expect(await h.run('address')).toBe(1);
    expect(h.err.join('\n')).toMatch(/SELLER_KEY is not read: the seller key comes from a key file only/);
    expect(h.out).toEqual([]);
  });
});

describe('runCli: the seller key is never printed (decided on 7 Dec 2026: never committed or logged)', () => {
  it.each<[string, EscrowView | null, LiveOptions, string[]]>([
    ['address', null, {}, ['address']],
    ['a live seal', paidToKey, {}, ['seal', CALL_ID, ...QUOTE, '--live']],
    ['a dry run with the key file set', paidToKey, {}, ['seal', CALL_ID, ...QUOTE]],
    [
      "a key that is not the escrow's seller",
      paidToKey,
      { seller: A(0xaa) as Hex },
      ['seal', CALL_ID, ...QUOTE, '--live'],
    ],
    ['an RPC on another chain', paidToKey, { rpcChainId: 31337 }, ['seal', CALL_ID, ...QUOTE, '--live']],
    [
      'an RPC that gives no chain id',
      paidToKey,
      { rpcChainId: new Error('down') },
      ['seal', CALL_ID, ...QUOTE, '--live'],
    ],
    ['a key file others can read', paidToKey, { keyMode: 0o644 }, ['seal', CALL_ID, ...QUOTE, '--live']],
    ['a chain access with no wallet', paidToKey, { withWallet: false }, ['seal', CALL_ID, ...QUOTE, '--live']],
    ['the variable SELLER_KEY', paidToKey, { env: { SELLER_KEY } }, ['seal', CALL_ID, ...QUOTE, '--live']],
    [
      'the variable SELLER_KEY in upper case, for address',
      null,
      { env: { SELLER_KEY: SELLER_KEY.toUpperCase(), SELLER_KEY_FILE: '' } },
      ['address'],
    ],
  ])('%s', async (_name, view, opts, argv) => {
    const h = live(view, opts);
    await h.run(...argv);
    const printed = h.printed().toLowerCase();
    expect(printed).not.toContain(SELLER_KEY_HEX.toLowerCase());
    expect(printed).not.toContain(SELLER_KEY_HEX.slice(0, 12).toLowerCase());
    expect(printed).not.toContain(SELLER_KEY_HEX.slice(-12).toLowerCase());
  });
});

describe('runCli: where the openings are kept', () => {
  it('defaults to .seller at the repository root, wherever pnpm runs the agent from', async () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'riw-repo-'));
    const h = harness({ ...base, status: 'Paid' });
    const code = await runCli(
      ['seal', CALL_ID, ...QUOTE],
      { DEPLOYMENT_FILE: 'x' },
      { out: () => undefined, err: () => undefined },
      { readText: () => deploymentJson, makeChain: h.makeChain, repoRoot },
    );
    expect(code).toBe(0);
    expect(readdirSync(join(repoRoot, '.seller', 'dry-run'))).toEqual([`${CALL_ID}.json`]);
  });
});

describe('the default chain access', () => {
  it('asks the RPC endpoint for its chain id', async () => {
    const rpc = await fakeRpc(84532, { quoteSigner: A(4) as Hex, usdc: A(2) as Hex });
    try {
      expect(await defaultCliDeps.rpcChainId(rpc.url)).toBe(84532);
      expect(rpc.methods).toEqual(['eth_chainId']);
    } finally {
      await rpc.close();
    }
  });

  it('builds a wallet only for an account: a dry run gets a read-only adapter', () => {
    const deployment = parseDeployment(deploymentJson);
    const dry = defaultCliDeps.makeChain(deployment, 'http://127.0.0.1:9', undefined);
    expect(dry.writes).toBeUndefined();
    expect(dry.reads.chainIdNumber).toBe(84532);
    const wet = defaultCliDeps.makeChain(deployment, 'http://127.0.0.1:9', privateKeyToAccount(SELLER_KEY));
    expect(wet.writes).toBeDefined();
    expect(wet.reads.escrow).toBe(ESCROW);
  });

  it('builds no wallet for a chain other than Base Sepolia, whoever asks', () => {
    const local = parseDeployment(JSON.stringify({ ...(JSON.parse(deploymentJson) as object), chainId: 31337 }));
    expect(defaultCliDeps.makeChain(local, 'http://127.0.0.1:9', undefined).writes).toBeUndefined();
    expect(() => defaultCliDeps.makeChain(local, 'http://127.0.0.1:9', privateKeyToAccount(SELLER_KEY))).toThrow(
      'Blocked by your rule: live mode runs on Base Sepolia (84532) only, not on chain 31337. Nothing was sent.',
    );
  });
});

// Decided on 28 Dec 2026: the public video names no real ticker. Scenes 8 to 10 show the agent's output, so with
// RECORDING=on it leaves the stock out. The call is still checked against its quote id, as always.
describe('runCli: recording mode (decided on 28 Dec 2026)', () => {
  const TICKER = new RegExp(`\\b(?:${STOCK_SYMBOLS.map((s) => s.slice(0, -1)).join('|')})c?\\b`);
  const ON = { RECORDING: 'on' };

  it('seal, reveal and settle print no stock symbol, and otherwise the same result', async () => {
    const h = harness({ ...base, status: 'Paid' }, 1_010n, ON);
    expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(0);
    const sealed = parse(h.out);
    expect(sealed).toMatchObject({ kind: 'sealed', dryRun: true, callId: CALL_ID });
    expect(sealed).not.toHaveProperty('stock');

    const view: EscrowView = { ...base, status: 'Sealed', commitment: sealed.commitment as Hex, sealedAt: 1_005n };
    const later = harness(view, 1_005n + DEFAULT_TERMS.horizon);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      ['reveal', CALL_ID, ...QUOTE],
      { DEPLOYMENT_FILE: 'x', SELLER_STATE_DIR: h.root, RECORDING: ' On ' },
      { out: (l) => out.push(l), err: (l) => err.push(l) },
      { readText: () => deploymentJson, makeChain: later.makeChain },
    );
    expect(code).toBe(0);
    expect(parse(out)).toMatchObject({ kind: 'revealed', dryRun: true });
    expect(parse(out)).not.toHaveProperty('stock');

    const settle = harness(
      { ...view, status: 'Revealed', plaintext: { feed: FEED, direction: DOWN }, revealedAt: 3_000n },
      3_010n,
      ON,
    );
    expect(await settle.run('settle', CALL_ID, ...QUOTE)).toBe(0);
    expect(parse(settle.out)).toMatchObject({ kind: 'waiting', callId: CALL_ID });
    expect(parse(settle.out)).not.toHaveProperty('stock');

    for (const printed of [
      [...h.out, ...h.err],
      [...out, ...err],
      [...settle.out, ...settle.err],
    ]) {
      expect(printed.join('\n')).not.toMatch(TICKER);
    }
  });

  it('off (unset, empty or off): the stock is printed, as before', async () => {
    for (const RECORDING of ['', 'off', 'OFF']) {
      const h = harness({ ...base, status: 'Paid' }, 1_010n, { RECORDING });
      expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(0);
      expect(parse(h.out)).toMatchObject({ stock: 'MSTRc' });
    }
  });

  it('another value: refused before anything is read', async () => {
    const h = harness({ ...base, status: 'Paid' }, 1_010n, { RECORDING: 'yes' });
    expect(await h.run('seal', CALL_ID, ...QUOTE)).toBe(1);
    expect(h.err).toContain('error: RECORDING must be on or off (unset: off)');
    expect(h.makeChain).not.toHaveBeenCalled();
    expect(h.out).toEqual([]);
  });
});
