# Threat model (M0 draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a
> recommendation to trade. Not available to US persons. Unaudited.

Scope: the MVP on Base Sepolia with test USDC: escrow contract, oracle module, Base adapter, x402 server, seller
agent and web page. Nothing is built yet. Each row names the control we plan and the test that will show it works.
"Milestone" is the draft PR that delivers the control (see [`PLAN.md`](PLAN.md) section 11).

The system is **unaudited**. These controls lower risk on a testnet demo. They do not make it safe for real
funds.

## Assets and actors

- **Assets:** escrowed test USDC per call; the call opening (asset, direction, salt) before reveal; the
  integrity of the outcome; the seller's quote-signing key and other test keys; buyers' privacy (no IPs stored).
- **Actors:** buyer (agent or person), seller agent, x402 server (relayer), mock-feed pusher, contract owner
  (pause and feed list only), anyone on-chain (can trigger refunds and settlement), outside attackers.

## Threats, controls, tests

| # | Threat | Control | Test | Milestone |
|---|---|---|---|---|
| T1 | Seller sees the price after payment and reveals only winners | A call not revealed by `revealBy` is refunded. Anyone can trigger the refund, and the seller cannot stop it | forge: seal, skip reveal, warp past `revealBy`, refund succeeds and the seller is not paid; invariant: no path pays the seller without a valid reveal and a `HIT` | M2a/M2b |
| T2 | Seller seals after the fact | Seal accepted only within `sealWindow` after payment. `sealedAt` is the block timestamp. The entry price must be the first oracle round with `updatedAt >= sealedAt` (round proof, adapted from Proof of Call), so the reference price is always later than the seal | forge: seal after `sealWindow` reverts; settle with an entry round before `sealedAt` reverts; settle with a later round (not the first) reverts | M2a/M3 |
| T3 | Oracle stale, manipulated or unavailable | Staleness (`maxGap`), bad data (`answer <= 0`, `answeredInRound < roundId`, `updatedAt > now`) and price bounds give `VOID` → refund. No settlement by `settleBy` → refund. Malformed proofs revert, so nobody can force a `VOID`. Feeds must be allowlisted at seal time | forge + vitest from shared vectors: each bad-data case gives `VOID` and a refund; stall proof only accepted after `maxGap`; wrong round id reverts | M3 |
| T3a | **Mock-feed operator decides outcomes** (MVP uses a labelled mock feed, open question 2) | Disclosed demo limitation, shown as "MOCK FEED" in the UI and docs. The pusher key is separate from the seller key. The feed is append-only with monotonic timestamps, and every round is public on-chain | forge: mock rejects non-monotonic timestamps and non-pusher writes; UI test: the "MOCK FEED" label is shown | M3/M7 |
| T4 | Reentrancy, double settle, double refund | Checks-effects-interactions, `ReentrancyGuard` on state-changing functions, one terminal state per call, pull payments (`withdraw`), SafeERC20 | forge: second settle or refund reverts; malicious-token reentrancy test; invariant: every deposit ends in exactly one of paid/refunded, and USDC balance ≥ open deposits + credited balances | M2a/M2b |
| T5 | USDC decimals and rounding | Amounts kept in 6-decimal base units end to end. No fee maths in the MVP. Minimum and maximum amount per call. The whole amount goes to exactly one party | fuzz: random 6-decimal amounts are conserved to the unit; TS: parse and format round-trip tests | M1/M2b |
| T6 | x402 replay, or payment not in escrow | `callId = keccak256(chainid, escrow, buyer, quoteId)` is computed in the contract. EIP-3009 nonce = callId. A callId can be used once. `receiveWithAuthorization` means only the escrow can execute the authorization, in the same transaction that books it. The server issues a receipt only after reading `Deposited(callId, buyer, amount)` on-chain | forge: second deposit with the same callId reverts; an authorization with the wrong nonce reverts; server tests: replayed `X-PAYMENT` rejected; no receipt without an on-chain event | M2b/M5 |
| T7 | Call leaks before payment or before reveal | Only the commitment is public. The 32-byte CSPRNG salt prevents guessing. The opening lives only in the seller's local gitignored store. It is never logged and never returned by the API before reveal | vitest: API responses before reveal contain no feed, direction or salt; log-redaction test; codec test: salt from a CSPRNG and 32 bytes | M1/M5/M6 |
| T8 | Admin abuse | No function moves escrowed funds. Pause blocks new deposits only. Terms are snapshotted per call. Not upgradeable. Feeds and their bounds are fixed at deployment (M3): no admin can add, remove or re-point a feed | forge: refund, settle and withdraw work while paused; owner cannot change a sealed call's terms; no sweep or rescue function exists (ABI check) | M2a/M2b |
| T9 | Regulatory: securities and investment-advice risk | Test funds only. Verbatim disclaimer everywhere. No-US geo-block **and** notice **and** "I am not a US person" attestation. No claim of rights in any underlying company. No implied endorsement by Base, Coinbase, any issuer or public company. Ticker labelling per open question 13. Reused code recorded in `PROVENANCE.md`, so the submission can say what was built during the Quest Period | vitest: disclaimer verbatim in README and UI; banned-phrase check; geo middleware tests (see T11) | M1/M5/M7 |
| T10 | Keys leak | No keys in the repo; only `.env.example`. `.gitignore` covers `.env*`, `keys/`, `*.key`, keypair files. Test keys are generated locally by a human, never printed by scripts, never sent to CI. Separate keys for seller, quote signer, feed pusher and relayer. The deploy script (M4) reads only addresses and signs through Foundry's encrypted keystore (`--account`), never a private key; it refuses a seller, quote signer and pusher that share an address. The anvil tests use anvil's unlocked dev accounts, so no key exists in tests or CI | gitleaks over full history and Semgrep `p/secrets` on every push and PR; forge: the deploy script rejects shared roles; script test: key material is never written to stdout | PR #0 onward (deploy script M4) |
| T11 | Geo-block bypass | IP check in middleware on every route, unknown routes included; the US and US territories (AS, GU, MP, PR, UM, VI) → 451; unknown country → 451 (fail closed); a trusted edge header only when configured, X-Forwarded-For only from configured proxy hops; addresses never stored, logged or echoed; attestation required before any paid call; quote signature means deposits must start from the gated server. **Disclosed limit:** VPNs can get around IP checks, and the contract is permissionless | vitest: US → 451, unknown → 451, non-US without attestation → 403, non-US with attestation → quote; the same checks on the paid retry | M5 (M5a: geo gate, attestation, status API; M5b: quote signature) |
| T12 | USDC blocklist or token pause | Pull payments: a blocked recipient only affects its own withdrawal, not settlement of other calls | forge: a recipient whose transfer fails does not block settlement or other withdrawals (mock token) | M2b |
| T13 | Griefing deposits (calls the seller never offered) | Deposits require an EIP-712 quote signed by the seller's quote key, with an expiry | forge: deposit without a valid or unexpired quote reverts | M2b |
| T14 | Seller key compromised | The seller key can only seal and reveal. It cannot move escrowed funds. Unsealed or unrevealed calls still refund on timeout | forge: seller cannot withdraw a buyer's credit; refunds still work after the seller misbehaves | M2b |
| T15 | L2 timestamp drift or sequencer downtime | Windows measured in minutes or more; generous `settleWindow` (24 h proposed); deadlines checked with `block.timestamp` only | forge: boundary tests at each deadline ±1 s | M2a |
| T16 | Supply chain | Lockfile with `--frozen-lockfile`; dependency install scripts disabled; pnpm `minimumReleaseAge` of 7 days (and npm `min-release-age=7`); `trustPolicy: no-downgrade`, with each reviewed exception pinned to one exact version and its reason written in `pnpm-workspace.yaml`; `blockExoticSubdeps` (registry only); actions pinned by commit SHA; OpenZeppelin pinned to a tagged commit; downloaded tools checked by SHA-256 | CI fails if the lockfile is out of date; Semgrep's supply-chain rules check the package-manager settings; review of pins in each PR | PR #0 onward (pnpm settings from M1) |
| T17 | Mainnet or the wrong chain by mistake (M4) | The adapter only accepts Base Sepolia (84532) or a local anvil chain (31337), and checks the RPC endpoint's `eth_chainId` before its first read or write. The deploy script reverts on any other chain id, and on Base Sepolia only accepts Circle's test USDC. Every adapter write is simulated first, so a rejected call sends no transaction | vitest: Base mainnet (8453) and other chain ids are refused before any request; an endpoint serving another chain is refused; forge: the deploy script reverts on chains 1, 8453, 10, 42161, 11155111 and 84531, and with any other token on Base Sepolia | M4 |

## Accepted limitations (MVP)

- Unaudited code on a testnet. Not for real funds.
- Mock price feed with a trusted operator (T3a), unless open question 2 picks a real feed.
- IP geo-blocking can be bypassed with a VPN (T11).
- With a single seller, the seller decides when to seal within `sealWindow`. That start time is visible
  on-chain.
