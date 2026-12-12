# Refund-if-Wrong Signals

A stock agent sells sealed tokenized-stock calls per call in test USDC over x402. Payment sits in escrow; if the sealed call misses, the escrow contract refunds the buyer. MVP: Base Sepolia.

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Status:** M1 to M7 are merged: the core, the escrow contract, price settlement against a clearly labelled mock feed, the Base Sepolia adapter with its deploy script and runbook, the x402 server, the seller agent stub (dry run by default), and the buyer page with its docs. R1 (6 Dec 2026) makes the entry ready to submit: the x402 server's demo signing key, the stated country source and the no-US notice check. R2 (7 Dec 2026) shows reference data from Base mainnet beside each call, read-only. R3 (7 Dec 2026) adds `pnpm demo`, one command for judges (below). The stock picker (12 Dec 2026) tags each call with one of nine tokenized stocks (NVDAc by default, then AAPLc, METAc, GOOGLc, AMZNc, TSLAc, MSFTc, SNDKc and MSTRc) and shows that stock's reference data beside it; every call still settles on the mock feed. **Nothing is deployed.** A deploy is run by Patrick with `docs/DEPLOY.md`, starting with step 0 (a read-only USDC check) and a dry run.

**Deadline:** the Quest's Submission Form has to be received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec). Nothing is posted or submitted without Patrick's yes.

## For judges

**Start with the demo video.** The link is added here once the video is recorded. It shows each step of a call, from the page to its settlement. If you run the demo yourself, a browser on the same machine gets `451`: the country gate cannot tell where a local address is, so it turns it away, and nothing switches that off.

**Or open it through a tunnel.** Start the demo as below with `TRUST_PROXY=1` added, run `cloudflared tunnel --url http://127.0.0.1:8402`, and open the address it prints. The gate then sees your own country (`docs/DEMO.md` step 3). Stop the tunnel with Ctrl+C when you are done.

**What it is.** A demo of paid calls that stay sealed until a set time. A buyer pays with test money on Base Sepolia, a test network, and the payment waits in a contract. If the call turns out wrong, the buyer gets the money back: refund rule enforced by the escrow contract on testnet. Nothing here trades. Not available to US persons.

**How to run it.** You need Node 22.12 or later and pnpm 10. From a fresh clone:

```bash
pnpm install --frozen-lockfile
```

```bash
GEO_SOURCE=ip-database GEO_DB_PATH=/path/to/dbip-country-lite.csv pnpm demo
```

