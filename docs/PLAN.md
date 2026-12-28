# Refund-if-Wrong Signals: plan (M0)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a
> recommendation to trade. Not available to US persons. Unaudited.

Status: M1 to M7 merged (core, escrow, price settlement against a labelled mock feed, Base adapter with deploy script and runbook, x402 server with geo-block, attestation and the escrow-3009 paid flow, seller agent stub with dry run by default, buyer page with demo script and README). R1 (6 Dec 2026): submission-ready, with the x402 server's demo signing key, the stated country source and the no-US notice check. Nothing deployed. Source of truth: [`CLAUDE_BRIEF.md`](../CLAUDE_BRIEF.md).
Threat model: [`THREAT_MODEL.md`](THREAT_MODEL.md). Reused-code register: [`PROVENANCE.md`](PROVENANCE.md).
Open questions are at the end of this file and in the PR #0 description. Where something is undecided, this plan
gives a **proposal** and the matching open question. Nothing here is a final decision until Patrick answers.

## 1. What we build

A stock agent (the seller) sells one sealed call at a time on a tokenized-stock price, paid in test USDC over
x402. The payment is held by an escrow contract on Base Sepolia. When the call's horizon has passed, an oracle
price decides the outcome:

- hit: the escrow releases the payment to the seller;
- miss (or no valid price, or the seller does not seal or reveal in time): the escrow refunds the buyer.

"Refund if wrong" describes this mechanism. It is not a promise of returns. The refund rule is enforced by the
escrow contract on testnet.

Out of the MVP: other chains, mainnet, real USDC, real stocks, KYC, fees, US access.

## 2. Hard rules this plan follows

- Draft PRs only. Never merge. No pushes to `main`.
- No private keys, seed phrases or API keys in the repo, logs or chat. Test keys are generated locally by a human
  and gitignored.
- No mainnet. No deploys that a human did not run. No paid services. Testnet and test USDC only.
  - One exception, approved by Patrick on 7 Dec 2026 at 14:47 CET (R2): read-only Base mainnet data for the reference data beside each call. No wallet, no signing, no transactions, no funds.
- Do not register, submit, post on X or contact anyone.
- Disclaimer used verbatim. No performance or hit-rate claims. Claw Guard, if reused, is described only as
  "uses checks adapted from our unaudited Claw Guard prototype".

## 3. Research findings (23 Nov 2026)

### 3.1 Proof of Call (seal format and oracle proofs)

Read from `metafrogmeme-droid/proof-of-call` at `f8dddcb` (MIT, Patrick Baur / RUNECLAW):

- Commitment: `keccak256(abi.encode(chainid, address(this), publisher, callId, feed, direction, salt))`.
- `direction`: `UP = 1`, `DOWN = 2`. `salt`: 32 bytes from a CSPRNG. `callId`: bytes32, unique per publisher.
- Scoring against a Chainlink-style `AggregatorV3` feed with **round proofs**: the entry round is the first round
  with `updatedAt >= sealedAt` and the exit round the first with `updatedAt >= target`. Each is proven by reading
  round `r` and `r - 1`. A stall proof (feed silent for more than `maxGap`) gives `VOID`. Bad data
  (`answer <= 0`, `answeredInRound < roundId`, `updatedAt > now`) gives `VOID`. Malformed proofs revert.
- An unrevealed call expires as a miss. `MockAggregatorV3` (8 decimals, deployer-only writes) is the testnet stand-in.

We reuse the commitment layout (section 5), the round-proof logic and the mock feed design, adapted with
attribution (see [`PROVENANCE.md`](PROVENANCE.md)). The "HashKey Seal" was a design reference for Proof of Call
and is not copied here either.

### 3.2 Oracle on Base Sepolia

Found by web search. The base.org and Chainlink docs pages could not be opened from the build environment, so
these points need confirming before we rely on them:

- **Chainlink:** the tokenized-equity feeds (24/5 US equities, Coinbase tokenized stocks) are listed for
  **Base mainnet**. No Base Sepolia equity feed was found. Chainlink does run crypto feeds on Base Sepolia.
  Sources: <https://docs.chain.link/data-feeds/tokenized-equity-feeds>, <https://docs.base.org/tools/oracles>.
