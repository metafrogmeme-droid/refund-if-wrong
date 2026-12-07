// The Chainlink NAV feeds of the tokenized stocks on Base mainnet (R2), read with eth_call: JSON-RPC over HTTPS with
// two methods only, eth_chainId and eth_call. Each feed is a Chainlink V3 aggregator with 8 decimals, read through
// latestRoundData() on its proxy (Base's documentation:
// https://docs.base.org/build-on-base/integrate-defi/list-tokenized-stocks). Nothing here holds a key or can send a
// transaction: the builder refuses every other method before anything leaves.

export const BASE_MAINNET_CHAIN_ID = 8453;
/** Base's public endpoint: rate-limited, no key. */
export const BASE_PUBLIC_RPC = 'https://mainnet.base.org';

/** The only methods this module builds. */
export const READ_ONLY_METHODS = ['eth_chainId', 'eth_call'] as const;

/** Selectors: decimals() and latestRoundData(), with no arguments. */
export const DECIMALS_CALL = '0x313ce567';
export const LATEST_ROUND_DATA_CALL = '0xfeaf968c';

/** At most this many decimals: these feeds report 8. */
const MAX_DECIMALS = 18;

export interface RpcCall {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params: unknown[];
}

/** One JSON-RPC call, if its method is a read-only one this module may send; any other is refused. */
export function rpcCall(id: number, method: string, params: unknown[]): RpcCall {
  if (!READ_ONLY_METHODS.some((m) => m === method)) throw new Error(`${method} is not a read-only method`);
  return { jsonrpc: '2.0', id, method, params };
}

/** One batch: the chain id (id 0), then decimals() and latestRoundData() for each feed (ids 1, 2, then 3, 4, ...). */
export function roundsBatch(feeds: readonly string[]): RpcCall[] {
  return [
    rpcCall(0, 'eth_chainId', []),
    ...feeds.flatMap((to, i) => [
      rpcCall(1 + 2 * i, 'eth_call', [{ to, data: DECIMALS_CALL }, 'latest']),
      rpcCall(2 + 2 * i, 'eth_call', [{ to, data: LATEST_ROUND_DATA_CALL }, 'latest']),
    ]),
  ];
}

export interface RoundData {
  roundId: bigint;
  answer: bigint;
  startedAt: bigint;
  updatedAt: bigint;
  answeredInRound: bigint;
}

const word = (hex: string, i: number) => BigInt(`0x${hex.slice(2 + i * 64, 2 + (i + 1) * 64)}`);
const signed = (value: bigint) => (value >= 1n << 255n ? value - (1n << 256n) : value);

/** latestRoundData()'s answer: five 32-byte words; the answer is a signed int256. */
export function decodeRound(hex: string): RoundData {
  if (!/^0x[0-9a-fA-F]{320}$/.test(hex)) throw new Error('latestRoundData() did not answer five words');
  return {
    roundId: word(hex, 0),
    answer: signed(word(hex, 1)),
    startedAt: word(hex, 2),
    updatedAt: word(hex, 3),
    answeredInRound: word(hex, 4),
  };
}

/** A fixed-point value as decimal text, without trailing zeros: (37133500000n, 8) is 371.335. */
export function formatUnits(value: bigint, decimals: number): string {
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${whole}${fraction === '' ? '' : `.${fraction}`}`;
}

/** A usable latest round of one feed. */
export interface Round {
  decimals: number;
  answer: bigint;
  /** Unix seconds. */
  updatedAt: number;
  roundId: bigint;
}

/** The result of each answer of a batch, by id. A batch answer is a list. */
function resultsById(answer: unknown): Map<number, unknown> {
  if (!Array.isArray(answer)) return new Map();
  const results = new Map<number, unknown>();
  for (const item of answer as unknown[]) {
    if (typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'number') {
      results.set(item.id, 'result' in item ? item.result : undefined);
    }
  }
  return results;
}

/** One feed's two answers, or null when either is missing or the round is not usable. */
function usableRound(decimalsResult: unknown, roundResult: unknown): Round | null {
  if (typeof decimalsResult !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(decimalsResult)) return null;
  if (typeof roundResult !== 'string' || !/^0x[0-9a-fA-F]{320}$/.test(roundResult)) return null;
  const decimals = BigInt(decimalsResult);
  const round = decodeRound(roundResult);
  // No price, a round never updated, or an answer carried over from an earlier round: not usable.
  if (decimals > BigInt(MAX_DECIMALS) || round.answer <= 0n || round.updatedAt <= 0n) return null;
  if (round.answeredInRound < round.roundId) return null;
  return {
    decimals: Number(decimals),
    answer: round.answer,
    updatedAt: Number(round.updatedAt),
    roundId: round.roundId,
  };
}

/**
 * Reads the latest round of each feed in one batch, through `post` (which sends the batch and returns the parsed
 * answer). The whole answer is refused unless the endpoint says it is Base mainnet; a feed whose answers are missing
 * or not usable is left out. The result is keyed by the feed's lowercase address.
 */
export async function readRounds(
  post: (batch: RpcCall[]) => Promise<unknown>,
  feeds: readonly string[],
): Promise<Map<string, Round>> {
  const rounds = new Map<string, Round>();
  if (feeds.length === 0) return rounds;
  const results = resultsById(await post(roundsBatch(feeds)));
  const chainId = results.get(0);
  if (typeof chainId !== 'string' || !/^0x[0-9a-fA-F]+$/.test(chainId) || Number(chainId) !== BASE_MAINNET_CHAIN_ID) {
    throw new Error(`the endpoint did not answer as Base mainnet (${BASE_MAINNET_CHAIN_ID})`);
  }
  feeds.forEach((feed, i) => {
    const round = usableRound(results.get(1 + 2 * i), results.get(2 + 2 * i));
    if (round !== null) rounds.set(feed.toLowerCase(), round);
  });
  return rounds;
}
