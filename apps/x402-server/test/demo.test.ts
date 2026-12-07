// R3 (7 Dec 2026): `pnpm demo`, the judges' one command. Base Sepolia only, no key, the R2 reference data on, and every
// missing setting named before anything starts. The unit tests use fakes; the last test runs the real server with no
// network at all. Nothing here reaches the network.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISCLAIMER } from '@riw/core';
import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.ts';
import { DEMO_SETTINGS_FILE, type DemoDeps, parseSettings, runDemo } from '../src/demo.ts';
import { startServer } from '../src/server.ts';
import { TSLA } from './fixtures/reference.ts';

const ROOT = '/repo';
const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const FEED = A(7);
const TOKEN = TSLA.token.toLowerCase();
/**
 * The token the committed demo.env names (decided on 7 Dec 2026): the most liquid tokenized stock on Base with a NAV
 * feed, shown beside the deployment's first mock feed. That day's draft PR says how it was chosen.
 */
const CHOSEN = '0xb20000000000000000000078ee7ce2fE4908108C';

/** A Base Sepolia deployment with synthetic addresses: nothing is deployed. */
const deployment = (chainId = 84532) =>
  JSON.stringify({
    chainId,
    escrow: A(1),
    usdc: A(2),
    seller: A(3),
    quoteSigner: A(4),
    pusher: A(5),
    owner: A(6),
    feeds: [{ address: FEED, label: 'STOCK-A / USD' }],
    deployBlock: '1',
  });

/** The committed settings file, as a fresh clone has it. */
const COMMITTED = readFileSync(fileURLToPath(new URL('../demo.env', import.meta.url)), 'utf8');

/** The same settings with no reference pairing yet, whatever the committed file holds by then. */
const SETTINGS = [
  'DEPLOYMENT_FILE=deployments/base-sepolia.json',
  'WEB_DIR=apps/web',
  'HOST=127.0.0.1',
  'PORT=8402',
  'GEO_SOURCE=',
  'GEO_DB_PATH=',
  'REFERENCE_TOKENS=',
].join('\n');

const AT = {
  settings: `${ROOT}/${DEMO_SETTINGS_FILE}`,
  deployment: `${ROOT}/deployments/base-sepolia.json`,
  shell: `${ROOT}/apps/web/index.html`,
  script: `${ROOT}/apps/web/dist/main.js`,
};

/** Everything a run needs once the deployment is recorded and the page is built. */
const READY = {
  [AT.settings]: SETTINGS,
  [AT.deployment]: deployment(),
  [AT.shell]: '<html></html>',
  [AT.script]: '',
};

const GOOD = {
  GEO_SOURCE: 'edge-header',
  GEO_EDGE_HEADER: 'cf-ipcountry',
  REFERENCE_TOKENS: `${FEED}=${TOKEN}`,
};

