# Provenance: reused and adapted code

This file records every piece of code that comes from somewhere other than this repository. The submission form
must say clearly what was built during the Quest Period (rules section 6.2). This register is the source for that
statement.

Rules for every entry:

- Name the source repository, the exact commit, the licence and the files.
- Say whether the code was copied unchanged or adapted, and list what changed.
- Put an attribution comment at the top of each copied or adapted file. Example:
  `// Adapted from metafrogmeme-droid/proof-of-call@f8dddcb (MIT, Patrick Baur / RUNECLAW).`
- Never modify the source repositories. The ARB repo in particular stays untouched.
- Claw Guard wording, if any of it is reused: "uses checks adapted from our unaudited Claw Guard prototype". It is
  an unaudited prototype that ran in a paused demo on Arbitrum One. It is not a wallet firewall.

## Register

As of M1, **no code has been copied** into this repository. The rows below are planned sources. Each one moves to
"copied" or "adapted" in the PR that brings it in.

| Planned use | Source | Commit | Licence | Status |
|---|---|---|---|---|
| Seal commitment layout (seal format v1) | `metafrogmeme-droid/proof-of-call` commitment layout (`abi.encode(chainid, contract, publisher, callId, feed, direction, salt)`) | `f8dddcb` | MIT | **not copied.** M1 wrote `packages/core/src/seal.ts` from scratch to the same byte layout, so a seal checks with Proof of Call's `computeCommitment`. Byte-identity is tested against viem's ABI encoder, not against Proof of Call code. Copying actual files still needs Patrick's OK (open question 12) |
| Oracle round proofs, stall proofs, bad-data checks | `metafrogmeme-droid/proof-of-call` `src/ProofOfCall.sol` | `f8dddcb` | MIT | **not copied.** M3 wrote `settle` and its helpers from scratch, following the public description in `docs/PLAN.md` §3.1 and the rules in `packages/core/src/rules.ts` |
| Mock price feed | `metafrogmeme-droid/proof-of-call` `src/mocks/MockAggregatorV3.sol`, `src/interfaces/IAggregatorV3.sol` | `f8dddcb` | MIT | **not copied.** M3 wrote `MockPriceFeed.sol` from scratch. `IAggregatorV3.sol` is Chainlink's public AggregatorV3 read interface, written out from its documented signatures |
| x402 paywall and USDC payment code | x402 Agent Paywall Kit (repo to be confirmed) and `metafrogmeme-droid/claw-checkout` | to be confirmed | to be confirmed | planned (M5); open question 6 |
| Allowlist / cap checks on the seller payout | `metafrogmeme-droid/ARB` (Claw Guard EVM contracts) | `c653141` | to be confirmed | optional; open question 7 |

## Third-party dependencies

Third-party libraries are used as pinned dependencies, not copied. Each one is listed here with its version when it
is added. Exact resolved versions, transitive ones included, are in `pnpm-lock.yaml`.

| Package | Version | Licence | Used for | Added |
|---|---|---|---|---|
| `@noble/hashes` | 2.4.0 | MIT | keccak-256 in `packages/core` (its only runtime dependency) | M1 |
| `viem` | 2.57.17 | MIT | dev in `packages/core`: independent reference encoder for the test vectors (M1); runtime dependency of `packages/adapter-base`: the Base Sepolia client (M4) | M1, M4 |
| `typescript` | 6.0.3 | Apache-2.0 | dev: strict typecheck | M1 |
| `eslint`, `@eslint/js`, `typescript-eslint`, `globals` | 10.14.0, 10.0.1, 8.72.1, 16.5.0 | MIT | dev: lint | M1 |
| `prettier` | 3.9.10 | MIT | dev: formatting check | M1 |
| `vitest`, `@vitest/coverage-v8` | 5.1.0 | MIT | dev: unit tests and coverage | M1 |
| `@types/node` | 22.20.5 | MIT | dev: Node types for tests | M1 |
| `@openzeppelin/contracts` | 5.6.1 | MIT | escrow contract: `IERC20`, `SafeERC20`, `ReentrancyGuard`, `SafeCast` (M2a); `EIP712`, `ECDSA`, `Ownable2Step`, `Pausable` (M2b); test mocks use `ERC20`, `EIP712`, `ECDSA` | M2a, M2b |
| `solhint` | 6.2.5 | MIT | dev: Solidity lint | M2a |
| `forge-std` (git submodule `contracts/lib/forge-std`) | v1.17.0, commit `f3dae6e` | MIT or Apache-2.0 | dev: forge test helpers | M2a |
| `hono` | 4.13.17 | MIT | x402 server: HTTP routing and middleware (no dependencies, no install scripts) | M5a |
| `@hono/node-server` | 1.19.18 | MIT | x402 server: runs the Hono app on Node's HTTP server (no dependencies, no install scripts) | M5a |
| Foundry (`forge`, tool only) | v1.9.0 (commit `6056c58`); CI uses `foundry-rs/foundry-toolchain` v1.9.2 pinned by SHA | MIT or Apache-2.0 | build, test, coverage, fmt | M2a |