- **Pyth:** there is a Pyth contract on Base Sepolia (`0xA2aa501b19aff244D90cc15a4Cf739D2725B5729`) and Pyth has
  equity feeds. Pyth is a pull oracle: price updates come from Hermes, and since the Pyth Core upgrade on
  26 Aug 2026 **Hermes requires an API key** (free trial, then paid plans). That conflicts with "no API keys"
  and "no paid services". Sources: <https://docs.pyth.network/price-feeds/core/contract-addresses/evm>,
  <https://docs.pyth.network/price-feeds/core/api-instances-and-providers/hermes>.

**Proposal (open question 2):** for the MVP, a clearly labelled **mock `AggregatorV3` feed** on Base Sepolia
("MOCK FEED: demo prices, not market data"). It sits behind an oracle interface, so a real feed can be plugged in
later without changing the core or the escrow rules. The mock feed's operator could decide outcomes. That is a
disclosed demo limitation (threat model T3). The pusher key is separate from the seller key.

### 3.3 Test USDC and x402

- Base Sepolia USDC (Circle, test token): `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, a FiatToken proxy.
  EIP-712 domain name "USDC", version "2". It supports EIP-3009 (`transferWithAuthorization`,
  `receiveWithAuthorization`). Test funds come from Circle's free faucet.
  - **Confirmed with read-only calls on 25 Nov 2026 (block 63430788):** `name()` "USDC", `version()` "2", 6 decimals;
    `DOMAIN_SEPARATOR` and `RECEIVE_WITH_AUTHORIZATION_TYPEHASH` match what the Base adapter computes. The token has
    no EIP-5267 `eip712Domain()`, so the adapter reads `name()` and `version()`. Values and commands: `DEPLOY.md`
    step 0.
  - That `receiveWithAuthorization` requires the payee to be `msg.sender` is FiatToken v2 behaviour and cannot be
    seen with a read-only call. The escrow always calls it with itself as the payee.
- The standard x402 `exact` scheme on Base Sepolia settles through `transferWithAuthorization` to a `payTo`
  address. Funds sent that way reach the escrow without saying which call they pay for, and a front-runner could
  submit the authorization so the escrow never books it. So we use an **escrow variant** of the x402 flow,
  `escrow-3009` (section 7): the escrow contract itself pulls the payment with `receiveWithAuthorization` and
  books it to a callId in the same transaction.

### 3.4 Not available in this session

- `claw-checkout` and `ARB` (Claw Guard at `c653141`) could not be read: the clone was blocked by the session's
  permission check, and I did not work around it.
- The "x402 Agent Paywall Kit" repo was not found by a code search of the owner's repositories.
- The quest pages (`base.org/stocksmaxxing` and `/rules`) could not be reached from the build environment. This
  plan relies on the brief's summary of the rules.

All of these are open questions (6, 7, 16).

## 4. Architecture

pnpm workspaces, Node 22, TypeScript strict, Foundry for Solidity.

```
packages/core          chain-agnostic types, seal codec v1, escrow state machine, hit/miss + timeout rules,
                       ChainAdapter + OracleRef types, DISCLAIMER constant. No I/O. Only runtime dep: @noble/hashes.
packages/adapter-base  ChainAdapter for Base Sepolia (viem). ABIs and addresses.
contracts/             Foundry: RefundIfWrongEscrow.sol, oracle round-proof library, MockAggregatorV3
                       (adapted from Proof of Call), interfaces. OpenZeppelin v5 as a pinned submodule.
apps/x402-server       Hono on Node: geo-block + attestation middleware, 402 quotes, escrow deposit relay,
                       receipt and status API. Also serves the apps/web build, so one origin has one geo gate.
apps/seller-agent      produces sealed calls. Dry-run by default; --live sends testnet transactions only,
                       with a local gitignored key. No trading.
apps/web               Vite + React static UI: no-US notice, attestation, buy flow, sealed-call receipt,
                       settlement result, disclaimer.
