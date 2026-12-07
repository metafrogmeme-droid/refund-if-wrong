// R3 (7 Dec 2026): `pnpm demo`, the judges' one command (README.md, "For judges"). The root script builds the page,
// then this starts the server on Base Sepolia with the R2 reference data on. It holds no key: nothing is signed or
// sent, and quotes answer 503. Before anything starts, it names every setting that is missing, all at once.
import { isAbsolute, join } from 'node:path';
import { BASE_SEPOLIA_CHAIN_ID, parseDeployment } from '@riw/adapter-base';
import { DISCLAIMER } from '@riw/core';
import { type ServerConfig, describeGeo, describeReference, loadConfig } from './config.ts';
import type { RunningServer } from './server.ts';

/** The demo's own settings, committed: no key, and no country source (whoever runs the demo states it). */
export const DEMO_SETTINGS_FILE = 'apps/x402-server/demo.env';

/** The demo signing key's settings. The demo never reads them, and does not start while one is set. */
const KEY_SETTINGS = ['DEMO_SIGNING_KEY_FILE', 'DEMO_SIGNING_KEY'] as const;
/** Settings that name a file or a directory. Relative ones start at the repository root. */
const PATHS = ['DEPLOYMENT_FILE', 'GEO_DB_PATH', 'WEB_DIR'] as const;
const SETTING = /^([A-Z][A-Z0-9_]*)=(.*)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface DemoIo {
  out(line: string): void;
  err(line: string): void;
}

export interface DemoDeps {
  /** The repository root: the settings file and relative paths are found from it. */
  repoRoot: string;
  readText(path: string): string;
  exists(path: string): boolean;
  /** Starts the server. The demo passes no wallets: it holds no key. */
  start(config: ServerConfig): Promise<RunningServer>;
}

export interface DemoResult {
  /** 0 started; 1 a setting is missing or wrong; 2 blocked by a rule (a key, or a chain other than Base Sepolia). */
  code: number;
  server?: RunningServer;
}

type Settings = Record<string, string | undefined>;

const given = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

/**
 * Reads the settings file: NAME=value lines, `#` comments and blank lines. No quotes, no expansion, nothing run. A
 * name that holds a key is refused, and its value is never repeated.
 */
export function parseSettings(text: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const where = `${DEMO_SETTINGS_FILE} line ${i + 1}`;
    const [, name, value = ''] = SETTING.exec(line) ?? [];
    if (name === undefined) throw new Error(`${where}: expected NAME=value`);
    if (name.includes('KEY')) throw new Error(`${where}: the demo holds no key, so this file names none (${name})`);
    if (Object.hasOwn(settings, name)) throw new Error(`${where}: ${name} is set twice`);
    settings[name] = value.trim();
  }
  return settings;
}

/** The file's settings under the environment's: a variable set (not empty) in the environment wins. */
function merge(file: Record<string, string>, env: Settings, repoRoot: string): Settings {
  const settings: Settings = { ...file };
  for (const [name, value] of Object.entries(env)) if (given(value) !== undefined) settings[name] = value;
  for (const name of PATHS) {
    const path = given(settings[name]);
    if (path !== undefined && !isAbsolute(path)) settings[name] = join(repoRoot, path);
  }
  return settings;
}

/** The deployment's mock feeds, to pair in REFERENCE_TOKENS; nothing when the file is not there or not valid. */
function mockFeeds(path: string | undefined, deps: DemoDeps): string {
  if (path === undefined || !deps.exists(path)) return '';
  try {
    const { feeds } = parseDeployment(deps.readText(path));
    return ` The deployment's mock feeds: ${feeds.map((f) => `${f.address} (${f.label})`).join(', ')}.`;
  } catch {
    return '';
  }
}

/**
 * REFERENCE_TOKENS may name the token alone, as the committed demo.env does (decided on 7 Dec 2026): the demo pairs it
 * with the deployment's first mock feed, the one its calls settle on. A <mock feed>=<token> list is used as it is, and
 * the server's own rules for REFERENCE_TOKENS do not change.
 */
function pairWithMockFeed(s: Settings, deps: DemoDeps): Settings {
  const token = given(s.REFERENCE_TOKENS)?.trim();
  const path = given(s.DEPLOYMENT_FILE);
  if (token === undefined || path === undefined || !ADDRESS.test(token)) return s;
  try {
    // parseDeployment lists 1 to 8 feeds, so there is a first one.
    const [first] = parseDeployment(deps.readText(path)).feeds;
    return first === undefined ? s : { ...s, REFERENCE_TOKENS: `${first.address}=${token}` };
  } catch {
    return s; // loadConfig then names what is wrong with the deployment file
  }
}

