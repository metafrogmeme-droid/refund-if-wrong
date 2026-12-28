import { BASE_SEPOLIA_PUBLIC_RPC, type Deployment, LOCAL_CHAIN_ID, parseDeployment } from '@riw/adapter-base';
import { EDGE_HEADERS, type EdgeHeader } from './geo/resolve.ts';
import { BASE_PUBLIC_RPC } from './reference/chainlink.ts';
import type { ReferenceSettings } from './reference/service.ts';
import { BASE_MAINNET_STOCKS } from './reference/stocks.ts';

/** The country sources a host can state in GEO_SOURCE. There is no value that switches the geo gate off. */
export const GEO_SOURCES = ['ip-database', 'edge-header'] as const;

/**
 * Where the geo gate gets a visitor's country from. The host states exactly one source (decided 6 Dec 2026); nothing
 * is inferred from the other settings. Whatever the source, a visitor whose country it cannot tell gets 451.
 */
export type GeoConfig =
  | { source: 'ip-database'; dbPath: string; trustedProxies: number }
  | { source: 'edge-header'; edgeHeader: EdgeHeader; trustedProxies: number };

export interface ServerConfig {
  /** Listen address. Default 127.0.0.1: nothing is exposed unless someone asks for it. */
  host: string;
  port: number;
  geo: GeoConfig;
  /** Addresses only (deployments/<chain>.json). Never a key. */
  deployment: Deployment;
  rpcUrl: string;
  /** The buyer page directory (apps/web, after `pnpm build:web`). Unset: no page, API only. */
  webDir?: string;
  /** R2: reference data from Base mainnet, read-only, beside each call. Unset: no /reference route. */
  reference?: ReferenceSettings;
  /** Recording mode (28 Dec 2026): the page is marked to show no stock symbol, for the public video. Unset: off. */
  recording?: true;
}

