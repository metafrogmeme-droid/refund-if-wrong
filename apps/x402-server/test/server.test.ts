// The real HTTP server on a local socket. Nothing here reaches a chain: these routes never read it, and the startup
// tests talk to a fake RPC on a local socket (test/fixtures/rpc.ts).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISCLAIMER, NO_US_NOTICE } from '@riw/core';
import { generatePrivateKey } from 'viem/accounts';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.ts';
import { demoWallets, loadDemoSigning } from '../src/demoKey.ts';
import { RefusedError } from '../src/limits.ts';
import { checkApiNotice, checkPageNotice } from '../src/noticeCheck.ts';
import { REFRESH_MS } from '../src/reference/service.ts';
import { type RunningServer, SOURCE_TIMEOUT_MS, startServer } from '../src/server.ts';
import { RECORDED_AT, RPC, TSLA, fakeSources } from './fixtures/reference.ts';
import { type FakeRpc, fakeRpc, silentRpc } from './fixtures/rpc.ts';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const DB_PATH = fileURLToPath(new URL('./fixtures/country-ranges.csv', import.meta.url));
const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const EDGE: ServerConfig['geo'] = { source: 'edge-header', edgeHeader: 'cf-ipcountry', trustedProxies: 0 };

function config(geo: ServerConfig['geo'], extra: Partial<ServerConfig> = {}, chainId = 31337): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    geo,
    rpcUrl: 'http://127.0.0.1:1',
    ...extra,
    deployment: {
      chainId,
      escrow: A(1),
      usdc: A(2),
      seller: A(3),
      quoteSigner: A(4),
      pusher: A(5),
      owner: A(6),
      feeds: [{ address: A(7), label: 'STOCK-A / USD' }],
      deployBlock: 1n,
    },
  };
}

let running: RunningServer[] = [];
let rpcs: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all([...running.map((s) => s.close()), ...rpcs.map((r) => r.close())]);
  running = [];
  rpcs = [];
});

async function start(geo: ServerConfig['geo'], extra: Partial<ServerConfig> = {}): Promise<RunningServer> {
  const server = await startServer(config(geo, extra));
  running.push(server);
  return server;
}

describe('startServer', () => {
  it('binds to localhost and blocks a client the IP database does not know (loopback): fail closed', async () => {
    const server = await start({ source: 'ip-database', dbPath: DB_PATH, trustedProxies: 0 });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(`${server.url}/notice`);
    expect(res.status).toBe(451);
    expect(res.headers.get('x-notice')).toBe(NO_US_NOTICE);
  });

  it('uses a configured trusted edge header', async () => {
    const server = await start(EDGE);
    expect((await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'DE' } })).status).toBe(200);
    expect((await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'US' } })).status).toBe(451);
    expect((await fetch(`${server.url}/notice`)).status).toBe(451);
  });
});

describe('startServer: the notice checks', () => {
  const DE = { 'cf-ipcountry': 'DE' };

  it('serves the real page shell, with the notice on the page and on every answer', async () => {
    const server = await start(EDGE, { webDir: WEB_DIR });
    const page = await fetch(`${server.url}/`, { headers: DE });
    expect(page.status).toBe(200);
    expect(checkPageNotice(await page.text()).verdict).toBe('allowed');
    for (const res of [
      page,
      await fetch(`${server.url}/notice`, { headers: DE }),
      await fetch(`${server.url}/notice`),
      await fetch(`${server.url}/no-such-route`, { headers: DE }),
    ]) {
      expect(checkApiNotice(res.headers).verdict).toBe('allowed');
    }
  });

  it.each([
    ['the no-US notice', (shell: string) => shell.replace(NO_US_NOTICE, '')],
    ['the disclaimer', (shell: string) => shell.replace(/<p class="disclaimer">[\s\S]*?<\/p>/, '')],
  ])('refuses to start with a page shell that does not show %s', async (_name, edit) => {
    const dir = mkdtempSync(join(tmpdir(), 'riw-shell-'));
    const shell = readFileSync(join(WEB_DIR, 'index.html'), 'utf8');
    writeFileSync(join(dir, 'index.html'), edit(shell));
    const refused = start(EDGE, { webDir: dir });
    await expect(refused).rejects.toBeInstanceOf(RefusedError);
    await expect(refused).rejects.toThrow(
      'Blocked by your rule: the page does not show the no-US notice and the disclaimer, so it is not served',
    );
  });

  // Decided on 28 Dec 2026: the public video names no real ticker (RECORDING=on, config.ts).
  it('recording mode: serves the real page marked, and refuses to start with a page it cannot mark', async () => {
    const server = await start(EDGE, { webDir: WEB_DIR, recording: true });
    const page = await (await fetch(`${server.url}/`, { headers: DE })).text();
    expect(page).toContain('<div id="app" data-recording="on">');
    expect(checkPageNotice(page).verdict).toBe('allowed');

    const dir = mkdtempSync(join(tmpdir(), 'riw-shell-'));
    const shell = readFileSync(join(WEB_DIR, 'index.html'), 'utf8');
    writeFileSync(join(dir, 'index.html'), shell.replace('<div id="app">', '<div id="root">'));
    await expect(start(EDGE, { webDir: dir })).resolves.toBeDefined();
    await expect(start(EDGE, { webDir: dir, recording: true })).rejects.toThrow(
      'RECORDING=on: the page has no single <div id="app"> to mark, so it would show stock symbols; not started',
    );
  });

  it('starts without a page when the directory has no index.html yet: the page then answers 404', async () => {
    const server = await start(EDGE, { webDir: mkdtempSync(join(tmpdir(), 'riw-shell-')) });
    expect((await fetch(`${server.url}/`, { headers: DE })).status).toBe(404);
  });
});

