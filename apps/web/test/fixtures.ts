// The 402 requirements exactly as the x402 server builds them (its real paid-flow code with a fake chain and a fake
// quote signer: no key involved), round-tripped through JSON like a browser receives them.
import { receiveAuthorizationTypedData } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, deriveCallId } from '@riw/core';
import { createPaidFlow } from '../../x402-server/src/paid.ts';
import { REFRESH_MS, createReferenceService } from '../../x402-server/src/reference/service.ts';
import { MAPPING, RECORDED_AT, RPC, fakeSources } from '../../x402-server/test/fixtures/reference.ts';
import type { ReferenceJson } from '../src/api.ts';
import type { Requirements } from '../src/wire.ts';

export const ESCROW: Hex = '0x00000000000000000000000000000000000000e5';
export const USDC: Hex = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
export const BUYER: Hex = '0x00000000000000000000000000000000000000bb';
export const QUOTE_ID: Hex = `0x${'11'.repeat(32)}`;
export const CALL_ID = deriveCallId({ chainId: 84532n, escrow: ESCROW, buyer: BUYER, quoteId: QUOTE_ID });
export const SIGNATURE: Hex = `0x${'33'.repeat(64)}1c`;

export async function serverRequirements(): Promise<Requirements> {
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
    newQuoteId: () => QUOTE_ID,
  });
  const { requirements } = await flow.quote(BUYER);
  return JSON.parse(JSON.stringify(requirements)) as Requirements;
}

/**
 * R2: the reference data snapshot exactly as the x402 server builds it (its real service, with the recorded answers
 * of Coinbase's Tokenized Stocks API and Base mainnet behind a fake fetch: no network), round-tripped through JSON.
 * The mock feeds are 0x…fe (TSLAc), 0x…fd (GOOGLc) and 0x…fc (RKTc, which has no NAV feed).
 */
export async function serverReference(
  when: 'fresh' | 'rpc down' | 'stale' | 'unavailable' = 'fresh',
): Promise<ReferenceJson> {
  const src = fakeSources();
  const clock = { t: RECORDED_AT };
  const service = createReferenceService({ tokens: MAPPING, rpcUrl: RPC, fetch: src.fetch, now: () => clock.t });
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