function integer(value: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  const n = Number(value);
  if (n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

const ONE_SOURCE = 'the geo gate reads one country source';

/** The stated country source and its one setting. The other source's setting is refused, not ignored. */
function loadGeo(env: Record<string, string | undefined>): GeoConfig {
  const stated = (env.GEO_SOURCE ?? '').toLowerCase();
  const dbPath = env.GEO_DB_PATH === '' ? undefined : env.GEO_DB_PATH;
  const edgeHeader = env.GEO_EDGE_HEADER === '' ? undefined : env.GEO_EDGE_HEADER?.toLowerCase();
  if (stated === '') {
    throw new Error(
      `no country source: set GEO_SOURCE to ${GEO_SOURCES.join(' or ')} (it is stated, never inferred from other settings)`,
    );
  }
  const source = GEO_SOURCES.find((s) => s === stated);
  if (source === undefined) throw new Error(`GEO_SOURCE must be one of ${GEO_SOURCES.join(', ')}`);
  const trustedProxies = integer(env.TRUST_PROXY, 'TRUST_PROXY', 0, 0, 5);

  if (source === 'ip-database') {
    if (dbPath === undefined) throw new Error('GEO_SOURCE=ip-database needs GEO_DB_PATH (the DB-IP Lite country CSV)');
    if (edgeHeader !== undefined) throw new Error(`${ONE_SOURCE}: with GEO_SOURCE=ip-database, unset GEO_EDGE_HEADER`);
    return { source, dbPath, trustedProxies };
  }
  if (edgeHeader === undefined) {
    throw new Error(`GEO_SOURCE=edge-header needs GEO_EDGE_HEADER (one of ${EDGE_HEADERS.join(', ')})`);
  }
  const known = EDGE_HEADERS.find((h) => h === edgeHeader);
  if (known === undefined) throw new Error(`GEO_EDGE_HEADER must be one of ${EDGE_HEADERS.join(', ')}`);
  if (dbPath !== undefined) throw new Error(`${ONE_SOURCE}: with GEO_SOURCE=edge-header, unset GEO_DB_PATH`);
  return { source, edgeHeader: known, trustedProxies };
}

/** One line for the operator at startup: the stated country source, without any path. */
export function describeGeo(geo: GeoConfig): string {
  const source = geo.source === 'edge-header' ? `edge-header (${geo.edgeHeader})` : geo.source;
  const proxies = `${geo.trustedProxies} trusted ${geo.trustedProxies === 1 ? 'proxy' : 'proxies'}`;
  return `country source: ${source}, ${proxies}; US persons and unknown locations get 451`;
}

/**
 * R2 (approved on 7 Dec 2026, read-only), with the stock picker (12 Dec 2026): REFERENCE_DATA=on shows reference data
 * beside each call, for the stock the call is tagged with, from the built-in list of stocks and their tokens on Base
 * mainnet (reference/stocks.ts). Off unless set. Calls still settle on the mock feed. REFERENCE_RPC_URL is a Base
 * mainnet endpoint (default: Base's public one).
 */
function loadReference(env: Record<string, string | undefined>): ReferenceSettings | undefined {
  if ((env.REFERENCE_TOKENS ?? '') !== '') {
    throw new Error(
      'REFERENCE_TOKENS was replaced by REFERENCE_DATA=on: the stocks and their token addresses are built in (apps/x402-server/README.md, "Reference data")',
    );
  }
  const value = (env.REFERENCE_DATA ?? '').trim().toLowerCase();
  if (value !== '' && value !== 'on' && value !== 'off')
    throw new Error('REFERENCE_DATA must be on or off (unset: off)');
  const rpc = env.REFERENCE_RPC_URL ?? '';
  if (value !== 'on') {
    if (rpc !== '') throw new Error('REFERENCE_RPC_URL needs REFERENCE_DATA=on');
    return undefined;
  }
  const rpcUrl = rpc === '' ? BASE_PUBLIC_RPC : rpc;
  if (!/^https:\/\/[^\s/]+/.test(rpcUrl)) throw new Error('REFERENCE_RPC_URL must be an https URL');
  return { stocks: BASE_MAINNET_STOCKS, rpcUrl };
}

/**
 * Recording mode (decided on 28 Dec 2026: the public video names no real ticker). RECORDING=on marks the page, which
 * then shows no stock symbol and no company name. Reference data is refused with it: its block names the stock's
 * token. Off unless set.
 */
function loadRecording(env: Record<string, string | undefined>, reference: ReferenceSettings | undefined): boolean {
  const value = (env.RECORDING ?? '').trim().toLowerCase();
  if (value !== '' && value !== 'on' && value !== 'off') throw new Error('RECORDING must be on or off (unset: off)');
  if (value !== 'on') return false;
  if (reference !== undefined) {
    throw new Error(
      'RECORDING=on needs REFERENCE_DATA off: the reference data names the stock beside each call (apps/x402-server/README.md, "Recording mode")',
    );
  }
  return true;
}

/** One line for the operator at startup, naming no stock. */
export function describeRecording(recording: boolean): string {
  return recording
    ? 'recording mode: on (the page shows no stock symbol; reference data is off)'
    : 'recording mode: off';
}

/** One line for the operator at startup. Never the endpoint: its URL can hold an API key. */
export function describeReference(reference: ReferenceSettings | undefined): string {
  if (reference === undefined) return 'reference data: off';
  const n = reference.stocks.length;
  const first = reference.stocks[0]?.stock ?? '-';
  return `reference data (Base mainnet, read-only): ${String(n)} ${n === 1 ? 'stock' : 'stocks'}, ${first} by default; no signing key, nothing signed or sent`;
}

/**
 * Reads the server's settings from environment variables. Nothing here reads, accepts or needs a key (the demo
 * signing key has its own loader, demoKey.ts). It refuses to start without a stated country source, and it refuses
 * deployments on any chain but Base Sepolia or a local anvil.
 */
export function loadConfig(env: Record<string, string | undefined>, readText: (path: string) => string): ServerConfig {
  const deploymentFile = env.DEPLOYMENT_FILE;
  if (deploymentFile === undefined || deploymentFile === '') {
    throw new Error('DEPLOYMENT_FILE is required (e.g. deployments/base-sepolia.json, see docs/DEPLOY.md)');
  }
  const geo = loadGeo(env);

  const deployment = parseDeployment(readText(deploymentFile));
  const rpcUrl =
    env.RPC_URL !== undefined && env.RPC_URL !== ''
      ? env.RPC_URL
      : deployment.chainId === LOCAL_CHAIN_ID
        ? 'http://127.0.0.1:8545'
        : BASE_SEPOLIA_PUBLIC_RPC;
  if (!/^https?:\/\//.test(rpcUrl)) throw new Error('RPC_URL must be an http(s) URL');
  const reference = loadReference(env);
  const recording = loadRecording(env, reference);

  return {
    host: env.HOST !== undefined && env.HOST !== '' ? env.HOST : '127.0.0.1',
    port: integer(env.PORT, 'PORT', 8402, 0, 65535),
    geo,
    deployment,
    rpcUrl,
    ...(env.WEB_DIR !== undefined && env.WEB_DIR !== '' ? { webDir: env.WEB_DIR } : {}),
    ...(reference === undefined ? {} : { reference }),
    ...(recording ? { recording: true as const } : {}),
  };
}