docs/                  PLAN, THREAT_MODEL, PROVENANCE, later X402_FLOW, DEMO and submission drafts.
```

How core purity is enforced:
- An ESLint `no-restricted-imports` rule in `packages/core` blocks `viem`, `node:*`, `fs`, `http`, `net` and
  the `fetch` global.
- A unit test checks that `packages/core/package.json` lists only the allowed runtime dependencies.

The core decides hit or miss from (call, prices, times). Adapters and the contract enforce the same rule. Shared
JSON test vectors are run by both vitest and `forge test`, so the two cannot drift apart.

## 5. Seal format v1 (Proof of Call compatible)

```
commitment = keccak256( word(chainId) ‖ word(contract) ‖ word(publisher) ‖ callId ‖ word(feed)
                        ‖ word(direction) ‖ salt )
```

- Every field is one 32-byte ABI word, in the Proof of Call field order.
- **Proof of Call compatible:** for EVM values (a 20-byte address left-padded to 32 bytes) the bytes are
  identical to PoC's `abi.encode(...)`. A seal can therefore be checked with PoC's `computeCommitment`.
- **Chain-agnostic:** 32-byte identifiers from non-EVM chains (e.g. Solana, NEAR) fit the same layout, so a call
  sealed on one chain can be verified on another.
- Hidden until reveal: `feed` (which asset) and `direction`. The 32-byte `salt` stops brute force over the small
  set of (feed, direction) pairs.
- Off-chain envelope, versioned JSON:
  `{ "type": "refund-if-wrong-seal", "version": 1, "chain": "eip155:84532", "contract", "publisher", "callId", "commitment", ... }`.
  The opening (`feed`, `direction`, `salt`) is a separate file that stays private until reveal.
- Tests: fixed vectors checked against PoC's encoding and against the Solidity implementation.

Whether "compatible" should mean exactly this is open question 12.

## 6. Escrow state machine and rules

```
            deposit                 seal                    reveal                settle
  (none) ──────────► Paid ─────────────► Sealed ─────────────► Revealed ────────────► Settled{Paid | Refunded}
                      │  no seal by        │  no reveal by        │  no settle by
                      └── sealDeadline ────┴── revealBy ──────────┴── settleBy ──────► Settled{Refunded}
```

Each deposit ends in exactly one terminal state, `Settled{Paid}` or `Settled{Refunded}`. Every transition
happens at most once.

| Step | Who | When | Effect |
|---|---|---|---|
| deposit | buyer (via x402 server relay) | quote not expired, not paused | records buyer, amount, terms snapshot, `paidAt` |
| seal | seller only | `now <= paidAt + sealWindow` | records `commitment`, `sealedAt = block.timestamp`, `target = sealedAt + horizon` |
| reveal | anyone with the opening | `target <= now <= revealBy` | checks the opening against the commitment; feed was allowlisted at seal time |
| settle | anyone | after reveal, `now <= settleBy` | proves entry/exit prices, computes the outcome, credits seller or buyer |
| refund | anyone | a deadline has passed in Paid, Sealed or Revealed | credits the buyer |
| withdraw | the credited account | any time, also while paused | pull payment of the credited balance |

`revealBy = target + maxGap + revealWindow`; `settleBy = revealBy + settleWindow`.

**Hit/miss rule** (integer arithmetic, identical in TypeScript and Solidity):

1. `VOID` if the entry or exit price is unusable: the feed was silent for longer than `maxGap` (stall proof), or
   the proven round is more than `maxGap` after its target, or `answer <= 0`, or `answeredInRound < roundId`, or
   `updatedAt > now`, or the price is outside the configured bounds.
2. `FLAT` if `|exit - entry| * 10_000 <= entry * flatBandBps`.
3. `HIT` if the price moved in the called direction. Otherwise `MISS`.

**Payout:** `HIT` pays the seller. `MISS`, `VOID` and `FLAT` refund the buyer (fail closed; `FLAT` is open
question 9). The entry price is the first round at or after `sealedAt`. The seal is therefore always on-chain
before the reference time, and nobody can pick an earlier price.

**Proposed demo parameters** (open question 5):

| Parameter | Proposal |
|---|---|
| `horizon` | 15 to 60 min (demo) |
| `sealWindow` | 10 min after payment |
| `maxGap` | 1 h |
| `revealWindow` | 1 h |
| `settleWindow` | 24 h |
| `flatBandBps` | 10 bps |
| price per call | 1.00 test USDC (6 decimals) |

## 7. x402 flow (`escrow-3009`)

```
Buyer                      x402-server (geo gate)                 Escrow (Base Sepolia)        USDC (test)
  │ POST /calls/quote  ──────►│ geo: US/unknown → 451
  │  + "I am not a US person" │ no attestation  → 403
  │◄── 402 accepts[escrow-3009: escrow, amount, callId, signed quote, typed data]
  │ sign ReceiveWithAuthorization (nonce = callId)
  │ POST again + X-PAYMENT ──►│ re-check geo + attestation, verify signature off-chain
  │                           │ depositWithAuthorization(quote, quoteSig, auth) ──►│ receiveWithAuthorization ──►│
  │                           │◄── tx receipt; read Deposited(callId, buyer, amount) on-chain
  │◄── 200 receipt {callId, buyer, txHash, terms, status: Paid}
  │ GET /calls/:callId  ─────►│ status; after seal: commitment, sealedAt, target, revealBy
  │                           │ after reveal: plaintext call + settlement result