- `pnpm demo` builds the page, checks the settings and starts the server on `http://127.0.0.1:8402`. If a setting is missing, it names each one and starts nothing.
- It runs on Base Sepolia only. It holds no key, so it signs nothing and sends nothing.
- `GEO_DB_PATH` is the free DB-IP country file (<https://db-ip.com/db/download/ip-to-country-lite>), which you download yourself.
- It needs the deployment file, `deployments/base-sepolia.json`, which is added after the deploy. Until it is in the repository, the command says so and starts nothing.
- With no network, it still starts. The parts that need the network say they are unavailable.
- To see the whole flow in tests: `pnpm test` (no network needed), and `pnpm test:anvil` on a local test chain (needs Foundry).

**What is mock and what is real.**

| Part | Mock or real |
|---|---|
| Settlement | Mock: a call settles on a MOCK FEED with synthetic values, on Base Sepolia. |
| Payments | Test money on Base Sepolia only. No real funds, and no mainnet transactions. |
| The calls | Demo outputs from a coin flip. Not advice. |
| Call status | Real, read-only: read from the contract on Base Sepolia. |
| Reference data beside each call | Real, read-only: for the stock picked (one of nine, NVDAc by default), its name and details from Coinbase's public API, and its latest NAV value read on Base mainnet. Calls never settle on it, and nothing is signed or sent. |
| Seller agent | A dry run by default: it shows each step and sends nothing. Its live mode (Base Sepolia only) is off by default. |

Not affiliated with or endorsed by Base or Coinbase.

## How it works

1. **Quote.** A buyer, from an allowed location and after attesting "I am not a US person", asks the x402 server for a call. The server answers HTTP 402 with a quote signed by the seller's quote key.
2. **Pay.** The buyer's wallet signs an EIP-3009 authorization for the quoted test USDC, with the call id as its nonce. The server relays it, and the escrow contract pulls the payment and books it to that call in one transaction. The buyer gets a receipt only after the server reads the `Deposited` event on-chain.
3. **Seal.** Within the seal window, the seller publishes only a commitment to the call. The call itself (which feed and which direction) stays hidden until reveal.
4. **Reveal and settle.** After the target time, the call is revealed and anyone can settle it with price-round proofs from an allowlisted feed (in the MVP, a MOCK FEED with synthetic prices).
5. **Payout.** **Refund rule enforced by the escrow contract on testnet:**
   - a HIT pays the seller;
   - a MISS, a FLAT move or no usable price refunds the buyer;
   - so does a seller who does not seal or reveal in time.
   - Funds are withdrawn by the credited account (pull payment).

## No US users

Not available to US persons. The Quest does not accept projects that enable trading for US users. This project enables no trading for anyone: a call is a demo output, and the seller agent never trades. It also turns US persons away:

- **Location:** the server answers `451` to the US, to US territories and to any location it cannot verify, on every route. The host states its country source in `GEO_SOURCE`, and there is no bypass.
- **Attestation:** a paid call needs the header `x-attestation: I am not a US person`, and the page asks for the same sentence.
- **Notice:** the page and every API answer carry "Not available to US persons." and the disclaimer. A check (`apps/x402-server/src/noticeCheck.ts`) stops the server from serving a page or sending an answer without them.
- **Disclosed limit:** a VPN can get around an IP check, and the escrow contract is permissionless. Every deposit needs the seller's signed quote, which only the gated server issues (threat model T11).

## Scope

- Chain-agnostic core with a chain adapter interface: one chain in the MVP, more adapters later (testnet first).
- Devnet, testnet and test tokens only. No mainnet, no real funds. The one exception, approved on 7 Dec 2026, is read-only: the reference data beside each call is read from Base mainnet, with no wallet, no signing, no transactions and no funds. Calls still settle on the mock feed.
- No performance claims. Claw Guard, where referenced, is an unaudited prototype that ran in a paused demo on Arbitrum One. It is not a wallet firewall.

See:
- `CLAUDE_BRIEF.md`: the build brief;
- `docs/PLAN.md`: the plan, including the parked questions;
- `docs/THREAT_MODEL.md`: the threat model;
- `docs/PROVENANCE.md`: reused code and dependencies;
- `docs/DEPLOY.md`: the deploy runbook;
- `docs/DEMO.md`: what the demo video needs before recording, and the local rehearsal;
- `docs/submission/`: the drafts of the demo video script, the X post and the submission form. Nothing is posted or submitted.

## Repository map

- **`packages/core`:** seal format v1, call id, terms and deadlines, hit/miss and timeout rules, the escrow state machine and the `ChainAdapter` interface. Pure TypeScript with no I/O; its only runtime dependency is `@noble/hashes`.
  - `pnpm vectors` regenerates the known-answer vectors in `packages/core/test/vectors/`. A test fails if the committed files are out of date.
- **`contracts/`:** the Foundry escrow contract, the labelled mock price feed and the deploy script. Needs Foundry v1.9.0 and the `contracts/lib/forge-std` submodule (`git submodule update --init`). See `contracts/README.md`.
- **`packages/adapter-base`:** the `ChainAdapter` for Base Sepolia (viem). It refuses every chain except Base Sepolia and a local anvil chain.
- **`apps/x402-server`:** the x402 server (Hono).
  - Geo-block: the US and US territories get 451, and unknown locations fail closed.
  - The "I am not a US person" attestation.
  - The call status API, the `escrow-3009` paid flow, and the buyer page.
  - The no-US notice check on the page and on every API answer.
  - By default it holds no key. For the demo it can hold one throwaway signing key, loaded from a file or an environment variable: Base Sepolia only, behind a pause switch and caps.
  - Reference data beside each call (R2): a tokenized stock's details from Coinbase's Tokenized Stocks API and its Chainlink NAV value read on Base mainnet, read-only and cached, with no key.
- **`apps/seller-agent`:** the seller agent stub. It seals, reveals and settles calls (demo outputs: a coin flip on the first mock feed) and keeps openings in a local `0600` store. Dry run by default. With `--live` it sends on Base Sepolia (84532) only, signed by a throwaway seller key kept outside the repo; it never trades.
- **`apps/web`:** the buyer page: notices, attestation, quote, wallet signature, receipt and status. Plain TypeScript with no runtime dependencies, served behind the server's geo gate.

Each package has a README.

## Development

Requires Node 22 (≥ 22.12) and pnpm 10.

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:coverage
```

```bash
pnpm build:web
```

`pnpm test:anvil` runs the adapter, the server's paid flow and the seller agent against a throwaway local anvil chain, deployed by the same deploy script. It needs Foundry and `forge build` in `contracts/`. It uses no stored key and no network: anvil's dev accounts sign, and one test generates a throwaway key when it runs.

## Running the x402 server

The server takes its settings from environment variables. `apps/x402-server/.env.example` lists every one, with no values and no key, and `apps/x402-server/README.md` ("Running it") explains each.

- **`GEO_SOURCE` is required, with no default** (decided on 6 Dec 2026): `ip-database` with `GEO_DB_PATH`, or `edge-header` with `GEO_EDGE_HEADER`. Without it the server refuses to start, and no value switches the gate off.
- **`DEPLOYMENT_FILE` is required too.** Nothing is deployed yet.
- **To use the example,** copy it to `apps/x402-server/.env`, which is gitignored, fill it in, and load it from the repository root before starting:

  ```bash
  set -a; . apps/x402-server/.env; set +a
  ```

  ```bash
  pnpm --filter @riw/x402-server start
  ```

- **The demo video** is recorded through a public tunnel to a server on `127.0.0.1` (`docs/DEMO.md` step 3).

## License

MIT. See `LICENSE`.