// The demo signing key (decided 6 Dec 2026) on a fake RPC that answers for Base Sepolia. The key is generated here and
// thrown away with the test. Quotes and payments with real signatures run on anvil (test/anvil/paid.test.ts).
describe('startServer with the demo signing key', () => {
  const quiet = { isPaused: () => false, clock: () => 0, say: () => undefined };
  const demo = () => {
    const loaded = loadDemoSigning({ DEMO_SIGNING_KEY: generatePrivateKey() }, { readText: () => '' });
    if (loaded === undefined) throw new Error('expected a demo signing key');
    return loaded;
  };

  async function rpcFor(chainId: number, quoteSigner: `0x${string}`): Promise<FakeRpc> {
    const rpc = await fakeRpc(chainId, { quoteSigner, usdc: A(2) });
    rpcs.push(rpc);
    return rpc;
  }

  it("starts when the key is the escrow's QUOTE_SIGNER, and answers behind the gate as before", async () => {
    const key = demo();
    const rpc = await rpcFor(84532, key.account.address);
    const sepolia = config(EDGE, { rpcUrl: rpc.url }, 84532);
    const server = await startServer(sepolia, await demoWallets(key, sepolia, quiet));
    running.push(server);
    expect(rpc.methods).toEqual(['eth_chainId', 'eth_call', 'eth_call']);

    const notice = await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'DE' } });
    expect(notice.status).toBe(200);
    expect(await notice.json()).toMatchObject({ notice: NO_US_NOTICE, disclaimer: DISCLAIMER });
    // The gates still come first: a US visitor and a visitor without the attestation never reach the key.
    const post = (headers: Record<string, string>) => fetch(`${server.url}/calls/quote`, { method: 'POST', headers });
    expect((await post({ 'cf-ipcountry': 'US', 'x-attestation': 'I am not a US person' })).status).toBe(451);
    expect((await post({ 'cf-ipcountry': 'DE' })).status).toBe(403);
    expect(rpc.methods).toHaveLength(3);
  });

  it("refuses to start when the key is not the escrow's QUOTE_SIGNER", async () => {
    const key = demo();
    const rpc = await rpcFor(84532, A(4));
    const sepolia = config(EDGE, { rpcUrl: rpc.url }, 84532);
    await expect(startServer(sepolia, await demoWallets(key, sepolia, quiet))).rejects.toThrow(/QUOTE_SIGNER/);
  });

  it('never gets as far as a server on a local chain: the key refuses it', async () => {
    const key = demo();
    const rpc = await rpcFor(31337, key.account.address);
    const local = config(EDGE, { rpcUrl: rpc.url }, 31337);
    await expect(demoWallets(key, local, quiet)).rejects.toThrow(
      'Blocked by your rule: the demo signing key runs on Base Sepolia (84532) only, not on chain 31337',
    );
  });
});

// R2 (7 Dec 2026): the reference data route on the real server. Its two sources are the recorded ones, served through
// an injected fetch: nothing here reaches the network.
describe('startServer with reference data (R2, Base mainnet, read-only)', () => {
  const DE = { 'cf-ipcountry': 'DE' };

  it('serves GET /reference behind the gate, and asks the sources only when it is asked', async () => {
    const src = fakeSources();
    const reference = { stocks: [{ stock: 'TSLAc', token: TSLA.token.toLowerCase() as `0x${string}` }], rpcUrl: RPC };
    const server = await startServer(config(EDGE, { reference }), undefined, { fetch: src.fetch });
    running.push(server);
    expect(src.sent).toEqual([]);

    const res = await fetch(`${server.url}/reference`, { headers: DE });
    expect(res.status).toBe(200);
    expect(checkApiNotice(res.headers).verdict).toBe('allowed');
    expect(await res.json()).toMatchObject({
      label: 'Reference data (Base mainnet, read-only)',
      state: 'fresh',
      entries: [{ stock: 'TSLAc', token: { symbol: 'TSLAc' }, nav: { value: '371.335', from: 'eth_call' } }],
    });
    expect((await fetch(`${server.url}/reference`, { headers: { 'cf-ipcountry': 'US' } })).status).toBe(451);
  });

  it('has no /reference route without reference settings', async () => {
    const server = await start(EDGE);
    expect((await fetch(`${server.url}/reference`, { headers: DE })).status).toBe(404);
  });
});