/** One line per setting that is missing, or names a file that is not there. Empty: the demo can start. */
function missing(s: Settings, deps: DemoDeps): string[] {
  const lines: string[] = [];
  const source = given(s.GEO_SOURCE);
  if (source === undefined) {
    lines.push(
      "GEO_SOURCE: not set. State where a visitor's country comes from: ip-database (with GEO_DB_PATH) or edge-header (with GEO_EDGE_HEADER). It has no default.",
    );
  } else if (source.toLowerCase() === 'ip-database') {
    const db = given(s.GEO_DB_PATH);
    if (db === undefined) {
      lines.push(
        'GEO_DB_PATH: not set. With ip-database it names the DB-IP Lite country CSV, a free download (apps/x402-server/README.md, "The country database").',
      );
    } else if (!deps.exists(db)) lines.push(`GEO_DB_PATH: no file at ${db}.`);
  } else if (source.toLowerCase() === 'edge-header') {
    if (given(s.GEO_EDGE_HEADER) === undefined) {
      lines.push(
        'GEO_EDGE_HEADER: not set. With edge-header it is cf-ipcountry or x-vercel-ip-country, and only behind a host that sets it.',
      );
    }
  } else {
    lines.push(`GEO_SOURCE: "${source}" is neither ip-database nor edge-header. There is no other value.`);
  }

  const deployment = given(s.DEPLOYMENT_FILE);
  if (deployment === undefined) {
    lines.push('DEPLOYMENT_FILE: not set. It names the Base Sepolia deployment, deployments/base-sepolia.json.');
  } else if (!deps.exists(deployment)) {
    lines.push(
      `DEPLOYMENT_FILE: no file at ${deployment}. The Base Sepolia deployment is recorded there after the deploy (docs/DEPLOY.md step 6).`,
    );
  }

  if (given(s.REFERENCE_TOKENS) === undefined) {
    lines.push(
      `REFERENCE_TOKENS: not set. The demo shows reference data beside each call: pair a mock feed of the deployment with a token on Base mainnet, as <mock feed>=<token> (apps/x402-server/README.md, "Reference data").${mockFeeds(deployment, deps)}`,
    );
  }

  const web = given(s.WEB_DIR);
  if (web === undefined) {
    lines.push('WEB_DIR: not set. It names the buyer page, apps/web.');
  } else if (!deps.exists(join(web, 'index.html')) || !deps.exists(join(web, 'dist', 'main.js'))) {
    lines.push(`WEB_DIR: the page in ${web} is not built: run pnpm build:web (pnpm demo runs it first).`);
  }
  return lines;
}

/** What the operator sees once it runs: where, on which chain, what is mock and what is real. */
function started(config: ServerConfig, url: string): string[] {
  return [
    `demo: ${url} on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}). No key: nothing is signed or sent, and quotes answer 503.`,
    `mock: calls settle on the MOCK FEED (synthetic, not market data): ${config.deployment.feeds.map((f) => f.label).join(', ')}`,
    describeReference(config.reference),
    describeGeo(config.geo),
    'a browser on this machine gets 451: the gate cannot place a local address, and there is no bypass (docs/DEMO.md step 3 reaches the page through a tunnel)',
    'seller agent: not started. It is a dry run by default; its live mode (Base Sepolia only) is off unless --live is given.',
  ];
}

/** One line, and nothing started. */
function fail(io: DemoIo, error: unknown): DemoResult {
  const reason = error instanceof Error ? error.message.split('\n')[0] : undefined;
  io.err(`demo: ${(reason ?? 'unknown error').replace(/\.$/, '')}. Nothing was started.`);
  return { code: 1 };
}

/**
 * The demo, from the settings to a running server. It never reads a key: with the demo signing key's settings set it
 * is blocked before it reads anything. Base Sepolia (84532) only; the R2 reference data is required.
 */
export async function runDemo(env: Settings, io: DemoIo, deps: DemoDeps): Promise<DemoResult> {
  io.out(DISCLAIMER);
  const key = KEY_SETTINGS.find((name) => given(env[name]) !== undefined);
  if (key !== undefined) {
    io.err(
      `Blocked by your rule: the demo holds no key and signs nothing, so it does not start with ${key} set. Unset it; the recording runs pnpm --filter @riw/x402-server start. Nothing was started.`,
    );
    return { code: 2 };
  }

  let settings: Settings;
  try {
    settings = merge(parseSettings(deps.readText(join(deps.repoRoot, DEMO_SETTINGS_FILE))), env, deps.repoRoot);
  } catch (error) {
    return fail(io, error);
  }
  const lines = missing(settings, deps);
  if (lines.length > 0) {
    io.err('demo: nothing was started. Set these first (README.md, "For judges"):');
    for (const line of lines) io.err(`- ${line}`);
    return { code: 1 };
  }

  let config: ServerConfig;
  try {
    config = loadConfig(pairWithMockFeed(settings, deps), (path) => deps.readText(path));
  } catch (error) {
    return fail(io, error);
  }
  if (config.deployment.chainId !== BASE_SEPOLIA_CHAIN_ID) {
    io.err(
      `Blocked by your rule: the demo runs on Base Sepolia (${BASE_SEPOLIA_CHAIN_ID}) only, not on chain ${config.deployment.chainId}. Nothing was started.`,
    );
    return { code: 2 };
  }

  let server: RunningServer;
  try {
    server = await deps.start(config);
  } catch (error) {
    return fail(io, error);
  }
  for (const line of started(config, server.url)) io.out(line);
  return { code: 0, server };
}
