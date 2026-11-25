import type { ChainRef, Hex } from '@riw/core';

/** Base Sepolia, the MVP chain (testnet). */
export const BASE_SEPOLIA_CHAIN_ID = 84532;
/** A throwaway local anvil chain, for tests and dry runs. */
export const LOCAL_CHAIN_ID = 31337;

/**
 * The only chains this adapter will talk to. Anything else, mainnet included, is refused before any transaction is
 * built.
 */
export const ALLOWED_CHAIN_IDS: readonly number[] = Object.freeze([BASE_SEPOLIA_CHAIN_ID, LOCAL_CHAIN_ID]);

/**
 * Circle's test USDC on Base Sepolia (a FiatToken proxy with EIP-3009). EIP-712 domain "USDC" / "2", confirmed with
 * read-only calls on 25 Nov 2026 at block 63430788: its DOMAIN_SEPARATOR and RECEIVE_WITH_AUTHORIZATION_TYPEHASH match
 * this adapter (docs/DEPLOY.md step 0; pinned in test/typedData.test.ts). The adapter still checks the domain against
 * the token's DOMAIN_SEPARATOR at runtime, before building an authorization.
 */
export const BASE_SEPOLIA_USDC: Hex = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
export const BASE_SEPOLIA_USDC_DOMAIN = Object.freeze({ name: 'USDC', version: '2' });

/** Base's public Base Sepolia RPC endpoint: rate-limited, needs no API key. */
export const BASE_SEPOLIA_PUBLIC_RPC = 'https://sepolia.base.org';

export class ChainNotAllowedError extends Error {
  override readonly name = 'ChainNotAllowedError';
  readonly chainId: number;
  constructor(chainId: number) {
    super(`chain ${chainId} is not allowed: this adapter only runs on Base Sepolia (84532) or a local anvil (31337)`);
    this.chainId = chainId;
  }
}

export function assertAllowedChain(chainId: number): void {
  if (!ALLOWED_CHAIN_IDS.includes(chainId)) throw new ChainNotAllowedError(chainId);
}

/** CAIP-2 reference for an EVM chain id. */
export function caip2(chainId: number): ChainRef {
  return `eip155:${chainId}`;
}
