import { ChainNotAllowedError } from '@riw/adapter-base';
import { STOCK_SYMBOLS } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { describeGeo, describeRecording, describeReference, loadConfig } from '../src/config.ts';
import { BASE_MAINNET_STOCKS } from '../src/reference/stocks.ts';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const deployment = (chainId: number) =>
  JSON.stringify({
    chainId,
    escrow: A(1),
    usdc: A(2),
    seller: A(3),
    quoteSigner: A(4),
    pusher: A(5),
    owner: A(6),
    feeds: [{ address: A(7), label: 'STOCK-A / USD' }],
    deployBlock: '1',
  });

const files: Record<string, string> = {
  'sepolia.json': deployment(84532),
  'local.json': deployment(31337),
  'mainnet.json': deployment(8453),
};
const readText = (path: string) => {
  const text = files[path];
  if (text === undefined) throw new Error(`ENOENT ${path}`);
  return text;
};
/** The country source these cases state (spread first, so a case's own GEO_DB_PATH stays as written). */
const DB = { GEO_SOURCE: 'ip-database' };

describe('loadConfig', () => {
  it('uses safe defaults: localhost only, no proxy trust, the public Base Sepolia RPC', () => {
    const config = loadConfig({ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'db.csv' }, readText);
    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 8402,
      geo: { source: 'ip-database', dbPath: 'db.csv', trustedProxies: 0 },
      rpcUrl: 'https://sepolia.base.org',
      deployment: { chainId: 84532 },
    });
    expect(config.geo).not.toHaveProperty('edgeHeader');
  });

  it('reads every setting', () => {
    const config = loadConfig(
      {
        DEPLOYMENT_FILE: 'local.json',
        GEO_SOURCE: 'edge-header',
        GEO_EDGE_HEADER: 'CF-IPCountry',
        TRUST_PROXY: '1',
        HOST: '0.0.0.0',
        PORT: '0',
        RPC_URL: 'http://127.0.0.1:9545',
        WEB_DIR: 'apps/web',
      },
      readText,
    );
    expect(config).toMatchObject({
      host: '0.0.0.0',
      port: 0,
      geo: { source: 'edge-header', edgeHeader: 'cf-ipcountry', trustedProxies: 1 },
      rpcUrl: 'http://127.0.0.1:9545',
      webDir: 'apps/web',
    });
    expect(config.geo).not.toHaveProperty('dbPath');
  });

  it('defaults the RPC of a local chain to anvil', () => {
    expect(loadConfig({ DEPLOYMENT_FILE: 'local.json', ...DB, GEO_DB_PATH: 'x' }, readText).rpcUrl).toBe(
      'http://127.0.0.1:8545',
    );
  });

  it.each([
    [{ ...DB, GEO_DB_PATH: 'x' }, /DEPLOYMENT_FILE/],
    [{ DEPLOYMENT_FILE: 'sepolia.json' }, /country source/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_SOURCE: 'edge-header', GEO_EDGE_HEADER: 'x-real-ip' }, /GEO_EDGE_HEADER/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x', TRUST_PROXY: '-1' }, /TRUST_PROXY/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x', TRUST_PROXY: '9' }, /TRUST_PROXY/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x', PORT: '70000' }, /PORT/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x', PORT: 'http' }, /PORT/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x', RPC_URL: 'ftp://x' }, /RPC_URL/],
    [{ DEPLOYMENT_FILE: 'missing.json', ...DB, GEO_DB_PATH: 'x' }, /ENOENT/],
  ])('refuses %j', (env, error) => {
    expect(() => loadConfig(env, readText)).toThrow(error);
  });

  it('refuses a deployment on any chain but Base Sepolia or anvil', () => {
    expect(() => loadConfig({ DEPLOYMENT_FILE: 'mainnet.json', ...DB, GEO_DB_PATH: 'x' }, readText)).toThrow(
      ChainNotAllowedError,
    );
  });
});