function fakes(files: Record<string, string>, start?: (config: ServerConfig) => Promise<never>) {
  const read: string[] = [];
  const started: ServerConfig[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const deps: DemoDeps = {
    repoRoot: ROOT,
    readText(path) {
      read.push(path);
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
      return text;
    },
    exists: (path) => path in files,
    start:
      start ??
      ((config) => {
        started.push(config);
        return Promise.resolve({ url: `http://${config.host}:${config.port}`, close: () => Promise.resolve() });
      }),
  };
  const io = {
    out: (line: string) => out.push(line),
    err: (line: string) => err.push(line),
  };
  return { deps, io, read, started, out, err };
}

describe('the settings file (apps/x402-server/demo.env)', () => {
  it('reads NAME=value lines, and skips comments and blank lines', () => {
    expect(
      parseSettings('# a comment\n\nDEPLOYMENT_FILE=deployments/base-sepolia.json\r\nREFERENCE_TOKENS=\n'),
    ).toEqual({
      DEPLOYMENT_FILE: 'deployments/base-sepolia.json',
      REFERENCE_TOKENS: '',
    });
  });

  it.each(['export PORT=8402', 'port=8402', 'PORT', 'PORT = 8402'])('refuses %j, with its line number', (line) => {
    expect(() => parseSettings(`HOST=127.0.0.1\n${line}`)).toThrow(
      'apps/x402-server/demo.env line 2: expected NAME=value',
    );
  });

  it('refuses a setting given twice', () => {
    expect(() => parseSettings('PORT=8402\nPORT=8403')).toThrow('apps/x402-server/demo.env line 2: PORT is set twice');
  });

  it.each(['DEMO_SIGNING_KEY_FILE', 'DEMO_SIGNING_KEY', 'SELLER_KEY_FILE', 'SELLER_KEY'])(
    'names no key: %s is refused, and its value is not repeated',
    (name) => {
      const parse = () => parseSettings(`${name}=/home/operator/riw-keys/x402-demo.key`);
      expect(parse).toThrow(
        `apps/x402-server/demo.env line 1: the demo holds no key, so this file names none (${name})`,
      );
      expect(parse).not.toThrow(/riw-keys/);
    },
  );

  it('as committed: the Base Sepolia deployment file, the page, this machine only, and no key', () => {
    const settings = parseSettings(COMMITTED);
    expect(settings).toMatchObject({
      DEPLOYMENT_FILE: 'deployments/base-sepolia.json',
      WEB_DIR: 'apps/web',
      HOST: '127.0.0.1',
      PORT: '8402',
    });
    expect(Object.keys(settings)).toContain('REFERENCE_TOKENS');
    expect(Object.keys(settings).filter((name) => name.includes('KEY'))).toEqual([]);
    expect(COMMITTED).not.toMatch(/[0-9a-f]{64}/i);
    expect(COMMITTED).not.toMatch(/[\w.%+-]+@[\w-]+\.[a-z]{2,}/i);
  });

  it('as committed: names the reference token alone, a checksummed address, for the demo to pair with the mock feed', () => {
    expect(parseSettings(COMMITTED).REFERENCE_TOKENS).toBe(CHOSEN);
    expect(getAddress(CHOSEN)).toBe(CHOSEN);
  });

  it('as committed: states no country source, which whoever runs the demo states (no default, no bypass)', () => {
    const settings = parseSettings(COMMITTED);
    expect(settings.GEO_SOURCE).toBe('');
    expect(settings.GEO_DB_PATH ?? '').toBe('');
    expect(settings.GEO_EDGE_HEADER ?? '').toBe('');
    expect(settings.TRUST_PROXY ?? '0').toBe('0');
  });
});

describe('runDemo: every missing setting at once, and nothing started', () => {
  it('on a fresh clone with nothing set: says what is missing, all of it, and starts nothing', async () => {
    const { deps, io, out, err, started } = fakes({ [AT.settings]: COMMITTED, [AT.shell]: '', [AT.script]: '' });
    expect(await runDemo({}, io, deps)).toEqual({ code: 1 });
    expect(out).toEqual([DISCLAIMER]);
    expect(err[0]).toBe('demo: nothing was started. Set these first (README.md, "For judges"):');
    expect(err).toContain(
      "- GEO_SOURCE: not set. State where a visitor's country comes from: ip-database (with GEO_DB_PATH) or edge-header (with GEO_EDGE_HEADER). It has no default.",
    );
    expect(err).toContain(
      `- DEPLOYMENT_FILE: no file at ${AT.deployment}. The Base Sepolia deployment is recorded there after the deploy (docs/DEPLOY.md step 6).`,
    );
    expect(started).toEqual([]);
  });

  it('on a fresh clone as committed: the reference token is named, so only the country source and the deployment are missing', async () => {
    const { deps, io, err, started } = fakes({ [AT.settings]: COMMITTED, [AT.shell]: '', [AT.script]: '' });
    expect(await runDemo({}, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: nothing was started. Set these first (README.md, "For judges"):',
      "- GEO_SOURCE: not set. State where a visitor's country comes from: ip-database (with GEO_DB_PATH) or edge-header (with GEO_EDGE_HEADER). It has no default.",
      `- DEPLOYMENT_FILE: no file at ${AT.deployment}. The Base Sepolia deployment is recorded there after the deploy (docs/DEPLOY.md step 6).`,
    ]);
    expect(started).toEqual([]);
  });

  it('names REFERENCE_TOKENS when it is empty, with the mock feeds of the deployment to pair', async () => {
    const { deps, io, err, started } = fakes(READY);
    expect(await runDemo({ ...GOOD, REFERENCE_TOKENS: '' }, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: nothing was started. Set these first (README.md, "For judges"):',
      `- REFERENCE_TOKENS: not set. The demo shows reference data beside each call: pair a mock feed of the deployment with a token on Base mainnet, as <mock feed>=<token> (apps/x402-server/README.md, "Reference data"). The deployment's mock feeds: ${FEED} (STOCK-A / USD).`,
    ]);
    expect(started).toEqual([]);
  });

  it.each([
    [
      { GEO_SOURCE: 'ip-database' },
      '- GEO_DB_PATH: not set. With ip-database it names the DB-IP Lite country CSV, a free download (apps/x402-server/README.md, "The country database").',
    ],
    [
      { GEO_SOURCE: 'ip-database', GEO_DB_PATH: '/data/dbip-country-lite.csv' },
      '- GEO_DB_PATH: no file at /data/dbip-country-lite.csv.',
    ],
    [
      { GEO_SOURCE: 'edge-header' },
      '- GEO_EDGE_HEADER: not set. With edge-header it is cf-ipcountry or x-vercel-ip-country, and only behind a host that sets it.',
    ],
    [
      { GEO_SOURCE: 'nowhere' },
      '- GEO_SOURCE: "nowhere" is neither ip-database nor edge-header. There is no other value.',
    ],
  ])('with %j: %s', async (geo, line) => {
    const { deps, io, err, started } = fakes(READY);
    expect(await runDemo({ REFERENCE_TOKENS: GOOD.REFERENCE_TOKENS, ...geo }, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual(['demo: nothing was started. Set these first (README.md, "For judges"):', line]);
    expect(started).toEqual([]);
  });

  it('names a page that is not built yet', async () => {
    const unbuilt = Object.fromEntries(Object.entries(READY).filter(([path]) => path !== AT.script));
    const { deps, io, err, started } = fakes(unbuilt);
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: nothing was started. Set these first (README.md, "For judges"):',
      `- WEB_DIR: the page in ${ROOT}/apps/web is not built: run pnpm build:web (pnpm demo runs it first).`,
    ]);
    expect(started).toEqual([]);
  });

  it('names the deployment file and the page when the settings file leaves them empty', async () => {
    const blank = SETTINGS.replace('DEPLOYMENT_FILE=deployments/base-sepolia.json', 'DEPLOYMENT_FILE=').replace(
      'WEB_DIR=apps/web',
      'WEB_DIR=',
    );
    const { deps, io, err, started } = fakes({ ...READY, [AT.settings]: blank });
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: nothing was started. Set these first (README.md, "For judges"):',
      '- DEPLOYMENT_FILE: not set. It names the Base Sepolia deployment, deployments/base-sepolia.json.',
      '- WEB_DIR: not set. It names the buyer page, apps/web.',
    ]);
    expect(started).toEqual([]);
  });

  it('lists no mock feeds to pair when the deployment file is not valid (it is named on its own once the rest is set)', async () => {
    const { deps, io, err } = fakes({ ...READY, [AT.deployment]: '{ "chainId": 84532 }' });
    expect(await runDemo({ ...GOOD, REFERENCE_TOKENS: '' }, io, deps)).toEqual({ code: 1 });
    expect(err[1]).toMatch(/^- REFERENCE_TOKENS: not set\. .*, "Reference data"\)\.$/);

    const next = fakes({ ...READY, [AT.deployment]: '{ "chainId": 84532 }' });
    expect(await runDemo(GOOD, next.io, next.deps)).toEqual({ code: 1 });
    expect(next.err).toEqual(['demo: deployment: deployBlock must be a decimal string. Nothing was started.']);
  });
});

