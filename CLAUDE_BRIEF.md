CLAUDE BUILD BRIEF: REFUND-IF-WRONG SIGNALS
Owner: HUMANOID-TRADERS / RUNECLAW. Approved by Patrick on 22 Nov 2026, 19:09 CET.
Repo: github.com/metafrogmeme-droid/refund-if-wrong (private)
MVP chain: Base Sepolia only. Target: Base Builder Quest "Stocks Maxxing", Agentic Stock
Finance track. Deadline 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec), the
Quest's own. (Dates updated on 6 Dec 2026 with R1: until then this brief gave 5 Dec as the target.)
https://www.base.org/stocksmaxxing  rules: https://www.base.org/stocksmaxxing/rules

1. GOAL AND USERS
A stock agent sells sealed calls on tokenized stocks, one call at a time, paid in test USDC
over x402. The payment sits in an escrow contract. When the call expires, an oracle price
decides: if the call hit, the agent is paid; if it missed, the buyer is refunded
automatically. Pitch (mechanism, not a promise): "pay only if the call is right" (test funds only).
Users: (a) buyers (agents or people) who want a call with skin in the game;
(b) our stock agent as the seller; (c) judges watching the demo.
No US users. The demo and UI must show a no-US-users notice and must not target US users.

2. MVP SCOPE (ONE CHAIN ONLY)
- Chain-agnostic core (TypeScript): seal format (compatible with Proof of Call / HashKey
  Seal), escrow state machine (Paid -> Sealed -> Revealed -> Settled{Paid|Refunded}),
  hit/miss rule, timeout rule. No chain code in the core.
- Chain adapter interface plus ONE adapter: Base Sepolia (Solidity + Foundry, viem client).
- Escrow contract: holds test USDC per call; releases to seller on hit, refunds buyer on miss
  or if the seller fails to reveal by a deadline. Pull-payment pattern.
- x402 paywall: reuse the x402 Agent Paywall Kit and Claw Checkout USDC code; the 402
  response points the buyer to pay into escrow; the sealed call is delivered after payment,
  the plaintext only at reveal.
- Oracle: a price source available on Base Sepolia for a tokenized-stock or proxy feed
  (investigate Chainlink / Pyth on Base Sepolia in plan). Staleness checks, fail closed:
  if no valid price, refund.
- Optional reuse of Claw Guard EVM contracts from metafrogmeme-droid/ARB pinned at c653141
  (e.g. allowlist / cap checks on the seller payout). Copy with attribution, do not modify
  the ARB repo.
- Minimal web page: buy flow, sealed-call receipt, settlement result, disclaimer.
Out of MVP: other chains, mainnet, real USDC, real stocks, KYC, fees, US access.

3. DATES
- 23 Nov: plan in Plan mode, open PR #0 (plan + open questions) as draft.
- by 26 Nov: M1 ready (core + adapter interface + escrow contract skeleton with tests).
- by 2 Dec: MVP feature-complete on Base Sepolia.
- 3-4 Dec: Loom demo, README, X post draft, submission form draft.
- 6 Dec: R1, submission-ready (demo signing key, stated country source, no-US notice check).
- by 12 Dec (before 23:59 UTC): submit ONLY with Patrick's explicit yes.

4. MILESTONES (EACH A SMALL DRAFT PR)
M0 Plan: architecture, oracle choice, x402 flow, open questions.
M1 Core: seal schema (versioned), commit/reveal, escrow state machine, hit/miss + timeout
   rules, ChainAdapter interface. Pure TS, unit tested.
M2 Escrow contract (Foundry): deposit, seal, reveal, settle, refund, timeout refund; events.
M3 Oracle module: price read + staleness/confidence; mock oracle for tests.
M4 Base adapter: implements ChainAdapter with viem on Base Sepolia.
M5 x402 server: reuse Paywall Kit / Claw Checkout USDC; 402 -> escrow deposit -> receipt.
M6 Seller agent stub: emits sealed calls (dry-run default, no trading).
M7 Web page + docs + demo script.
After the submission (each its own small PR, testnet first): adapters for Solana (devnet), Arbitrum
(Sepolia), other EVM L2s, and chains we already use: QIE, HSK (HashKey Chain), NEAR,
Concordium, Injective. Keep the seal format identical so a call sealed on one chain can be
verified on another.

5. ARCHITECTURE
packages/core       chain-agnostic types, seal codec, escrow state machine, rules. No I/O.
packages/adapter-base  ChainAdapter for Base Sepolia (viem).
contracts/          Solidity escrow (Foundry), optional Claw Guard checks (from ARB@c653141).
apps/x402-server    paywall endpoint, returns 402 with escrow payment details.
apps/seller-agent   produces sealed calls (dry-run).
apps/web            buyer UI and receipts.
ChainAdapter interface: chainId, deposit(callId, amount), seal(callId, commit),
reveal(callId, call, salt), settle(callId, oracleRef), refund(callId), getEscrow(callId).
The core decides hit/miss from (call, price, time); adapters and contracts enforce it.