// Decided 6 Dec 2026: the host states its country source in GEO_SOURCE. Nothing is inferred, nothing is the default,
// and there is no value that switches the gate off: an unknown location still gets 451 (test/app.test.ts).
describe('loadConfig: the country source is stated, not inferred', () => {
  const base = { DEPLOYMENT_FILE: 'sepolia.json' };

  it('ip-database: the DB-IP Lite file, looked up by client address', () => {
    expect(loadConfig({ ...base, GEO_SOURCE: 'ip-database', GEO_DB_PATH: '/data/dbip.csv' }, readText).geo).toEqual({
      source: 'ip-database',
      dbPath: '/data/dbip.csv',
      trustedProxies: 0,
    });
  });

  it('edge-header: one header that the host in front sets', () => {
    for (const [given, header] of [
      ['cf-ipcountry', 'cf-ipcountry'],
      ['X-Vercel-IP-Country', 'x-vercel-ip-country'],
    ] as const) {
      expect(loadConfig({ ...base, GEO_SOURCE: 'edge-header', GEO_EDGE_HEADER: given }, readText).geo).toEqual({
        source: 'edge-header',
        edgeHeader: header,
        trustedProxies: 0,
      });
    }
  });

  it('reads the source whatever its case, and ignores settings left empty', () => {
    const env = { ...base, GEO_SOURCE: 'IP-Database', GEO_DB_PATH: 'x', GEO_EDGE_HEADER: '' };
    expect(loadConfig(env, readText).geo.source).toBe('ip-database');
  });

  it.each([
    ['no source', {}, /country source.*GEO_SOURCE/],
    ['an empty source', { GEO_SOURCE: '' }, /country source.*GEO_SOURCE/],
    ['a database path alone: the source is not inferred from it', { GEO_DB_PATH: 'x' }, /GEO_SOURCE/],
    ['an edge header alone: the source is not inferred from it', { GEO_EDGE_HEADER: 'cf-ipcountry' }, /GEO_SOURCE/],
    ['ip-database without its file', { GEO_SOURCE: 'ip-database' }, /GEO_DB_PATH/],
    ['edge-header without its header', { GEO_SOURCE: 'edge-header' }, /GEO_EDGE_HEADER/],
    [
      'ip-database with an edge header as well',
      { GEO_SOURCE: 'ip-database', GEO_DB_PATH: 'x', GEO_EDGE_HEADER: 'cf-ipcountry' },
      /one country source/,
    ],
    [
      'edge-header with a database as well',
      { GEO_SOURCE: 'edge-header', GEO_EDGE_HEADER: 'cf-ipcountry', GEO_DB_PATH: 'x' },
      /one country source/,
    ],
  ])('refuses %s', (_name, env, error) => {
    expect(() => loadConfig({ ...base, ...env }, readText)).toThrow(error);
  });

  it.each(['none', 'off', 'disabled', 'allow-all', 'loopback', 'localhost', 'any', '*', 'DE', 'true'])(
    'has no bypass: GEO_SOURCE=%s is refused',
    (source) => {
      const env = { ...base, GEO_SOURCE: source, GEO_DB_PATH: 'x', GEO_EDGE_HEADER: 'cf-ipcountry' };
      expect(() => loadConfig(env, readText)).toThrow(/GEO_SOURCE must be one of ip-database, edge-header/);
    },
  );
});

describe('describeGeo: what the operator is told at startup', () => {
  it('names the source, and says that unknown locations get 451', () => {
    const database = describeGeo({ source: 'ip-database', dbPath: '/home/operator/dbip.csv', trustedProxies: 1 });
    expect(database).toMatch(/country source: ip-database/);
    expect(database).toMatch(/1 trusted proxy\b/);
    expect(database).toMatch(/unknown locations get 451/);
    expect(database).not.toContain('/home/operator');

    const edge = describeGeo({ source: 'edge-header', edgeHeader: 'cf-ipcountry', trustedProxies: 0 });
    expect(edge).toMatch(/country source: edge-header \(cf-ipcountry\)/);
    expect(edge).toMatch(/unknown locations get 451/);
  });
});