```

- **callId:** `keccak256(chainid, escrow, buyer, quoteId)`. It is computed in the contract, so nobody can squat
  another buyer's callId.
- **Quote:** EIP-712, signed by the seller's quote key. The escrow only accepts deposits with a valid quote, so
  deposits can only start from the geo-gated server.
- **Replay:** the EIP-3009 nonce equals the callId, and a callId can be used once. The receipt is bound to callId
  and buyer, and the server checks it on-chain, not from headers.
- **What the buyer gets:** following the literal brief, the sealed call (commitment) after payment and the
  plaintext only at reveal. Open question 8.
- Standard x402 clients only know the `exact` scheme, so the buyer UI and CLI include a small helper for
  `escrow-3009`.

## 8. Geo rule (required MVP item, with tests)

Per Patrick (22 Nov 2026): a geo-block **and** the notice.

- **IP-based country check in server middleware**, used on every route of the single origin (UI and API).
  The host states one country source in `GEO_SOURCE` (decided on 6 Dec 2026); nothing is inferred:
  - `edge-header`: a trusted edge header, only if the host really sits behind that edge (`CF-IPCountry`,
    `x-vercel-ip-country`);
  - `ip-database`: a local DB-IP Lite country database (CC BY 4.0, no key, downloaded by a human).

  An **unresolved country is blocked**, and there is no bypass.
- US → `451 Unavailable For Legal Reasons`, with a page that shows the notice.
- **Attestation:** "I am not a US person" must be confirmed before any paid call. Without it the server returns
  403 and issues no quote.
- **Notice:** "Not available to US persons" on every page, plus the verbatim disclaimer. Since R1 a check keeps
  both on the page and on every API answer: a page without them is not served, and an answer without them is
  not sent (`apps/x402-server/src/noticeCheck.ts`).
- **Privacy:** IP addresses are not stored or logged.
- **Tests:** US → 451, unknown → 451, non-US without attestation → 403, non-US with attestation → 402 quote.
  The same checks run again on the paid retry.
- **Disclosed limit:** a VPN can get around an IP check. The contract is permissionless, which the quote
  signature mitigates. Open question 4.

## 9. ChainAdapter interface

```ts
type ChainRef = `${string}:${string}`; // CAIP-2, e.g. "eip155:84532"