describe('runDemo: the rules', () => {
  it.each(['DEMO_SIGNING_KEY_FILE', 'DEMO_SIGNING_KEY'])(
    'holds no key: with %s set it is blocked, reads nothing and starts nothing',
    async (name) => {
      const { deps, io, read, err, started } = fakes(READY);
      expect(await runDemo({ ...GOOD, [name]: '/home/operator/riw-keys/x402-demo.key' }, io, deps)).toEqual({
        code: 2,
      });
      expect(err).toEqual([
        `Blocked by your rule: the demo holds no key and signs nothing, so it does not start with ${name} set. Unset it; the recording runs pnpm --filter @riw/x402-server start. Nothing was started.`,
      ]);
      expect(read).toEqual([]);
      expect(started).toEqual([]);
    },
  );

  it('runs on Base Sepolia only: a deployment on a local test chain is blocked, and nothing starts', async () => {
    const { deps, io, err, started } = fakes({ ...READY, [AT.deployment]: deployment(31337) });
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 2 });
    expect(err).toEqual([
      'Blocked by your rule: the demo runs on Base Sepolia (84532) only, not on chain 31337. Nothing was started.',
    ]);
    expect(started).toEqual([]);
  });

  it('a deployment on Base mainnet is refused even before that', async () => {
    const { deps, io, err, started } = fakes({ ...READY, [AT.deployment]: deployment(8453) });
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: chain 8453 is not allowed: this adapter only runs on Base Sepolia (84532) or a local anvil (31337). Nothing was started.',
    ]);
    expect(started).toEqual([]);
  });

  it('a malformed setting is one clear line, and nothing starts', async () => {
    const { deps, io, err, started } = fakes(READY);
    expect(await runDemo({ ...GOOD, REFERENCE_TOKENS: 'STOCK-A' }, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual([
      'demo: REFERENCE_TOKENS: each entry is <mock feed>=<token>, two addresses, comma-separated. Nothing was started.',
    ]);
    expect(started).toEqual([]);
  });

  it('a settings file that is not NAME=value lines is one clear line, and nothing starts', async () => {
    const { deps, io, err, started } = fakes({ ...READY, [AT.settings]: 'PORT 8402' });
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual(['demo: apps/x402-server/demo.env line 1: expected NAME=value. Nothing was started.']);
    expect(started).toEqual([]);
  });

  it('a server that cannot start is one clear line', async () => {
    const { deps, io, err } = fakes(READY, () =>
      Promise.reject(new Error('127.0.0.1:8402 is in use: stop the other server or set PORT')),
    );
    expect(await runDemo(GOOD, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual(['demo: 127.0.0.1:8402 is in use: stop the other server or set PORT. Nothing was started.']);
  });
});

describe('runDemo: starting', () => {
  it('starts on Base Sepolia with the reference data on and no key, and says what is mock and what is real', async () => {
    const { deps, io, out, err, started } = fakes(READY);
    const result = await runDemo(GOOD, io, deps);
    expect(result.code).toBe(0);
    expect(result.server?.url).toBe('http://127.0.0.1:8402');
    expect(err).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      host: '127.0.0.1',
      port: 8402,
      webDir: `${ROOT}/apps/web`,
      deployment: { chainId: 84532, feeds: [{ address: FEED, label: 'STOCK-A / USD' }] },
      reference: { tokens: [{ feed: FEED, token: TOKEN }], rpcUrl: 'https://mainnet.base.org' },
    });
    expect(out).toEqual([
      DISCLAIMER,
      'demo: http://127.0.0.1:8402 on Base Sepolia (84532). No key: nothing is signed or sent, and quotes answer 503.',
      'mock: calls settle on the MOCK FEED (synthetic, not market data): STOCK-A / USD',
      'reference data (Base mainnet, read-only): 1 mock feed with a reference token; no signing key, nothing signed or sent',
      'country source: edge-header (cf-ipcountry), 0 trusted proxies; US persons and unknown locations get 451',
      'a browser on this machine gets 451: the gate cannot place a local address, and there is no bypass (docs/DEMO.md step 3 reaches the page through a tunnel)',
      'seller agent: not started. It is a dry run by default; its live mode (Base Sepolia only) is off unless --live is given.',
    ]);
    expect(out.join('\n')).not.toMatch(/\bsafe\b|scam/i);
  });

  it('once the deployment is recorded, the committed settings start it, the named token paired with the mock feed', async () => {
    const { deps, io, err, started } = fakes({ ...READY, [AT.settings]: COMMITTED });
    expect((await runDemo({ GEO_SOURCE: 'edge-header', GEO_EDGE_HEADER: 'cf-ipcountry' }, io, deps)).code).toBe(0);
    expect(err).toEqual([]);
    expect(started[0]?.reference?.tokens).toEqual([{ feed: FEED, token: CHOSEN.toLowerCase() }]);
  });

  it.each([TOKEN, ` ${TOKEN} `, CHOSEN])(
    "pairs a token named alone (%j) with the deployment's first mock feed, the one its calls settle on",
    async (alone) => {
      const twoFeeds = JSON.stringify({
        ...(JSON.parse(deployment()) as Record<string, unknown>),
        feeds: [
          { address: FEED, label: 'STOCK-A / USD' },
          { address: A(8), label: 'STOCK-B / USD' },
        ],
      });
      const { deps, io, err, started } = fakes({ ...READY, [AT.deployment]: twoFeeds });
      expect((await runDemo({ ...GOOD, REFERENCE_TOKENS: alone }, io, deps)).code).toBe(0);
      expect(err).toEqual([]);
      expect(started[0]?.reference?.tokens).toEqual([{ feed: FEED, token: alone.trim().toLowerCase() }]);
    },
  );

  it('a token named alone, with a deployment file that is not valid: the deployment file is what is named', async () => {
    const { deps, io, err, started } = fakes({ ...READY, [AT.deployment]: '{ "chainId": 84532 }' });
    expect(await runDemo({ ...GOOD, REFERENCE_TOKENS: TOKEN }, io, deps)).toEqual({ code: 1 });
    expect(err).toEqual(['demo: deployment: deployBlock must be a decimal string. Nothing was started.']);
    expect(started).toEqual([]);
  });

  it('a setting in the environment wins over the file, and relative paths start at the repository root', async () => {
    const { deps, io, started } = fakes({ ...READY, [`${ROOT}/elsewhere/base-sepolia.json`]: deployment() });
    const env = { ...GOOD, DEPLOYMENT_FILE: 'elsewhere/base-sepolia.json', PORT: '9000', HOST: '' };
    expect((await runDemo(env, io, deps)).code).toBe(0);
    expect(started[0]).toMatchObject({ host: '127.0.0.1', port: 9000, webDir: `${ROOT}/apps/web` });
  });

  it('leaves an absolute path as it is', async () => {
    const { deps, io, started } = fakes({ ...READY, '/srv/dbip.csv': '' });
    const env = { REFERENCE_TOKENS: GOOD.REFERENCE_TOKENS, GEO_SOURCE: 'ip-database', GEO_DB_PATH: '/srv/dbip.csv' };
    expect((await runDemo(env, io, deps)).code).toBe(0);
    expect(started[0]?.geo).toEqual({ source: 'ip-database', dbPath: '/srv/dbip.csv', trustedProxies: 0 });
  });
});