No front-end framework is used: the buyer page (M7) is plain TypeScript, so React and Vite, planned in M0, were not needed.

Third-party data, not in the repo: the DB-IP "IP to Country Lite" database (CC BY 4.0), downloaded by a human for the x402 server's geo-block. Pages that use it must credit DB-IP. The tests use a fixture that maps only reserved documentation address ranges to synthetic countries.

The escrow contract (`contracts/src/RefundIfWrongEscrow.sol`, M2a, M2b and M3) was written from scratch in this repository, along with its interfaces `IERC3009.sol` and `IAggregatorV3.sol`, `MockPriceFeed.sol`, its tests and the test-only token and feed mocks. The EIP-3009 mock follows the public EIP-3009 specification.
- M7's buyer page (`apps/web`), the server's browser pages and static routes, `docs/DEMO.md` and their tests were written from scratch in this repository. There are no new dependencies: the page is plain TypeScript compiled by `tsc`. It shows the DB-IP credit that the CC BY 4.0 licence requires.
- M6's seller agent (`apps/seller-agent`: the opening store, the demo strategy, the seal, reveal and settle steps and the CLI) and its tests were written from scratch in this repository. It has no new dependencies.
- M5's x402 server (`apps/x402-server`: IP parsing, the DB-IP CSV parser, the country resolver, the gates, the status API, the `escrow-3009` codecs and the paid flow) and its tests were written from scratch in this repository. The `escrow-3009` messages follow the shape of x402's public payment-requirements and `X-PAYMENT` format; no x402 library or Paywall Kit code was used (open question 6).
- M4's Base adapter (`packages/adapter-base`), the deploy script (`contracts/script/Deploy.s.sol`), the deploy runbook and their tests were written from scratch in this repository. `src/abi.ts` is generated from this repository's own Foundry build. No code was copied from any other repository.
- The private `proof-of-call` repo was not opened while M2a, M2b and M3 were built (instruction of 24 Nov). Claw Checkout and ARB were not read at all.
- M3's round-proof approach (first round at or after the reference time, proven with its predecessor; stall proof; malformed proofs revert) follows the description in `docs/PLAN.md` §3.1, which records the 23 Nov plan-mode reading. No code from that repository was copied.
- Two things in M2a trace back to the plan-mode reading of `proof-of-call` on 23 Nov (`docs/PLAN.md` §3.1):
  - the seal commitment layout (`commitmentOf`), which is the public format this project is meant to be compatible with;
  - the `forge fmt` style settings in `contracts/foundry.toml`, which match that repository's.
- No code from it was copied.

## Built during the Quest Period

This repository was created on 22 Nov 2026 (initial commit). Everything not listed in the register above is new
work in this repository. The Official Rules, read on 26 Nov and again on 6 Dec 2026, give the Quest Period as 5 Nov to 12 Dec 2026, so
all of it falls inside the Quest Period. `docs/submission/form.md` turns this register into the form's "what was
built during the Quest Period" answer.

- The submission drafts (`docs/submission/`: the video script, the X post and the form answers) and their checks
  (`test/submission.test.ts`) were written from scratch in this repository. They use no new dependencies.
- R1 (6 Dec 2026): the demo signing key loader and its limits (`apps/x402-server/src/demoKey.ts` and `limits.ts`),
  the no-US notice check (`noticeCheck.ts`), the stated country source and their tests were written from scratch in
  this repository. There is no new dependency: the key is handled with viem, which the server already used. No code
  was copied from any other repository, and nothing under a GPL, AGPL or LGPL licence was added.
- The seller agent's live mode (6 Dec 2026): the seller key loader (`apps/seller-agent/src/sellerKey.ts`), the live
  checks in `apps/seller-agent/src/cli.ts` and their tests were written from scratch in this repository, following
  the server's demo key loader. There is no new dependency: the key is handled with viem, which the agent already
  used. No code was copied from any other repository, and nothing under a GPL, AGPL or LGPL licence was added.
