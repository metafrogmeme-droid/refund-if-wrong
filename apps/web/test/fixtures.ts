// The 402 requirements exactly as the x402 server builds them (its real paid-flow code with a fake chain and a fake
// quote signer: no key involved), round-tripped through JSON like a browser receives them.
import { receiveAuthorizationTypedData } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, type StockSymbol, deriveCallId, stockQuoteId } from '@riw/core';
import { createPaidFlow } from '../../x402-server/src/paid.ts';
import { REFRESH_MS, createReferenceService } from '../../x402-server/src/reference/service.ts';
import { BASE_MAINNET_STOCKS } from '../../x402-server/src/reference/stocks.ts';
import {
  MAPPING,
  RECORDED_AT,
  RPC,
  STOCKS_RECORDED_AT,
  fakeSources,
} from '../../x402-server/test/fixtures/reference.ts';
import type { ReferenceJson } from '../src/api.ts';
import type { Requirements } from '../src/wire.ts';

export const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
export const USDC: Hex = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
export const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
/** The random part of every quote id here; the first 8 bytes carry the stock (core/stock.ts). */
const RANDOM = new Uint8Array(24).fill(0x11);
export const quoteIdFor = (stock: StockSymbol): Hex => stockQuoteId(stock, RANDOM);
export const callIdFor = (stock: StockSymbol): Hex =>
  deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: BUYER, quoteId: quoteIdFor(stock) });
/** NVDAc, the default stock. */
export const QUOTE_ID = quoteIdFor('NVDAc');
export const CALL_ID = callIdFor('NVDAc');
export const SIGNATURE: Hex = `0x${'33'.repeat(64)}1c`;

export async function serverRequirements(stock: StockSymbol = 'NVDAc'): Promise<Requirements> {
  const flow = createPaidFlow({
    adapter: {
      chainId: 'eip155:84532',
      chainIdNumber: 84532,
      escrow: ESCROW,
      callIdOf: (buyer, quoteId) => deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer, quoteId }),
      receiveAuthorization: (quote, validAfter, validBefore) =>
        Promise.resolve(
          receiveAuthorizationTypedData({
            tokenName: 'USDC',
            tokenVersion: '2',
            chainId: 84532,
            token: USDC,
            from: quote.buyer,
            to: ESCROW,
            value: quote.terms.amount,
            validAfter,
            validBefore,
            nonce: deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: quote.buyer, quoteId: quote.quoteId }),
          }),
        ),
      getEscrow: () => Promise.resolve(null),
      deposit: () => Promise.reject(new Error('not used')),
      readDeposit: () => Promise.resolve(null),
    },
    usdc: USDC,
    terms: DEFAULT_TERMS,
    quoteTtl: 300n,
    signer: { address: '0x00000000000000000000000000000000000000aa', sign: () => Promise.resolve(SIGNATURE) },
    now: () => Promise.resolve(1_700_000_000n),
    newQuoteId: quoteIdFor,
  });
  const { requirements } = await flow.quote(BUYER, stock);
  return JSON.parse(JSON.stringify(requirements)) as Requirements;
}

/**
 * R2: the reference data snapshot exactly as the x402 server builds it (its real service, with the recorded answers
 * of Coinbase's Tokenized Stocks API and Base mainnet behind a fake fetch: no network), round-tripped through JSON.
 * 'r2' (7 Dec 2026): TSLAc, GOOGLc and RKTc (which has no NAV feed). 'stocks' (12 Dec 2026): the picker's nine stocks.
 */
export async function serverReference(
  when: 'fresh' | 'rpc down' | 'stale' | 'unavailable' = 'fresh',
  recording: 'r2' | 'stocks' = 'r2',
): Promise<ReferenceJson> {
  const src = fakeSources(recording);
  const clock = { t: recording === 'r2' ? RECORDED_AT : STOCKS_RECORDED_AT };
  const stocks = recording === 'r2' ? MAPPING : BASE_MAINNET_STOCKS;
  const service = createReferenceService({ stocks, rpcUrl: RPC, fetch: src.fetch, now: () => clock.t });
  if (when === 'rpc down') src.set({ rpc: 'down' });
  if (when === 'unavailable') src.set({ api: 'down' });
  let snapshot = await service.snapshot();
  if (when === 'stale') {
    src.set({ api: 'down', rpc: 'down' });
    clock.t += REFRESH_MS;
    snapshot = await service.snapshot();
  }
  return JSON.parse(JSON.stringify(snapshot)) as ReferenceJson;
}
