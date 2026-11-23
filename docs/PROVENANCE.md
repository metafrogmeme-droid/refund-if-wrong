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
| Oracle round proofs, stall proofs, bad-data checks | `metafrogmeme-droid/proof-of-call` `src/ProofOfCall.sol` | `f8dddcb` | MIT | planned (M3) |
| Mock price feed | `metafrogmeme-droid/proof-of-call` `src/mocks/MockAggregatorV3.sol`, `src/interfaces/IAggregatorV3.sol` | `f8dddcb` | MIT | planned (M3) |
| x402 paywall and USDC payment code | x402 Agent Paywall Kit (repo to be confirmed) and `metafrogmeme-droid/claw-checkout` | to be confirmed | to be confirmed | planned (M5); open question 6 |
| Allowlist / cap checks on the seller payout | `metafrogmeme-droid/ARB` (Claw Guard EVM contracts) | `c653141` | to be confirmed | optional; open question 7 |

## Third-party dependencies

Third-party libraries are used as pinned dependencies, not copied. Each one is listed here with its version when it
is added. Exact resolved versions, transitive ones included, are in `pnpm-lock.yaml`.

| Package | Version | Licence | Used for | Added |
|---|---|---|---|---|
| `@noble/hashes` | 2.4.0 | MIT | keccak-256 in `packages/core` (its only runtime dependency) | M1 |
| `viem` | 2.57.17 | MIT | dev only: independent reference encoder for the seal and call id test vectors | M1 |
| `typescript` | 6.0.3 | Apache-2.0 | dev: strict typecheck | M1 |
| `eslint`, `@eslint/js`, `typescript-eslint`, `globals` | 10.14.0, 10.0.1, 8.72.1, 16.5.0 | MIT | dev: lint | M1 |
| `prettier` | 3.9.10 | MIT | dev: formatting check | M1 |
| `vitest`, `@vitest/coverage-v8` | 5.1.0 | MIT | dev: unit tests and coverage | M1 |
| `@types/node` | 22.20.5 | MIT | dev: Node types for tests | M1 |

Planned later: OpenZeppelin Contracts and forge-std (M2), Hono (M5), React and Vite (M7).

## Built during the Quest Period

This repository was created on 22 Nov 2026 (initial commit). Everything not listed in the register above is new
work in this repository. Confirm the official Quest Period dates against the rules before filling in the
submission form (open question 16).
