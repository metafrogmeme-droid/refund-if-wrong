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

As of PR #0, **no code has been copied** into this repository. The rows below are planned sources. Each one
moves to "copied" or "adapted" in the PR that brings it in.

| Planned use | Source | Commit | Licence | Status |
|---|---|---|---|---|
| Seal commitment layout and codec (seal format v1) | `metafrogmeme-droid/proof-of-call` `packages/core/src/commitment.ts`, `opening.ts` | `f8dddcb` | MIT | planned (M1); copying from a private repo into this one needs Patrick's OK (open question 12) |
| Oracle round proofs, stall proofs, bad-data checks | `metafrogmeme-droid/proof-of-call` `src/ProofOfCall.sol` | `f8dddcb` | MIT | planned (M3) |
| Mock price feed | `metafrogmeme-droid/proof-of-call` `src/mocks/MockAggregatorV3.sol`, `src/interfaces/IAggregatorV3.sol` | `f8dddcb` | MIT | planned (M3) |
| x402 paywall and USDC payment code | x402 Agent Paywall Kit (repo to be confirmed) and `metafrogmeme-droid/claw-checkout` | to be confirmed | to be confirmed | planned (M5); open question 6 |
| Allowlist / cap checks on the seller payout | `metafrogmeme-droid/ARB` (Claw Guard EVM contracts) | `c653141` | to be confirmed | optional; open question 7 |

## Third-party dependencies

Third-party libraries (OpenZeppelin Contracts, viem, @noble/hashes, Hono, React, Vite, Foundry's forge-std) are
used as pinned dependencies, not copied. Each one is listed here with its version when it is added.

## Built during the Quest Period

This repository was created on 22 Nov 2026 (initial commit). Everything not listed in the register above is new
work in this repository. Confirm the official Quest Period dates against the rules before filling in the
submission form (open question 16).
