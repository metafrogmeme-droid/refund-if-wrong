# contracts

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

`RefundIfWrongEscrow.sol` holds test USDC per call and enforces the state machine from `packages/core`:
`Paid → Sealed → Revealed → Settled{PaidToSeller | Refunded}`.

**Status: M4.** Not deployed anywhere. `script/Deploy.s.sol` is for Patrick to run himself (`docs/DEPLOY.md`).

- **Deposits need a quote** signed by `QUOTE_SIGNER` (EIP-712, domain `RefundIfWrongEscrow` / `1`):
  - `Quote{buyer, quoteId, expiry, Terms terms}`;
  - expiry is inclusive;
  - malleable signatures are rejected;
  - a buyer can use a quote once, because `callId = keccak256(abi.encode(chainid, escrow, buyer, quoteId))`.
- **Two deposit paths:**
  - `deposit(quote, sig)`: the buyer approved the escrow and is the caller;
  - `depositWithAuthorization(quote, sig, auth)`: anyone relays the buyer's EIP-3009 `receiveWithAuthorization`, whose nonce must be the call id. The buyer needs no gas and no approval.
  - Both check that exactly the quoted amount arrived.
- **Seal:** seller only, within the seal window.
- **Reveal:**
  - anyone with the opening, between target and `revealBy`;
  - the opening's feed must be on the allowlist, so a seller cannot point a call at a feed it controls.
- **Settle (M3):** `settle(callId, entryProof, exitProof)`, open to anyone until `settleBy`.
  - Each proof names the first round at or after its reference time: the seal time for entry, the target time for exit. The contract checks that the round before it is older.
  - A stall proof names the latest round instead, when it is older than the reference time and `maxGap` has passed.
  - Price checks match `packages/core` exactly, in the same order: non-positive, above int128, stale round, future timestamp, more than `maxGap` late, out of the feed's bounds. Each of these makes the call **VOID**.
  - Malformed proofs revert, so nobody can force a VOID.
  - **Payout:** HIT pays the seller; MISS, FLAT (open question 9, conservative default) and VOID refund the buyer.
  - A `Scored` event records both rounds, both prices and any VOID reason.
- **Refund:** anyone may trigger it after each deadline. A revealed call nobody settles by `settleBy` is refunded.
- **Withdraw:** pull payments.
- **Feeds are fixed at deployment:**
  - 1 to 8 `FeedConfig{feed, minAnswer, maxAnswer}`;
  - nobody can add, remove or change a feed or its bounds afterwards.
- **Owner (`Ownable2Step`) has one power: pause and unpause new deposits.**
  - Seal, reveal, settle, refund and withdraw keep working while paused.
  - No function can move escrowed funds.
  - `USDC`, `SELLER` and `QUOTE_SIGNER` are immutable.
- **EVM target `cancun`:**
  - Base Sepolia supports it, and OpenZeppelin 5.6's EIP712 needs `MCOPY`.
  - Chains below Cancun will need their own build profile when those adapters come (after the submission).

### MockPriceFeed (`src/mocks/MockPriceFeed.sol`)

The MVP's price feeds are **mock feeds with synthetic prices, not market data**, for testnet or local use only.

- `description()` always starts with `MOCK FEED (synthetic, not market data): `, so the label cannot be dropped.
- **Neutral labels:** for example `STOCK-A / USD`, so nothing suggests a link to an issuer.
- **Only `PUSHER` can add rounds.** It is a separate key from the seller.
- **Rounds are append-only**, stamped with `block.timestamp` and numbered from 1. Nothing can be backdated, dated in the future or changed.
- **Disclosed limitation:** the pusher still chooses the prices (`docs/THREAT_MODEL.md` T3a).

### Deploy script (`script/Deploy.s.sol`)

- **Deploys** one `MockPriceFeed` per label (default `STOCK-A / USD`), then the escrow with those feeds.
- **Configuration** comes from environment variables, addresses only:
  - `SELLER`, `QUOTE_SIGNER`, `PUSHER` and `OWNER` are required;
  - `USDC` is required on a local chain;
  - `FEED_LABELS`, `FEED_MIN_ANSWER` and `FEED_MAX_ANSWER` are optional.
- **It never reads a private key.** The deployer signs through Foundry's encrypted keystore (`--account`).
- **It refuses, before sending anything:**
  - any chain except Base Sepolia (84532) and a local anvil chain (31337);
  - any token other than Circle's test USDC on Base Sepolia;
  - a seller, quote signer and pusher that share an address.
- **Steps:** `docs/DEPLOY.md` (dry run, deploy, record the addresses). CI runs the same script against a local anvil chain in the adapter job.

## Tests