// R3 (7 Dec 2026): the demo neither hangs nor stops when a source is down or slow, or when there is no network at all.
// Every request to a source gives up after SOURCE_TIMEOUT_MS (200 ms here, so the tests do not wait).
describe('startServer when a source does not answer, or there is no network (R3)', () => {
  const DE = { 'cf-ipcountry': 'DE' };
  const CALL = `0x${'ab'.repeat(32)}`;
  const QUICK = { timeoutMs: 200 };
  const reference = { stocks: [{ stock: 'TSLAc', token: TSLA.token.toLowerCase() as `0x${string}` }], rpcUrl: RPC };
  const timed = async (work: Promise<Response>) => {
    const started = Date.now();
    const res = await work;
    return { res, ms: Date.now() - started };
  };

  it('waits 5 seconds for each source by default', () => {
    expect(SOURCE_TIMEOUT_MS).toBe(5_000);
  });

  it('answers 502 in time when the Base Sepolia RPC takes requests and never answers them', async () => {
    const rpc = await silentRpc();
    rpcs.push(rpc);
    const server = await startServer(config(EDGE, { rpcUrl: rpc.url }, 84532), undefined, QUICK);
    running.push(server);

    const { res, ms } = await timed(fetch(`${server.url}/calls/${CALL}`, { headers: DE }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'chain_unavailable' });
    expect(checkApiNotice(res.headers).verdict).toBe('allowed');
    expect(ms).toBeLessThan(3_000);
    // Asked, given up on after the timeout, asked once more, given up on again.
    expect(rpc.methods).toEqual(['eth_chainId', 'eth_chainId']);
  });

  it('asks the Base Sepolia RPC again on the next request: one that did not answer is not refused for good', async () => {
    const rpc = await silentRpc();
    rpcs.push(rpc);
    const server = await startServer(config(EDGE, { rpcUrl: rpc.url }, 84532), undefined, QUICK);
    running.push(server);
    expect((await fetch(`${server.url}/calls/${CALL}`, { headers: DE })).status).toBe(502);
    expect((await fetch(`${server.url}/calls/${CALL}`, { headers: DE })).status).toBe(502);
    expect(rpc.methods).toEqual(['eth_chainId', 'eth_chainId', 'eth_chainId', 'eth_chainId']);
  });

  it('with no network at all: starts, keeps the gate, and says what it cannot read', async () => {
    const offline = () => Promise.reject(new TypeError('fetch failed'));
    const server = await startServer(config(EDGE, { rpcUrl: 'http://127.0.0.1:1', reference }, 84532), undefined, {
      ...QUICK,
      fetch: offline,
    });
    running.push(server);

    expect((await fetch(`${server.url}/notice`, { headers: DE })).status).toBe(200);
    expect((await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'US' } })).status).toBe(451);
    expect((await fetch(`${server.url}/notice`)).status).toBe(451);
    const ref = await fetch(`${server.url}/reference`, { headers: DE });
    expect(ref.status).toBe(200);
    expect(await ref.json()).toMatchObject({ state: 'unavailable', fetchedAt: null, entries: [] });
    const status = await fetch(`${server.url}/calls/${CALL}`, { headers: DE });
    expect(status.status).toBe(502);
    expect(await status.json()).toEqual({ error: 'chain_unavailable' });
  });

  it('serves the reference data stale, in time, once its sources stop answering', async () => {
    const src = fakeSources();
    const clock = { t: RECORDED_AT };
    const server = await startServer(config(EDGE, { reference }, 84532), undefined, {
      ...QUICK,
      fetch: src.fetch,
      now: () => clock.t,
    });
    running.push(server);
    expect(await (await fetch(`${server.url}/reference`, { headers: DE })).json()).toMatchObject({ state: 'fresh' });

    src.set({ api: 'hang', rpc: 'hang' });
    clock.t += REFRESH_MS;
    const { res, ms } = await timed(fetch(`${server.url}/reference`, { headers: DE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      state: 'stale',
      fetchedAt: '2026-12-07T14:02:23Z',
      entries: [
        { stock: 'TSLAc', stale: true, token: { symbol: 'TSLAc' }, nav: { value: '371.335', from: 'eth_call' } },
      ],
    });
    expect(ms).toBeLessThan(3_000);
  });

  it('refuses to start, in one clear line, when its port is taken', async () => {
    const first = await start(EDGE);
    const port = Number(new URL(first.url).port);
    await expect(startServer({ ...config(EDGE), port })).rejects.toThrow(
      `127.0.0.1:${port} is in use: stop the other server or set PORT`,
    );
  });
});
