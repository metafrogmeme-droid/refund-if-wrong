import { ChainNotAllowedError } from '@riw/adapter-base';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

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

describe('loadConfig', () => {
  it('uses safe defaults: localhost only, no proxy trust, the public Base Sepolia RPC', () => {
    const config = loadConfig({ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'db.csv' }, readText);
    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 8402,
      geo: { dbPath: 'db.csv', trustedProxies: 0 },
      rpcUrl: 'https://sepolia.base.org',
      deployment: { chainId: 84532 },
    });
    expect(config.geo).not.toHaveProperty('edgeHeader');
  });

  it('reads every setting', () => {
    const config = loadConfig(
      {
        DEPLOYMENT_FILE: 'local.json',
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
      geo: { edgeHeader: 'cf-ipcountry', trustedProxies: 1 },
      rpcUrl: 'http://127.0.0.1:9545',
      webDir: 'apps/web',
    });
  });

  it('defaults the RPC of a local chain to anvil', () => {
    expect(loadConfig({ DEPLOYMENT_FILE: 'local.json', GEO_DB_PATH: 'x' }, readText).rpcUrl).toBe(
      'http://127.0.0.1:8545',
    );
  });

  it.each([
    [{ GEO_DB_PATH: 'x' }, /DEPLOYMENT_FILE/],
    [{ DEPLOYMENT_FILE: 'sepolia.json' }, /country source/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_EDGE_HEADER: 'x-real-ip' }, /GEO_EDGE_HEADER/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'x', TRUST_PROXY: '-1' }, /TRUST_PROXY/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'x', TRUST_PROXY: '9' }, /TRUST_PROXY/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'x', PORT: '70000' }, /PORT/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'x', PORT: 'http' }, /PORT/],
    [{ DEPLOYMENT_FILE: 'sepolia.json', GEO_DB_PATH: 'x', RPC_URL: 'ftp://x' }, /RPC_URL/],
    [{ DEPLOYMENT_FILE: 'missing.json', GEO_DB_PATH: 'x' }, /ENOENT/],
  ])('refuses %j', (env, error) => {
    expect(() => loadConfig(env, readText)).toThrow(error);
  });

  it('refuses a deployment on any chain but Base Sepolia or anvil', () => {
    expect(() => loadConfig({ DEPLOYMENT_FILE: 'mainnet.json', GEO_DB_PATH: 'x' }, readText)).toThrow(
      ChainNotAllowedError,
    );
  });
});
