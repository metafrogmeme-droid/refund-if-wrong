import { ChainNotAllowedError } from '@riw/adapter-base';
import { describe, expect, it } from 'vitest';
import { describeGeo, describeReference, loadConfig } from '../src/config.ts';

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
// call. The settlement feed stays the deployment's mock feed; these settings only say which token to show beside it.
describe('loadConfig: reference data (R2, Base mainnet, read-only)', () => {
  const base = { DEPLOYMENT_FILE: 'sepolia.json', ...DB, GEO_DB_PATH: 'x' };
  const TSLA = '0xb2000000000000000000001e800a7f5189430cD0';
  const GOOGL = '0xb2000000000000000000002D0BA3164cc74f58B7';

  it('is off unless REFERENCE_TOKENS pairs a mock feed with a token', () => {
    expect(loadConfig(base, readText)).not.toHaveProperty('reference');
    expect(loadConfig({ ...base, REFERENCE_TOKENS: '' }, readText)).not.toHaveProperty('reference');
  });

  it("pairs a mock feed of the deployment with a token on Base mainnet, read through Base's public endpoint", () => {
    const config = loadConfig({ ...base, REFERENCE_TOKENS: ` ${A(7)}=${TSLA} ` }, readText);
    expect(config.reference).toEqual({
      tokens: [{ feed: A(7), token: TSLA.toLowerCase() }],
      rpcUrl: 'https://mainnet.base.org',
    });
  });

  it('reads another https endpoint from REFERENCE_RPC_URL', () => {
    const env = { ...base, REFERENCE_TOKENS: `${A(7)}=${TSLA}`, REFERENCE_RPC_URL: 'https://base.example/rpc' };
    expect(loadConfig(env, readText).reference?.rpcUrl).toBe('https://base.example/rpc');
  });

  it.each([
    ['an entry without "="', { REFERENCE_TOKENS: A(7) }, /REFERENCE_TOKENS: each entry is <mock feed>=<token>/],
    ['an empty entry', { REFERENCE_TOKENS: `${A(7)}=${TSLA},` }, /REFERENCE_TOKENS: each entry is <mock feed>=<token>/],
    [
      'a malformed token',
      { REFERENCE_TOKENS: `${A(7)}=0x1234` },
      /REFERENCE_TOKENS: each entry is <mock feed>=<token>/,
    ],
    ['a malformed feed', { REFERENCE_TOKENS: `feed=${TSLA}` }, /REFERENCE_TOKENS: each entry is <mock feed>=<token>/],
    ['a feed the deployment does not list', { REFERENCE_TOKENS: `${A(8)}=${TSLA}` }, /not one of the deployment's/],
    ['the same feed twice', { REFERENCE_TOKENS: `${A(7)}=${TSLA},${A(7)}=${GOOGL}` }, /twice/],
    [
      'REFERENCE_RPC_URL over plain http',
      { REFERENCE_TOKENS: `${A(7)}=${TSLA}`, REFERENCE_RPC_URL: 'http://mainnet.base.org' },
      /REFERENCE_RPC_URL must be an https URL/,
    ],
    ['REFERENCE_RPC_URL alone', { REFERENCE_RPC_URL: 'https://mainnet.base.org' }, /REFERENCE_RPC_URL needs/],
  ])('refuses %s', (_name, env, error) => {
    expect(() => loadConfig({ ...base, ...env }, readText)).toThrow(error);
  });
});

describe('describeReference: what the operator is told at startup', () => {
  it('says whether reference data is on, and never prints the endpoint', () => {
    expect(describeReference(undefined)).toBe('reference data: off');
    const one = describeReference({
      tokens: [{ feed: A(7) as `0x${string}`, token: A(9) as `0x${string}` }],
      rpcUrl: 'https://base.example/v2/secret',
    });
    expect(one).toBe(
      'reference data (Base mainnet, read-only): 1 mock feed with a reference token; no signing key, nothing signed or sent',
    );
    const two = describeReference({
      tokens: [
        { feed: A(7) as `0x${string}`, token: A(9) as `0x${string}` },
        { feed: A(8) as `0x${string}`, token: A(10) as `0x${string}` },
      ],
      rpcUrl: 'https://base.example/v2/secret',
    });
    expect(two).toMatch(/: 2 mock feeds with a reference token;/);
    expect(two).not.toContain('secret');
  });
});