// R2 (approved by Patrick on 7 Dec 2026, 14:47 CET): reference data read from Base mainnet, read-only, beside each
// call. Since the stock picker (12 Dec 2026) it is shown for the stock a call is tagged with, from the built-in list of
// verified stocks; it stays off unless REFERENCE_DATA=on. Calls still settle on the deployment's mock feed.
describe('loadConfig: reference data (R2, Base mainnet, read-only)', () => {
  const base = { DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x' };

  it('is off by default: unset, empty or off', () => {
    expect(loadConfig(base, readText)).not.toHaveProperty('reference');
    expect(loadConfig({ ...base, REFERENCE_DATA: '' }, readText)).not.toHaveProperty('reference');
    expect(loadConfig({ ...base, REFERENCE_DATA: 'off' }, readText)).not.toHaveProperty('reference');
  });

  it("on: every stock of the built-in list, read through Base's public endpoint", () => {
    const config = loadConfig({ ...base, REFERENCE_DATA: 'on' }, readText);
    expect(config.reference).toEqual({ stocks: BASE_MAINNET_STOCKS, rpcUrl: 'https://mainnet.base.org' });
    expect(config.reference?.stocks.map((s) => s.stock)).toEqual([...STOCK_SYMBOLS]);
    expect(loadConfig({ ...base, REFERENCE_DATA: ' ON ' }, readText).reference).toEqual(config.reference);
  });

  it('reads another https endpoint from REFERENCE_RPC_URL', () => {
    const env = { ...base, REFERENCE_DATA: 'on', REFERENCE_RPC_URL: 'https://base.example/rpc' };
    expect(loadConfig(env, readText).reference?.rpcUrl).toBe('https://base.example/rpc');
  });

  it.each([
    ['another value', { REFERENCE_DATA: 'yes' }, /REFERENCE_DATA must be on or off/],
    ['a list of stocks', { REFERENCE_DATA: 'NVDAc,AAPLc' }, /REFERENCE_DATA must be on or off/],
    [
      "R2's REFERENCE_TOKENS, which the built-in list replaced",
      { REFERENCE_TOKENS: `${A(7)}=0xb20000000000000000000078ee7ce2fE4908108C` },
      /REFERENCE_TOKENS was replaced by REFERENCE_DATA=on/,
    ],
    [
      'REFERENCE_TOKENS even next to REFERENCE_DATA',
      { REFERENCE_DATA: 'on', REFERENCE_TOKENS: '0xb20000000000000000000078ee7ce2fE4908108C' },
      /REFERENCE_TOKENS was replaced by REFERENCE_DATA=on/,
    ],
    [
      'REFERENCE_RPC_URL over plain http',
      { REFERENCE_DATA: 'on', REFERENCE_RPC_URL: 'http://mainnet.base.org' },
      /REFERENCE_RPC_URL must be an https URL/,
    ],
    ['REFERENCE_RPC_URL alone', { REFERENCE_RPC_URL: 'https://mainnet.base.org' }, /REFERENCE_RPC_URL needs/],
    [
      'REFERENCE_RPC_URL with the data off',
      { REFERENCE_DATA: 'off', REFERENCE_RPC_URL: 'https://mainnet.base.org' },
      /REFERENCE_RPC_URL needs/,
    ],
  ])('refuses %s', (_name, env, error) => {
    expect(() => loadConfig({ ...base, ...env }, readText)).toThrow(error);
  });
});

// Decided on 28 Dec 2026: the public video names no real ticker. RECORDING=on marks the page, which then shows no stock
// symbol. Reference data stays off with it: its block names the stock's token.
describe('loadConfig: recording mode (decided on 28 Dec 2026)', () => {
  const base = { DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x' };

  it.each([[undefined], [''], ['off'], [' OFF ']])('is off by default: %j', (RECORDING) => {
    expect(loadConfig({ ...base, RECORDING }, readText)).not.toHaveProperty('recording');
  });

  it('on: the page is marked, and reference data stays off', () => {
    for (const RECORDING of ['on', ' On ']) {
      const config = loadConfig({ ...base, RECORDING }, readText);
      expect(config.recording).toBe(true);
      expect(config).not.toHaveProperty('reference');
      expect(loadConfig({ ...base, RECORDING, REFERENCE_DATA: 'off' }, readText).recording).toBe(true);
    }
  });

  it.each([
    ['another value', { RECORDING: 'yes' }, /^RECORDING must be on or off \(unset: off\)$/],
    [
      'reference data on as well',
      { RECORDING: 'on', REFERENCE_DATA: 'on' },
      /^RECORDING=on needs REFERENCE_DATA off: the reference data names the stock beside each call/,
    ],
  ])('refuses %s', (_name, env, error) => {
    expect(() => loadConfig({ ...base, ...env }, readText)).toThrow(error);
  });
});

describe('describeRecording: what the operator is told at startup', () => {
  it('says whether recording mode is on, and names no stock', () => {
    expect(describeRecording(false)).toBe('recording mode: off');
    const on = describeRecording(true);
    expect(on).toBe('recording mode: on (the page shows no stock symbol; reference data is off)');
    for (const stock of STOCK_SYMBOLS) expect(on).not.toContain(stock);
  });
});

describe('describeReference: what the operator is told at startup', () => {
  it('says whether reference data is on and for how many stocks, and never prints the endpoint', () => {
    expect(describeReference(undefined)).toBe('reference data: off');
    const all = describeReference({ stocks: BASE_MAINNET_STOCKS, rpcUrl: 'https://base.example/v2/secret' });
    expect(all).toBe(
      'reference data (Base mainnet, read-only): 9 stocks, NVDAc by default; no signing key, nothing signed or sent',
    );
    expect(all).not.toContain('secret');
  });
});
