import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { LOCAL_CHAIN_ID, caip2, createBaseAdapter } from '@riw/adapter-base';
import { createPublicClient, http } from 'viem';
import { baseSepolia, foundry } from 'viem/chains';
import { createApp } from './app.ts';
import type { ServerConfig } from './config.ts';
import { parseCountryCsv } from './geo/dbip.ts';
import { createCountryResolver } from './geo/resolve.ts';

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/** Starts the HTTP server. The chain client is read-only: this server holds no wallet and no key. */
export async function startServer(config: ServerConfig): Promise<RunningServer> {
  const db = config.geo.dbPath === undefined ? undefined : parseCountryCsv(readFileSync(config.geo.dbPath, 'utf8'));
  const resolveCountry = createCountryResolver({
    ...(config.geo.edgeHeader === undefined ? {} : { edgeHeader: config.geo.edgeHeader }),
    ...(db === undefined ? {} : { db }),
    trustedProxies: config.geo.trustedProxies,
  });

  const chain = config.deployment.chainId === LOCAL_CHAIN_ID ? foundry : baseSepolia;
  const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const adapter = createBaseAdapter({ publicClient, escrow: config.deployment.escrow });
  const app = createApp({ resolveCountry, status: adapter, chain: caip2(chain.id) });

  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => {
      resolve(s);
    });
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
