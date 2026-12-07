# @riw/adapter-base

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The `ChainAdapter` from `packages/core` for the escrow on Base Sepolia, built on viem. M4.

## Safety rails

- **Chains:** only Base Sepolia (84532) and a local anvil chain (31337).
  - Any other chain id, mainnet included, is refused when the adapter is created.
  - Before the first read or write, the adapter checks that the RPC endpoint really serves the configured chain.
  - A check that passed is kept. One that failed (the endpoint was down or timed out) is not: the next read or write asks again, so a short outage does not refuse every later request (R3).
- **Every write is simulated first.** A call the escrow would reject fails with the decoded contract error (`AdapterError`, kind `revert`, e.g. `TooEarly`), and no transaction is sent.
- **Inputs are checked before anything is sent:**
  - the call id must match the quote;
  - the amount must equal the quoted amount;
  - the EIP-3009 nonce must be the call id;
  - feeds must be addresses;
  - `withdraw` only for the wallet's own account.
- **No keys:** the adapter takes viem clients. Signing stays with whoever built the wallet client.

## What it does

- **The core interface:** `deposit` (EIP-3009 relay or approve), `seal`, `reveal`, `settle`, `refund`, `withdraw` and `getEscrow`.
  - `getEscrow` returns the core's `EscrowView`, or `null` for an unknown call.
- **`previewSettlement(callId)`** finds both round proofs for a revealed call and computes the outcome with the core's rules before anything is sent. The anvil tests check that the contract's `Scored` event always matches the preview. It returns one of:
  - the oracle reference and the outcome;
  - `wait` (no exit price yet, and a stall proof is not allowed yet);
  - `unprovable`.
- **`findRoundProof`** is the price reader:
  - it binary-searches for the first round at or after a reference time;
  - it gives a stall proof once `maxGap` has passed;
  - it applies the core's staleness and bounds checks.
- **Typed data:**
  - `signQuote` and `quoteTypedData` (the escrow's EIP-712 quote, checked against the core's vectors and the contract's `quoteDigest`);
  - `receiveAuthorization` (the EIP-3009 payload a buyer signs; the token's domain is checked against its `DOMAIN_SEPARATOR`).
- **`parseDeployment`** strictly reads `deployments/<chain>.json` (see `docs/DEPLOY.md`).
- **`src/abi.ts`** is generated from the Foundry build by `test/gen-abi.ts`; a test fails if it is out of date.

## Known limits

- Round proofs assume a feed's `updatedAt` never goes down. `MockPriceFeed` guarantees that.
  - A feed that broke it would make the escrow reject the proof (`NotFirstRound`). It could not make the escrow accept a wrong price.
- Chainlink proxies number rounds by phase. The first round of a later phase cannot be proven, because its predecessor id does not exist. The adapter reports this as `unprovable` / `PhaseBoundary`, and such a call is refunded after `settleBy`.

## Tests

- **Unit tests** (no chain) run in the root `pnpm test`.
- **`pnpm test:anvil`** runs them together with the integration tests:
  - it starts a local anvil chain;
  - it deploys with `contracts/script/Deploy.s.sol`, using anvil's unlocked dev accounts (no keys);
  - it runs every flow: gasless deposit, HIT, MISS, FLAT, the wait-then-stall-proof VOID, a feed with no rounds, malformed proofs, timeout refunds and withdrawals.
  - CI fails below 90% line coverage in `src/`.
  - It needs Foundry and `forge build` in `contracts/`.
