# contracts

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

`RefundIfWrongEscrow.sol` holds test USDC per call and enforces the state machine from `packages/core`:
`Paid → Sealed → Revealed → Settled{PaidToSeller | Refunded}`.

**Status: M2b.** Not deployed anywhere, and no deploy script exists yet.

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
- **Reveal:** anyone with the opening, between target and `revealBy`.
- **Refund:** anyone may trigger it after each deadline.
- **Withdraw:** pull payments.
- **Owner (`Ownable2Step`) has one power: pause and unpause new deposits.**
  - Seal, reveal, refund and withdraw keep working while paused.
  - No function can move escrowed funds.
  - `USDC`, `SELLER` and `QUOTE_SIGNER` are immutable.
  - Renouncing ownership freezes the pause state; open calls still settle or refund.
- **No oracle settlement yet.**
  - Every call ends `Refunded` (fail closed) until M3 adds price settlement against a labelled mock feed.
  - The pay-the-seller path in `_settle` is unreachable until then.
- **EVM target `cancun`:**
  - Base Sepolia supports it, and OpenZeppelin 5.6's EIP712 needs `MCOPY`.
  - Chains below Cancun will need their own build profile when those adapters come (after 5 Dec).

## Tests

- **`test/RefundIfWrongEscrow.t.sol` (unit):**
  - every deadline at its boundary;
  - quote checks: wrong signer, tampering, malformed and high-s signatures, expiry, wrong buyer, a quote signed for another escrow;
  - EIP-3009 path: relayed without approval; nonce, amount and payee bound; expired authorization; replay;
  - pause scope and two-step ownership;
  - fee-on-transfer and reentrant tokens;
  - fuzz.
- **`test/RefundIfWrongEscrow.invariant.t.sol`:** a handler with `fail_on_revert = true`. Invariants:
  - balance = open + owed;
  - deposited = open + owed + withdrawn;
  - the seller is never credited before M3;
  - open equals the sum of unsettled calls;
  - no call settles twice;
  - after every run, a final sweep past all deadlines leaves every call refunded once and returns every unit.
- **`test/CoreVectors.t.sol`** reads `packages/core/test/vectors/*.json`, so the contract matches the TypeScript core and viem on:
  - the seal commitment;
  - the call id;
  - the terms bounds;
  - the EIP-712 quote digest.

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
- **`test/mocks/MockUSDC.sol`:** test-only tokens written from scratch. `MockUSDC3009` follows the EIP-3009 specification with FiatToken v2's checks.

## Lint exceptions (each one reviewed)

- **forge lint `block-timestamp`** (excluded in `foundry.toml`), and solhint **`not-rely-on-time`** (off): the deadlines are compared with `block.timestamp` by design. Windows are a minute or more, so a few seconds of sequencer drift cannot change an outcome (`docs/THREAT_MODEL.md` T15).
- **solhint `gas-indexed-events`** (off):
  - it asks for amounts and timestamps to be indexed;
  - indexed topics cost more gas than data words and don't help anyone filter by those values;
  - `callId`, `buyer`, `payee`, `feed` and `account` are indexed.
- **solhint `gas-strict-inequalities`:** disabled on one line in `refund`. Deadlines are inclusive, exactly as in `packages/core`, so the refund opens one second after the deadline.
- **solhint `gas-struct-packing`:** disabled on `Quote`. It is calldata-only and never stored, and the ABI encodes every field as a full word, so packing gains nothing.
- **solhint `gas-small-strings`:** disabled around the two EIP-712 type-hash constants. The standard fixes those strings exactly, and the compiler hashes them at compile time.
- **forge lint `reentrancy-events`:** disabled on the `Deposited` emit. The only call before it is the `ecrecover` precompile, a staticcall that cannot reenter. The token transfer comes after the event, and every entry point is `nonReentrant`.
- **Semgrep `solidity.performance.non-payable-constructor`:** suppressed on the constructor. The contract has no way to return ETH, so a payable constructor could lock ETH sent at deployment, all to save a few gas once.
