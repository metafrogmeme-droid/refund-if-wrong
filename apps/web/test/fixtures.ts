// The 402 requirements exactly as the x402 server builds them (its real paid-flow code with a fake chain and a fake
// quote signer: no key involved), round-tripped through JSON like a browser receives them.
import { receiveAuthorizationTypedData } from '@riw/adapter-base';
import { DEFAULT_TERMS, type Hex, deriveCallId } from '@riw/core';
import { createPaidFlow } from '../../x402-server/src/paid.ts';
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
