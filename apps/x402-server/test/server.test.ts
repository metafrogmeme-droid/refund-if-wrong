// The real HTTP server on a local socket. Nothing here reaches a chain: these routes never read it.
import { fileURLToPath } from 'node:url';
import { NO_US_NOTICE } from '@riw/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.ts';
import { type RunningServer, startServer } from '../src/server.ts';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const DB_PATH = fileURLToPath(new URL('./fixtures/country-ranges.csv', import.meta.url));

function config(geo: ServerConfig['geo']): ServerConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    geo,
    rpcUrl: 'http://127.0.0.1:1',
    deployment: {
      chainId: 31337,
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
afterEach(async () => {
  await Promise.all(running.map((s) => s.close()));
  running = [];
});

async function start(geo: ServerConfig['geo']): Promise<RunningServer> {
  const server = await startServer(config(geo));
  running.push(server);
  return server;
}

describe('startServer', () => {
  it('binds to localhost and blocks a client the IP database does not know (loopback): fail closed', async () => {
    const server = await start({ dbPath: DB_PATH, trustedProxies: 0 });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await fetch(`${server.url}/notice`);
    expect(res.status).toBe(451);
    expect(res.headers.get('x-notice')).toBe(NO_US_NOTICE);
  });

  it('uses a configured trusted edge header', async () => {
    const server = await start({ edgeHeader: 'cf-ipcountry', trustedProxies: 0 });
    expect((await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'DE' } })).status).toBe(200);
    expect((await fetch(`${server.url}/notice`, { headers: { 'cf-ipcountry': 'US' } })).status).toBe(451);
    expect((await fetch(`${server.url}/notice`)).status).toBe(451);
  });
});
