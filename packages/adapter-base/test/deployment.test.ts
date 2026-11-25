import { describe, expect, it } from 'vitest';
import {
  ALLOWED_CHAIN_IDS,
  BASE_SEPOLIA_CHAIN_ID,
  ChainNotAllowedError,
  LOCAL_CHAIN_ID,
  assertAllowedChain,
  caip2,
} from '../src/chains.ts';
import { parseDeployment } from '../src/deployment.ts';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

const valid = {
  chainId: 84532,
  escrow: A(1),
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  seller: A(2),
  quoteSigner: A(3),
  pusher: A(4),
  owner: A(5),
  feeds: [{ address: A(6), label: 'STOCK-A / USD' }],
  deployBlock: '12345',
};

describe('allowed chains', () => {
  it('allows only Base Sepolia and a local anvil', () => {
    expect(ALLOWED_CHAIN_IDS).toEqual([BASE_SEPOLIA_CHAIN_ID, LOCAL_CHAIN_ID]);
    expect(() => {
      assertAllowedChain(84532);
      assertAllowedChain(31337);
    }).not.toThrow();
  });

  it.each([1, 8453, 10, 42161, 11155111, 0])('refuses chain %i (mainnets and other testnets)', (id) => {
    expect(() => {
      assertAllowedChain(id);
    }).toThrow(ChainNotAllowedError);
  });

  it('writes CAIP-2 references', () => {
    expect(caip2(84532)).toBe('eip155:84532');
  });
});

describe('parseDeployment', () => {
  it('parses a valid file and lowercases addresses', () => {
    const d = parseDeployment(JSON.stringify(valid));
    expect(d).toEqual({
      ...valid,
      usdc: valid.usdc.toLowerCase(),
      deployBlock: 12345n,
    });
  });

  it('refuses mainnet and other chains', () => {
    expect(() => parseDeployment(JSON.stringify({ ...valid, chainId: 8453 }))).toThrow(ChainNotAllowedError);
    expect(() => parseDeployment(JSON.stringify({ ...valid, chainId: '84532' }))).toThrow(/chainId/);
  });

  it.each([
    ['not an object', '[]', /JSON object/],
    ['null', 'null', /JSON object/],
    ['an unknown field', JSON.stringify({ ...valid, privateKey: 'x' }), /unknown field privateKey/],
    ['a bad address', JSON.stringify({ ...valid, escrow: '0x1234' }), /escrow/],
    ['no feeds', JSON.stringify({ ...valid, feeds: [] }), /1 to 8/],
    ['nine feeds', JSON.stringify({ ...valid, feeds: Array(9).fill(valid.feeds[0]) }), /1 to 8/],
    ['a feed that is not an object', JSON.stringify({ ...valid, feeds: [1] }), /feeds\[0\]/],
    ['a feed with extra fields', JSON.stringify({ ...valid, feeds: [{ ...valid.feeds[0], x: 1 }] }), /unknown/],
    ['an empty label', JSON.stringify({ ...valid, feeds: [{ address: A(6), label: '' }] }), /label/],
    ['a long label', JSON.stringify({ ...valid, feeds: [{ address: A(6), label: 'x'.repeat(33) }] }), /label/],
    ['a numeric deploy block', JSON.stringify({ ...valid, deployBlock: 12345 }), /deployBlock/],
  ])('refuses %s', (_name, json, error) => {
    expect(() => parseDeployment(json)).toThrow(error);
  });
});
