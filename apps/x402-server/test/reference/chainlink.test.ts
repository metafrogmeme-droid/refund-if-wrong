// Read-only eth_call on the tokenized stocks' Chainlink NAV feeds on Base mainnet (R2), with the recorded batch.
import { describe, expect, it } from 'vitest';
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_PUBLIC_RPC,
  READ_ONLY_METHODS,
  decodeRound,
  formatUnits,
  readRounds,
  roundsBatch,
  rpcCall,
} from '../../src/reference/chainlink.ts';
import { GOOGL, RPC, RPC_REQUEST, RPC_RESPONSE, TSLA } from '../fixtures/reference.ts';

const word = (n: bigint) => (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0');
const round = (r: {
  roundId?: bigint;
  answer?: bigint;
  startedAt?: bigint;
  updatedAt?: bigint;
  answeredInRound?: bigint;
}) =>
  `0x${word(r.roundId ?? 5n)}${word(r.answer ?? 100n)}${word(r.startedAt ?? 1n)}${word(r.updatedAt ?? 2n)}${word(r.answeredInRound ?? r.roundId ?? 5n)}`;

/** The recorded answer, with some results replaced. */
function answered(replace: Record<number, unknown> = {}): unknown {
  return RPC_RESPONSE.map((r) => (r.id in replace ? { jsonrpc: '2.0', id: r.id, ...(replace[r.id] as object) } : r));
}

describe('what it may send', () => {
  it('two read-only methods, and nothing else', () => {
    expect(READ_ONLY_METHODS).toEqual(['eth_chainId', 'eth_call']);
  });

  it('builds a call for each of them', () => {
    expect(rpcCall(0, 'eth_chainId', [])).toEqual({ jsonrpc: '2.0', id: 0, method: 'eth_chainId', params: [] });
    expect(rpcCall(1, 'eth_call', [{ to: TSLA.feed, data: '0xfeaf968c' }, 'latest'])).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: TSLA.feed, data: '0xfeaf968c' }, 'latest'],
    });
  });

  it.each([
    'eth_sendTransaction',
    'eth_sendRawTransaction',
    'eth_sign',
    'eth_signTransaction',
    'eth_signTypedData_v4',
    'personal_sign',
    'eth_accounts',
    'eth_requestAccounts',
    'eth_estimateGas',
    'wallet_switchEthereumChain',
    'ETH_CALL',
  ])('refuses %s', (method) => {
    expect(() => rpcCall(1, method, [])).toThrow(/not a read-only method/);
  });

  it("reads Base mainnet (8453), from Base's public endpoint by default", () => {
    expect(BASE_MAINNET_CHAIN_ID).toBe(8453);
    expect(BASE_PUBLIC_RPC).toBe(RPC);
  });

  it('one batch: the chain id, then decimals() and latestRoundData() for each feed, exactly as recorded', () => {
    expect(roundsBatch([TSLA.feed, GOOGL.feed])).toEqual(RPC_REQUEST);
  });
});