describe('the demo on the real server, with no network at all', () => {
  it('starts, keeps the gate, says the reference data is unavailable, and answers 502 for a call', async () => {
    // A repository as a fresh clone has it once the deployment is recorded and the page is built, in a temp directory.
    const root = mkdtempSync(join(tmpdir(), 'riw-demo-'));
    mkdirSync(join(root, 'apps/x402-server'), { recursive: true });
    mkdirSync(join(root, 'deployments'));
    mkdirSync(join(root, 'apps/web/dist'), { recursive: true });
    writeFileSync(join(root, DEMO_SETTINGS_FILE), SETTINGS);
    writeFileSync(join(root, 'deployments/base-sepolia.json'), deployment());
    cpSync(fileURLToPath(new URL('../../web/index.html', import.meta.url)), join(root, 'apps/web/index.html'));
    writeFileSync(join(root, 'apps/web/dist/main.js'), '');

    const offline = () => Promise.reject(new TypeError('fetch failed'));
    const out: string[] = [];
    const result = await runDemo(
      { ...GOOD, PORT: '0', RPC_URL: 'http://127.0.0.1:1' },
      { out: (line) => out.push(line), err: (line) => out.push(line) },
      {
        repoRoot: root,
        readText: (path) => readFileSync(path, 'utf8'),
        exists: existsSync,
        start: (config) => startServer(config, undefined, { fetch: offline, timeoutMs: 200 }),
      },
    );
    expect(result.code).toBe(0);
    const server = result.server;
    if (server === undefined) throw new Error('expected a running server');
    try {
      const DE = { 'cf-ipcountry': 'DE' };
      expect((await fetch(`${server.url}/`, { headers: DE })).status).toBe(200);
      expect((await fetch(`${server.url}/`)).status).toBe(451);
      const reference = await fetch(`${server.url}/reference`, { headers: DE });
      expect(await reference.json()).toMatchObject({ state: 'unavailable', entries: [] });
      const status = await fetch(`${server.url}/calls/0x${'ab'.repeat(32)}`, { headers: DE });
      expect(status.status).toBe(502);
    } finally {
      await server.close();
    }
  });
});