6. THREAT MODEL
- Seller sees price after payment and only reveals winners: unrevealed by deadline = refund.
- Seller seals after the fact: seal must be on-chain before the reference time; contract
  checks block timestamp.
- Oracle stale/manipulated/unavailable: staleness + bounds; failure = refund (fail closed).
- Reentrancy and double settle/refund: checks-effects-interactions, ReentrancyGuard, single
  terminal state, pull payments.
- USDC decimals / rounding: tests for 6-decimal amounts; no fee maths in MVP.
- x402 replay / payment-not-in-escrow: receipt bound to callId and buyer; verify on-chain.
- Call leakage before payment: only the commitment is public until reveal.
- Admin abuse: no admin path to move escrowed funds; pause stops new deposits only.
- Regulatory: securities/investment-advice risk. Test funds only, no US users, disclaimer,
  no claim of rights in any underlying company, no named-issuer endorsement.
- Keys: none in repo; Base Sepolia test key generated locally and gitignored.

7. TESTS AND STRICT CI (GITHUB ACTIONS, ON EVERY PR)
- Lint: eslint + prettier; solhint; forge fmt --check.
- Typecheck: tsc --noEmit strict.
- Unit tests: vitest for core (>=90% line coverage enforced); forge test with fuzz and
  invariant tests for escrow (every deposit ends in exactly one of paid/refunded).
- Coverage: forge coverage + vitest coverage, CI fails below threshold.
- Semgrep (default + solidity + secrets rules) and gitleaks on every push and PR.
- No paid services or live API keys in CI. Pin action versions.

8. HONESTY AND CLAIMS RULES
- Exact disclaimer on README, UI, Loom and any X copy (use verbatim):
  "Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not
  investment advice or a recommendation to trade. Not available to US persons. Unaudited."
- No hit-rate promises, no "guaranteed refund" (say "refund rule enforced by the escrow
  contract on testnet"), no results figures in README, UI, Loom or any copy.
- No performance claims: never say the agent is accurate or profitable. "Refund if wrong" is
  a mechanism description, not a promise of returns.
- Never overclaim Claw Guard: it is an unaudited prototype in a paused demo on Arbitrum One,
  not a wallet firewall. If reused, say "uses checks adapted from our unaudited Claw Guard
  prototype".
- Do not imply endorsement by Base, Coinbase, any tokenized-stock issuer or public company,
  and do not claim any rights in an underlying company (rules section 6.7).
- The submission form must say clearly what was built during the Quest Period (rules 6.2).

9. HARD RULES
- Plan mode first; present the plan; Accept edits mode only after approval.
- Draft PRs only. Never merge. No pushes to main after the initial commit.
- No private keys, seed phrases or API keys in repo, logs or chat. No mainnet. No deploys a
  human did not run. No paid services. Testnet and test USDC only.
- Commit author: HUMANOID-TRADERS <313699818+metafrogmeme-droid@users.noreply.github.com>
- Open questions go in the PR description under "Open questions".
- Do not register, submit, post on X, or contact anyone.

10. SUBMISSION CHECKLIST (ALL NEED PATRICK'S YES)
Per the official rules (section 5) a Submission is BOTH:
[ ] A public X post with a video demo (e.g. Loom) explaining how it works, tagging
    @buildonbase (plus any tags the Quest Page requires). Marketing drafts; Patrick approves.
[ ] The official Submission Form on the Quest Page, with the X post link and the track
    (Agentic Stock Finance), stating what was built during the Quest Period.
[ ] Repo link (making it public needs Patrick's yes)
[ ] Testnet is allowed and not judged less favourably (rules section 5).
[ ] Eligibility: 18+, not OFAC-sanctioned; Patrick confirms the team representative.
[ ] Disclaimer present in post, video, repo and UI.
[ ] Patrick reads the arbitration/licence terms (rules sections 10 and 15).

11. OPEN QUESTIONS FOR PR #0
- Which tokenized stock / price feed exists on Base Sepolia? If none, use a clearly labelled
  mock feed and say so.
- How is "no US users" enforced in the demo (notice only vs geo-block)? Patrick to decide.
- Settlement window and reveal deadline lengths.
- Which parts of Paywall Kit / Claw Checkout USDC are reused, from which commits.

## Geo rule
Geo rule (Patrick, 22 Nov 2026 19:21 CET): BOTH a geo-block AND the notice. The app must block US persons (IP-based geo check at the edge or middleware, plus an "I am not a US person" attestation before any paid call), and show the "Not available to US persons" notice. Treat the geo-block as a required MVP item with tests.
