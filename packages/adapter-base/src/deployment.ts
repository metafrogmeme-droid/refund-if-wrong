import { type Hex, requireAddress } from '@riw/core';
import { assertAllowedChain } from './chains.ts';

/**
 * Where a deployment lives. Patrick records this file after running the deploy script himself (docs/DEPLOY.md);
 * the x402 server and the seller agent read it. Addresses only: never a key.
 */
export interface Deployment {
  chainId: number;
  escrow: Hex;
  usdc: Hex;
  seller: Hex;
  quoteSigner: Hex;
  pusher: Hex;
  owner: Hex;
  feeds: { address: Hex; label: string }[];
  /** Block of the escrow deployment, so readers know where its events start. */
  deployBlock: bigint;
}

const KEYS = ['chainId', 'escrow', 'usdc', 'seller', 'quoteSigner', 'pusher', 'owner', 'feeds', 'deployBlock'];

function fail(message: string): never {
  throw new Error(`deployment: ${message}`);
}

/** Strictly parses a deployment JSON file. Unknown fields, wrong types and chains other than 84532/31337 fail. */
export function parseDeployment(json: string): Deployment {
  const value: unknown = JSON.parse(json);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('expected a JSON object');
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) if (!KEYS.includes(key)) fail(`unknown field ${key}`);

  if (typeof o.chainId !== 'number' || !Number.isSafeInteger(o.chainId)) fail('chainId must be an integer');
  assertAllowedChain(o.chainId);
  if (typeof o.deployBlock !== 'string' || !/^\d+$/.test(o.deployBlock)) {
    fail('deployBlock must be a decimal string');
  }
  if (!Array.isArray(o.feeds) || o.feeds.length === 0 || o.feeds.length > 8) fail('feeds must list 1 to 8 feeds');
  const feeds = o.feeds.map((f: unknown, i) => {
    if (typeof f !== 'object' || f === null) fail(`feeds[${i}] must be an object`);
    const { address, label, ...rest } = f as Record<string, unknown>;
    if (Object.keys(rest).length > 0) fail(`feeds[${i}] has unknown fields`);
    if (typeof label !== 'string' || label.length === 0 || label.length > 32) fail(`feeds[${i}].label: 1 to 32 chars`);
    return { address: requireAddress(address, `feeds[${i}].address`), label };
  });

  return {
    chainId: o.chainId,
    escrow: requireAddress(o.escrow, 'escrow'),
    usdc: requireAddress(o.usdc, 'usdc'),
    seller: requireAddress(o.seller, 'seller'),
    quoteSigner: requireAddress(o.quoteSigner, 'quoteSigner'),
    pusher: requireAddress(o.pusher, 'pusher'),
    owner: requireAddress(o.owner, 'owner'),
    feeds,
    deployBlock: BigInt(o.deployBlock),
  };
}
