import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_TERMS, DISCLAIMER, DOWN, type EscrowView, type Hex } from '@riw/core';
import { describe, expect, it, vi } from 'vitest';
import type { SellerReads } from '../src/agent.ts';
import { type CliDeps, runCli } from '../src/cli.ts';
import { createFileOpeningStore } from '../src/store.ts';

const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
const SELLER: Hex = '0x00000000000000000000000000000000000000aa';
const FEED: Hex = '0x00000000000000000000000000000000000000fe';
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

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

function harness(view: EscrowView | null, now = 1_010n) {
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
  const env = { DEPLOYMENT_FILE: 'deployments/base-sepolia.json', SELLER_STATE_DIR: root };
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
    expect(await h.run('seal', CALL_ID)).toBe(0);
    const result = parse(h.out);
    expect(result).toMatchObject({ kind: 'sealed', dryRun: true, tx: null, callId: CALL_ID });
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
    expect(await h.run('seal', CALL_ID, '--feed', FEED, '--direction', 'down')).toBe(0);
    const stored = await createFileOpeningStore(join(h.root, 'dry-run')).load(CALL_ID);
    expect(stored?.opening).toMatchObject({ feed: FEED, direction: DOWN });
  });

  it('reveal (dry run) after the target time shows the call, never the salt', async () => {
    const h = harness({ ...base, status: 'Paid' });
    await h.run('seal', CALL_ID);
    const sealed = parse(h.out);
    h.out.length = 0;
    h.state.view = { ...base, status: 'Sealed', commitment: sealed.commitment as Hex, sealedAt: 1_005n };
    const later = harness(h.state.view, 1_005n + DEFAULT_TERMS.horizon);
    // Same store: point the second run at the first run's state directory.
    const out: string[] = [];
    const code = await runCli(
      ['reveal', CALL_ID],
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
    expect(await h.run('settle', CALL_ID)).toBe(0);
    expect(parse(h.out)).toMatchObject({ kind: 'waiting', preview: { status: 'unprovable', reason: 'NoRounds' } });
  });

  it('prints the disclaimer on every run', async () => {
    const h = harness({ ...base, status: 'Paid' });
    await h.run('seal', CALL_ID);
    expect(h.err).toContain(DISCLAIMER);
  });

  it('refuses --live: live mode is parked until demo key delivery is decided; nothing is read or sent', async () => {
    const h = harness({ ...base, status: 'Paid' });
    expect(await h.run('seal', CALL_ID, '--live')).toBe(2);
    expect(h.err.join('\n')).toMatch(/parked/);
    expect(h.makeChain).not.toHaveBeenCalled();
  });

  it.each([
    [['seal'], /call id/],
    [['seal', '0x1234'], /call id/],
    [['seal', CALL_ID, '--direction', 'sideways'], /direction/],
    [['seal', CALL_ID, '--feed', '0x12'], /feed/],
    [['launch', CALL_ID], /unknown command/],
    [['seal', CALL_ID, '--nope'], /Unknown option|unknown/i],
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
        ['seal', CALL_ID],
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
        ['seal', CALL_ID],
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
        ['seal', CALL_ID],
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