interface ChainAdapter {
  readonly chainId: ChainRef;
  deposit(callId: CallId, amount: bigint, auth?: DepositAuth): Promise<TxRef>;
  seal(callId: CallId, commit: Bytes32): Promise<TxRef>;
  reveal(callId: CallId, call: CallPlaintext, salt: Bytes32): Promise<TxRef>;
  settle(callId: CallId, oracleRef: OracleRef): Promise<TxRef>; // tagged union, e.g. { kind: "aggregatorV3-rounds", entryRound, exitRound }
  refund(callId: CallId): Promise<TxRef>;
  getEscrow(callId: CallId): Promise<EscrowView>;
  withdraw(account: Account): Promise<TxRef>; // addition to the brief: needed by the pull-payment pattern
}
```

- The method list follows brief section 5.
- `withdraw` is the one addition: the brief requires pull payments, and those need a withdraw step.
- `DepositAuth` carries the signed quote and the EIP-3009 authorization on EVM chains.
- `OracleRef` lets each chain bring its own price proof without the core knowing chain details.

## 10. Escrow contract

`contracts/src/RefundIfWrongEscrow.sol`, solc 0.8.28.

- **EVM version:** `cancun`, changed from `paris` in M2b.
  - OpenZeppelin 5.6's EIP712 (used for quote signatures) needs `MCOPY`, which is Cancun-only.
  - Base Sepolia, the MVP chain, supports Cancun.
  - Proof of Call found QIE at Shanghai level, so the later QIE/HSK adapters will need their own build profile, or a verified Shanghai-compatible EIP-712 implementation.
- **Immutables:** `usdc`, `seller`, `quoteSigner`. Not upgradeable: no proxy, no `delegatecall`, no
  `selfdestruct`.
- **Owner can only:** pause or unpause **new deposits**. No function moves escrowed funds. Refund, settle and
  withdraw keep working while paused.
- **Feeds (M3):** the allowlist and each feed's price bounds are fixed at deployment. There is no `addFeed` or
  `retireFeed`, so the owner cannot change which prices decide a call. A broken feed's calls end VOID or unsettled,
  and both refund.
- **Deposit paths:**
  - `deposit(quote, quoteSig)`, after the buyer approved the escrow;
  - `depositWithAuthorization(quote, quoteSig, auth)` → `USDC.receiveWithAuthorization(buyer, escrow, amount, ..., nonce = callId)`.
- **Terms snapshot per call:** horizon, the windows, `flatBandBps` and `maxGap`. Later owner changes never
  affect an existing call.
- **Security:** `nonReentrant` on every state-changing external function, checks-effects-interactions,
  SafeERC20, a single terminal state per call, and pull payments.
- **Events:** `Deposited`, `Sealed`, `Revealed`, `Settled(outcome)`, `Refunded(reason)`, `Withdrawn`, and the
  pause events.
- **Claw Guard checks** (allowlist and caps on the seller payout, from ARB@`c653141`): optional. Proposal: skip
  in the MVP unless there is time. Open question 7.

## 11. Milestones (each a small draft PR)

This plan was written on Mon 23 Nov 2026. **Deadline: 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec)**, the Quest's
own (the Quest Page, read on 26 Nov and again on 6 Dec 2026). The target was 5 Dec until 6 Dec 2026; since R1 the
plan runs to the Quest's deadline, 12 Dec (open question 16). The targets in the table are the original ones.

| PR | Scope | Target |
|---|---|---|
| **#0 M0 Plan** | this plan, `THREAT_MODEL.md`, `PROVENANCE.md`, `security.yml` (gitleaks + Semgrep from day one), README link | **Mon 23 Nov** |
| M1 Core | pnpm workspace, strict tsconfig, eslint/prettier, vitest; `packages/core`: seal codec v1 with vectors, state machine, rules, ChainAdapter types, DISCLAIMER; full `ci.yml` | Wed 25 Nov |
| M2a Escrow skeleton | Foundry project, pinned OZ; deposit/seal/reveal/refund/withdraw with events; unit tests; solhint | **Thu 26 Nov** (brief: "M1 ready") |
| M2b Escrow complete | quote signature, EIP-3009 deposit, pause; fuzz and invariant tests; JSON vectors shared with the core | Sat 28 Nov |
| M3 Oracle | Solidity round-proof library + bounds; labelled `MockAggregatorV3`; TS price reader with staleness and bounds; fail-closed tests | Sat 28 Nov |
| M4 Base adapter | viem `ChainAdapter`, including the TS price reader (round proofs with the core's staleness and bounds checks); tests against a local anvil chain (no RPC keys); deploy script and runbook **for Patrick to run** | Sun 29 Nov |
| M5 x402 server | geo + attestation middleware with tests; 402 quote; deposit relay; on-chain receipt check; status API | Tue 1 Dec |
| M6 Seller agent | dry-run by default; CSPRNG salt; local gitignored opening store; `--live` testnet only | Tue 1 Dec |
| M7 Web + docs | buy flow, receipt, settlement, notice, verbatim disclaimer, "MOCK FEED" label; README; `DEMO.md` script | **Wed 2 Dec** (MVP feature-complete) |
| Drafts | Loom script, README polish, X post draft, submission-form draft in `docs/submission/`. Nothing is posted or submitted | 3–4 Dec |
| R1 Submission-ready | the x402 server's demo signing key (Base Sepolia only, pause switch, caps); the stated country source; the no-US notice check on the page and the API; the dates moved to the Quest deadline | Sun 6 Dec |
| Submit | only with Patrick's explicit yes | before 23:59 UTC on Sat 12 Dec |

PRs stack, each based on the previous branch, unless Patrick merges earlier ones (open question 15). After the
submission, each new adapter is its own small PR, testnet first, with the identical seal format: Solana devnet, Arbitrum
Sepolia, other EVM L2s, QIE, HSK, NEAR, Concordium, Injective.

## 12. CI (GitHub Actions, every push and PR)

General:
- `permissions: contents: read`, `persist-credentials: false`, a concurrency group and job timeouts.
- **Pinned:** every action by full commit SHA with a version comment. Tool versions pinned: Node, pnpm,
  Foundry, Semgrep, and gitleaks (download checked against its SHA-256).
- No paid services, no live API keys, no `SEMGREP_APP_TOKEN`. Semgrep metrics off.
- `pnpm install --frozen-lockfile` with dependency install scripts disabled.
- pnpm hardening in `pnpm-workspace.yaml`:
  - `minimumReleaseAge` of 7 days;
  - `trustPolicy: no-downgrade`;
  - `blockExoticSubdeps: true`.
  Each trust-policy exception is pinned to one exact version with its reason (currently one: `undici-types@6.21.0`, type declarations used by `@types/node@22`).
- No Dependabot: it opens non-draft PRs, which the hard rules do not allow.

| Workflow | Checks | From |
|---|---|---|
| `security.yml` | gitleaks over the full git history (`--redact --exit-code 1`); `semgrep scan --error` with `p/default`, `p/secrets` and the registry's Solidity rules (`p/smart-contracts`) | PR #0 |
| `ci.yml`: TypeScript | `prettier --check`; eslint (typescript-eslint strict-type-checked); `tsc --noEmit` strict with `noUncheckedIndexedAccess`; vitest + v8 coverage. **Fails below 90% lines in `packages/core`** and 80% in `apps/x402-server` | M1 (live; the x402-server threshold live since M5a) |
| `ci.yml`: contracts | `forge fmt --check`; solhint; `forge build --sizes`; `forge test` (CI profile: fuzz 2000 runs, invariants 256 × 100); `forge coverage --report lcov` plus a check that **fails below 90% lines** on `contracts/src` (mocks excluded) | M2a (live); invariant tests live since M2b |
| `ci.yml`: adapter | `pnpm test:anvil`: the Base adapter's unit and integration tests against a local anvil chain, deployed by `contracts/script/Deploy.s.sol` with anvil's unlocked dev accounts (no stored keys, no RPC endpoints); the generated ABI must match the Foundry build. **Fails below 90% lines in `packages/adapter-base/src`** | M4 |
| `ci.yml`: claims | test that the disclaimer is verbatim in the README and the UI; banned-phrase check over README, UI and `docs/submission`; X post drafts postable as written (`test/submission.test.ts`); since R1 also the deadline stated the same way in every document, the form's Quest Period answers, the no-US notice and the mock feed label | M1 / M7; `docs/submission` since the drafts; R1 |

Invariant tests (M2b): every deposit ends in exactly one of paid or refunded, and the escrow's USDC balance
always covers open deposits plus credited balances.

## 13. Open questions (also in the PR #0 description)

**Decided on 6 Dec 2026 (R1), as defaults that Patrick can change:**

- **The x402 server's demo signing key:** one throwaway key signs quotes and relays deposits.
  - It is loaded from a file outside the repository or from an environment variable, never from the repository.
  - It refuses every chain but Base Sepolia (84532), a local test chain included.
  - It sits behind a pause switch and caps: 1.00 test USDC per quote and 25.00 test USDC per UTC day, which the
    settings can only lower.
  - Without it the server holds no key and answers `503` to quotes, as before.
  - Details and disclosed limits: `apps/x402-server/README.md` and threat model T18.
- **The recording host's country source is stated:** the host sets `GEO_SOURCE` to `ip-database` or
  `edge-header`. Nothing is inferred, there is no bypass, and unknown locations, loopback included, still get `451`.

**Decided on 6 Dec 2026 by Patrick:**

- **The seller agent's live mode,** for the seal, the reveal and the settlement on Base Sepolia (scenes 8 to 10 of
  the video):
  - off by default: without `--live` the agent is a dry run, and it does not read the seller key;
  - Base Sepolia (84532) only: `--live` is blocked on any other chain, a local test chain included, checked on the
    deployment file and on the RPC's own chain id;
  - the seller key is a throwaway key with test ETH for gas only, in a file outside the repository
    (`SELLER_KEY_FILE`); no mainnet funds and no real keys in the repository;
  - the anvil tests still use anvil's dev accounts. Details: `apps/seller-agent/README.md` and threat model T14.

**Decided on 7 Dec 2026 by Patrick:**

- **The seller key is a key file only,** on Base Sepolia testnet only: chmod 600, gitignored, never committed or logged
  (`SELLER_KEY_FILE`; the variable `SELLER_KEY` is refused).
- **The seller agent's data folder is `.seller/`** at the repository root, which is gitignored.
- **The tunnel check:** `cloudflared` adds no `X-Forwarded-For` entry of its own (its source of 4 Dec 2026), and the
  server half was rehearsed locally (`docs/DEMO.md` step 3). The live check before recording stays, on the recording
  machine.
- **The form:** its disclosure wording stays a draft in `docs/submission/form.md`, which Patrick reviews; Chief submits
  the form, and nothing is submitted from this repository. If the form asks about a token, the answer is "No token."

**Still parked (from 25 Nov 2026), with these placeholders in force until Patrick decides:**

- **US territories:** blocked together with the US (AS, GU, MP, PR, UM, VI).
- **The x402 scheme:** the custom `escrow-3009` scheme with its buyer helper stays. Standard `exact` clients cannot pay it.

**Answered on 25 Nov 2026:** a local backup of the seller agent's opening store, kept by Patrick, is enough for the demo (`DEPLOY.md` step 8).

1. **Repo visibility:** `refund-if-wrong` was **private** when checked on 30 Nov 2026, as the brief said then. It was
   public at creation on 22 Nov and had since been made private. Making it public for the submission (the repo
   link in the form and the video) needed Patrick's yes (brief section 10).

   **Update, 28 Dec 2026:** GitHub shows the repo as public (it was still private when checked on 7 Dec 2026).
2. **Oracle:** I found no Base Sepolia stock feed from Chainlink (equity feeds are on Base mainnet), and Pyth's
   Hermes now needs an API key. Which option?
   - (a) A clearly labelled mock stock feed. This is the proposal.
   - (b) A real Chainlink crypto feed on Base Sepolia as a "proxy".
   - (c) A Pyth key, which conflicts with the no-keys and no-paid-services rules.
3. **Mock feed data:** synthetic prices, or values taken from a public source (licensing)? Who runs the feed
   pusher?
4. **Geo-block:**
   - Is a local DB-IP Lite country database (no key) plus fail-closed for unknown countries acceptable?
   - Where does the demo run: locally for the Loom only, or hosted by Patrick (a deploy he runs, on a free tier)?

   **Decided on 6 Dec 2026:** `GEO_SOURCE` is required, with no default (`apps/x402-server/.env.example`), and the
   recording uses the DB-IP Lite database, failing closed. The video is recorded on Patrick's own machine, reached
   through a Cloudflare Quick Tunnel (`docs/DEMO.md` step 3), so nothing is hosted or deployed for it.
5. **Timing:** settlement window and reveal deadline lengths. See the proposed parameters in section 6.
6. **Paywall Kit / Claw Checkout USDC:**
   - Which repo is the "x402 Agent Paywall Kit"?
   - Which commits of it and of `claw-checkout` should be reused?
   - Reading `claw-checkout` and `ARB` needs permission in the next session.
7. **Claw Guard:** include checks adapted from ARB@`c653141` in the MVP, or skip them (proposal)?
8. **Delivery:** does the buyer get the plaintext call only at reveal (literal brief), or privately right after
   the seal, while the public sees only the commitment?
9. **FLAT outcome** (price inside the flat band): refund the buyer (proposal) or pay the seller? Band size?
10. **Buyers per call:** one buyer per call (proposal), or one sealed call sold to several buyers?
11. **Price:** price per call in test USDC, plus minimum and maximum.
12. **Seal compatibility:**
    - Does "compatible with Proof of Call / HashKey Seal" mean byte-identical to the PoC commitment for EVM
      values (proposal)?
    - May MIT code from the private `proof-of-call` repo be copied into this repo with attribution? This repo
      is public now (question 1).
13. **Ticker labels:** real tickers marked as mock (e.g. "AAPL (mock feed)"), or neutral labels ("STOCK-A"),
    so nothing suggests a link to an issuer (rules 6.7)?
14. **Keys and deploys:** who generates and holds the Base Sepolia test keys (seller, quote signer, feed pusher,
    relayer) and runs the deploys? Proposal: Patrick, locally, with separate keys.
    **Answered 25 Nov 2026:** four separate local keystores (deployer/owner, seller, quote signer, price pusher);
    Patrick runs the deploy himself. Sourcify verification runs only together with a deploy Patrick OKs.
15. **Branches:**
    - May later milestones use their own branches (`humanoid-traders/m1-core`, `humanoid-traders/m2-escrow`,
      and so on) as stacked draft PRs?
    - Or should everything stay on `humanoid-traders/dreamy-darwin-7iatnh`?
16. **Quest rules:** the quest pages could not be reached from the build environment. Has anything changed from
    the brief's summary (track, required tags, network, Quest Period dates)?
    **Read on 26 Nov 2026** (the Quest Page and the Official Rules, read only; details in `docs/submission/README.md`):
    - **Deadline:** the Quest Period runs 5 Nov to 12 Dec 2026, and the Quest Page says to submit by 23:59 UTC on
      **12 Dec 2026**. The target stayed 5 Dec until 6 Dec 2026; since R1 it is the Quest's deadline, 12 Dec, and
      the brief says so too.
    - **X post: decided 26 Nov 2026.** Version A, one standard post with the Loom link (`docs/submission/x-post.md`).
    - **Unchanged:** the track (Agentic Stock Finance), the X post with a video demo tagging @buildonbase, the
      Submission Form with the post's link and the track, testnet allowed, and "what was built during the Quest
      Period" on the form.
    - **Not published yet:** the Submission Form's questions (the Quest Page links only the "Apply Now" registration
      form, which is not needed to submit) and the judging criteria.
    - **Rules numbering:** the licence is now section 11, and section 10 is Prizes. The brief's checklist says
      "sections 10 and 15".
    - **Not evaluated:** the Quest Page links a "Tokenized Stocks API" for tokenized-stock reference values. The demo
      keeps the labelled mock feed (question 2).

    **Read again on 6 Dec 2026:** the deadline, the track and what a Submission is are unchanged, and the
    Submission Form is still not linked. Noted for the form: the entry path, "Build Something New" under "Who Can
    Enter", which is not a track. Its wording in `docs/submission/form.md` was approved on 6 Dec 2026.