describe('readRounds: the recorded answer', () => {
  const post = (answer: unknown) => {
    const bodies: unknown[] = [];
    return { bodies, post: (body: unknown) => (bodies.push(body), Promise.resolve(answer)) };
  };

  it('reads both feeds: the NAV values the API showed too', async () => {
    const { post: send, bodies } = post(RPC_RESPONSE);
    const rounds = await readRounds(send, [TSLA.feed, GOOGL.feed]);
    expect(bodies).toEqual([RPC_REQUEST]);
    expect(rounds.get(TSLA.feed.toLowerCase())).toEqual({
      decimals: 8,
      answer: 37133500000n,
      updatedAt: 1796651915,
      roundId: 36893488147419105103n,
    });
    expect(rounds.get(GOOGL.feed.toLowerCase())).toEqual({
      decimals: 8,
      answer: 28950413625n,
      updatedAt: 1796643900,
      roundId: 36893488147419104359n,
    });
    expect(formatUnits(37133500000n, 8)).toBe('371.335');
    expect(new Date(1796651915 * 1000).toISOString()).toBe('2026-12-07T13:58:35.000Z');
  });

  it('matches answers by id, in any order', async () => {
    const { post: send } = post([...RPC_RESPONSE].reverse());
    expect((await readRounds(send, [TSLA.feed, GOOGL.feed])).size).toBe(2);
  });

  it('reads nothing for no feeds, and sends nothing', async () => {
    const { post: send, bodies } = post(RPC_RESPONSE);
    expect((await readRounds(send, [])).size).toBe(0);
    expect(bodies).toEqual([]);
  });

  it.each([
    ['another chain (Base Sepolia)', answered({ 0: { result: '0x14a34' } })],
    ['Ethereum mainnet', answered({ 0: { result: '0x1' } })],
    ['no chain id', answered({ 0: { error: { code: -32601, message: 'no' } } })],
    ['a chain id that is not hex', answered({ 0: { result: 'base' } })],
    ['an answer that is not a list', { jsonrpc: '2.0', id: 0, result: '0x2105' }],
    ['an empty list', []],
  ])('refuses %s: nothing it read is used', async (_name, answer) => {
    const { post: send } = post(answer);
    await expect(readRounds(send, [TSLA.feed, GOOGL.feed])).rejects.toThrow(/Base mainnet \(8453\)/);
  });

  it('fails when the endpoint does not answer', async () => {
    await expect(readRounds(() => Promise.reject(new Error('fetch failed')), [TSLA.feed])).rejects.toThrow(
      'fetch failed',
    );
  });

  it.each([
    ['an error for latestRoundData()', { 2: { error: { code: -32000, message: 'execution reverted' } } }],
    ['an error for decimals()', { 1: { error: { code: -32000, message: 'execution reverted' } } }],
    ['an empty result (no contract there)', { 2: { result: '0x' } }],
    ['a result that is not hex', { 2: { result: `0x${'zz'.repeat(160)}` } }],
    ['a result that is not text', { 2: { result: 7 } }],
    ['a result of the wrong length', { 2: { result: RPC_RESPONSE[2]?.result.slice(0, 66) } }],
    ['no answer at all', { 2: {} }],
    ['no usable price (zero)', { 2: { result: round({ answer: 0n }) } }],
    ['no usable price (negative)', { 2: { result: round({ answer: -5n }) } }],
    ['a round that was never updated', { 2: { result: round({ updatedAt: 0n }) } }],
    ['a round answered in an earlier round', { 2: { result: round({ roundId: 9n, answeredInRound: 8n }) } }],
    ['decimals out of range', { 1: { result: `0x${word(77n)}` } }],
  ])('leaves a feed out on %s, and keeps the other', async (_name, replace) => {
    const { post: send } = post(answered(replace));
    const rounds = await readRounds(send, [TSLA.feed, GOOGL.feed]);
    expect(rounds.has(TSLA.feed.toLowerCase())).toBe(false);
    expect(rounds.has(GOOGL.feed.toLowerCase())).toBe(true);
  });
});

describe('decoding', () => {
  it('latestRoundData(): five words, the answer signed', () => {
    expect(decodeRound(RPC_RESPONSE[2]?.result ?? '')).toEqual({
      roundId: 36893488147419105103n,
      answer: 37133500000n,
      startedAt: 1796651903n,
      updatedAt: 1796651915n,
      answeredInRound: 36893488147419105103n,
    });
    expect(decodeRound(round({ answer: -5n })).answer).toBe(-5n);
    expect(() => decodeRound('0x')).toThrow(/latestRoundData/);
  });

  it.each([
    [37133500000n, 8, '371.335'],
    [28950413625n, 8, '289.50413625'],
    [100000000n, 8, '1'],
    [5n, 8, '0.00000005'],
    [12n, 0, '12'],
    [-150n, 2, '-1.5'],
  ])('formatUnits(%s, %i) is %s', (value, decimals, text) => {
    expect(formatUnits(value, decimals)).toBe(text);
  });
});