- **`test/RefundIfWrongEscrow.t.sol` (unit):**
  - every deadline at its boundary;
  - quote checks and the EIP-3009 path;
  - pause scope and two-step ownership;
  - fee-on-transfer and reentrant tokens;
  - **settlement:**
    - HIT, MISS and FLAT in both directions, including the exact band edge and one unit past it;
    - VOID from a late entry round, from stall proofs, and from each bad-data reason (using a test-only `BadFeed`);
    - every malformed proof reverting;
    - the first round ever as a proof;
    - state and deadline checks, and settling while paused;
  - the feed allowlist at reveal, and feed-config validation;
  - fuzz.
- **`test/MockPriceFeed.t.sol`:**
  - the label;
  - pusher-only pushes and sane answers;
  - append-only, time-ordered rounds;
  - reads of missing rounds.
- **`test/RefundIfWrongEscrow.invariant.t.sol`:** a handler with `fail_on_revert = true` drives deposits, synthetic price pushes, seals, reveals, settlements with correct proofs, refunds, withdrawals and time jumps. Invariants:
  - balance = open + owed;
  - deposited = open + owed + withdrawn;
  - the seller is credited exactly the amounts of HIT calls, and PaidToSeller happens if and only if the call was a HIT;
  - open equals the sum of unsettled calls;
  - no call settles twice;
  - after every run, every call ends in one terminal state and every unit is withdrawn.
- **`test/Deploy.t.sol`:** the deploy script deploys the configured escrow and labelled feeds; it reverts on chains 1, 8453, 10, 42161, 11155111 and 84531, with any token other than Circle's test USDC on Base Sepolia, with shared roles and with a token address without code; the escrow rejects bad feed lists; `run()` reads the environment.
- **`test/CoreVectors.t.sol`** reads `packages/core/test/vectors/*.json`, so the contract matches the TypeScript core and viem on:
  - the seal commitment;
  - the call id;
  - the terms bounds;
  - the EIP-712 quote digest;
  - **all 106 score cases and all 19 price-check cases** computed by `packages/core`.

## Commands

From `contracts/`, with Foundry v1.9.0 and `pnpm install` done at the repo root:

```bash
forge fmt --check && forge build --sizes && forge test
```

```bash
pnpm lint:sol
```

```bash
forge coverage --report lcov && node scripts/check-coverage.mjs lcov.info 90
```

## Dependencies

- **OpenZeppelin Contracts 5.6.1:** from npm through pnpm (lockfile, 7-day release age, trust policy).
- **forge-std v1.17.0:** git submodule `lib/forge-std`, pinned to commit `f3dae6e`.
- **Test-only mocks, written from scratch:**
  - `test/mocks/MockUSDC.sol` (`MockUSDC3009` follows the EIP-3009 specification with FiatToken v2's checks);
  - `test/mocks/BadFeed.sol`.

## Lint exceptions (each one reviewed)

- **forge lint `block-timestamp`** (excluded in `foundry.toml`), and solhint **`not-rely-on-time`** (off): the deadlines are compared with `block.timestamp` by design. Windows are a minute or more, so a few seconds of sequencer drift cannot change an outcome (`docs/THREAT_MODEL.md` T15).
- **solhint `gas-indexed-events`** (off):
  - it asks for amounts and timestamps to be indexed;
  - indexed topics cost more gas than data words and don't help anyone filter by those values;
  - `callId`, `buyer`, `payee`, `feed` and `account` are indexed.
- **solhint `gas-strict-inequalities`** (off): deadlines and price rules use inclusive comparisons on purpose, exactly as in `packages/core`, for example "refund opens one second after the deadline" and "a move of exactly the band is FLAT".
- **solhint `gas-struct-packing`:** disabled on `Quote`, `Round` and `PriceCheck`. They are calldata- or memory-only, never stored, so packing gains nothing.
- **solhint `gas-small-strings`:**
  - disabled around the two EIP-712 type-hash constants: the standard fixes those strings, and the compiler hashes them at compile time;
  - disabled on `MockPriceFeed.LABEL_PREFIX`: a clear "not market data" label matters more than a few gas.
- **forge lint `reentrancy-events`:** disabled on the `Deposited` and `Scored` emits. The only calls before them are the `ecrecover` precompile and view reads of an allowlisted feed, both staticcalls that cannot change state or reenter. Every entry point is `nonReentrant`.
- **forge lint `require-revert-in-loop`:** disabled on the constructor's feed validation. It runs once at deployment over at most 8 entries, and a bad entry must stop the deployment.
- **Semgrep `solidity.performance.non-payable-constructor`:** suppressed on the escrow's and `MockPriceFeed`'s constructors. Neither contract has a way to return ETH, so a payable constructor could lock ETH sent at deployment, all to save a few gas once.
- **Semgrep `solidity.performance.state-variable-read-in-a-loop`:** suppressed on the one line in the constructor that writes a feed's bounds. Writing the allowlist is the point of that loop, and it runs once, at deployment, over at most 8 entries.
