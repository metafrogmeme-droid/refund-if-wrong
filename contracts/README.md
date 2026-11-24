# contracts

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

`RefundIfWrongEscrow.sol` holds test USDC per call and enforces the state machine from `packages/core`:
`Paid → Sealed → Revealed → Settled{PaidToSeller | Refunded}`.

**Status: M2a skeleton.** Not deployed anywhere, and no deploy script exists yet.

- **In M2a:**
  - deposit (approve and pull, with a received-amount check);
  - seal (seller only, within the seal window);
  - reveal (anyone with the opening, between target and `revealBy`);
  - timeout refunds (anyone, after each deadline);
  - pull-payment `withdraw`;
  - events and custom errors.
- **No admin at all:** no owner, no pause, no function that can move escrowed funds.
- **No oracle settlement yet.** Every call ends `Refunded` (fail closed) until M3 adds price settlement against a labelled mock feed. The pay-the-seller path in `_settle` is unreachable until then.
- **Later:**
  - M2b: quote signatures, EIP-3009 deposits, pause of new deposits, invariant tests;
  - M3: oracle round proofs and settlement.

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

`test/CoreVectors.t.sol` reads `packages/core/test/vectors/*.json`, so the contract and the TypeScript core must agree on:
- the seal commitment;
- the call id;
- the terms bounds.

## Dependencies

- **OpenZeppelin Contracts 5.6.1:** from npm through pnpm (lockfile, 7-day release age, trust policy).
- **forge-std v1.17.0:** git submodule `lib/forge-std`, pinned to commit `f3dae6e`.

## Lint exceptions (each one reviewed)

- **forge lint `block-timestamp`** (excluded in `foundry.toml`), and solhint **`not-rely-on-time`** (off): the deadlines are compared with `block.timestamp` by design. Windows are a minute or more, so a few seconds of sequencer drift cannot change an outcome (`docs/THREAT_MODEL.md` T15).
- **solhint `gas-indexed-events`** (off):
  - it asks for amounts and timestamps to be indexed;
  - indexed topics cost more gas than data words and don't help anyone filter by those values;
  - `callId`, `buyer`, `payee`, `feed` and `account` are indexed.
- **solhint `gas-strict-inequalities`:** disabled on one line in `refund`. Deadlines are inclusive, exactly as in `packages/core`, so the refund opens one second after the deadline.
