import { BASE_SEPOLIA_PUBLIC_RPC, type Deployment, LOCAL_CHAIN_ID, parseDeployment } from '@riw/adapter-base';
import { EDGE_HEADERS, type EdgeHeader } from './geo/resolve.ts';

export interface ServerConfig {
  /** Listen address. Default 127.0.0.1: nothing is exposed unless someone asks for it. */
  host: string;
  port: number;
  geo: { edgeHeader?: EdgeHeader; dbPath?: string; trustedProxies: number };
  /** Addresses only (deployments/<chain>.json). Never a key. */
  deployment: Deployment;
  rpcUrl: string;
  /** The buyer page directory (apps/web, after `pnpm build:web`). Unset: no page, API only. */
  webDir?: string;
}

function integer(value: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  const n = Number(value);
  if (n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

/**
 * Reads the server's settings from environment variables. Nothing here reads, accepts or needs a key: this server
 * only reads the chain (M5a). It refuses to start without a country source, since it would otherwise block everyone,
 * and it refuses deployments on any chain but Base Sepolia or a local anvil.
 */
export function loadConfig(env: Record<string, string | undefined>, readText: (path: string) => string): ServerConfig {
  const deploymentFile = env.DEPLOYMENT_FILE;
  if (deploymentFile === undefined || deploymentFile === '') {
    throw new Error('DEPLOYMENT_FILE is required (e.g. deployments/base-sepolia.json, see docs/DEPLOY.md)');
  }

  let edgeHeader: EdgeHeader | undefined;
  if (env.GEO_EDGE_HEADER !== undefined && env.GEO_EDGE_HEADER !== '') {
    const name = env.GEO_EDGE_HEADER.toLowerCase();
    const known = EDGE_HEADERS.find((h) => h === name);
    if (known === undefined) throw new Error(`GEO_EDGE_HEADER must be one of ${EDGE_HEADERS.join(', ')}`);
    edgeHeader = known;
  }
  const dbPath = env.GEO_DB_PATH === '' ? undefined : env.GEO_DB_PATH;
  if (edgeHeader === undefined && dbPath === undefined) {
    throw new Error('no country source: set GEO_DB_PATH (DB-IP Lite country CSV) or GEO_EDGE_HEADER');
  }
  const trustedProxies = integer(env.TRUST_PROXY, 'TRUST_PROXY', 0, 0, 5);

  const deployment = parseDeployment(readText(deploymentFile));
  const rpcUrl =
    env.RPC_URL !== undefined && env.RPC_URL !== ''
      ? env.RPC_URL
      : deployment.chainId === LOCAL_CHAIN_ID
        ? 'http://127.0.0.1:8545'
        : BASE_SEPOLIA_PUBLIC_RPC;
  if (!/^https?:\/\//.test(rpcUrl)) throw new Error('RPC_URL must be an http(s) URL');

  return {
    host: env.HOST !== undefined && env.HOST !== '' ? env.HOST : '127.0.0.1',
    port: integer(env.PORT, 'PORT', 8402, 0, 65535),
    geo: {
      ...(edgeHeader === undefined ? {} : { edgeHeader }),
      ...(dbPath === undefined ? {} : { dbPath }),
      trustedProxies,
    },
    deployment,
    rpcUrl,
    ...(env.WEB_DIR !== undefined && env.WEB_DIR !== '' ? { webDir: env.WEB_DIR } : {}),
  };
}
