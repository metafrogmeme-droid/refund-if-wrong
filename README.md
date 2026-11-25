# Refund-if-Wrong Signals

A stock agent sells sealed tokenized-stock calls per call in test USDC over x402. Payment sits in escrow; if the sealed call misses, the escrow contract refunds the buyer. MVP: Base Sepolia.

**Status:** the chain-agnostic core (`packages/core`, M1), the escrow contract with seller-signed quotes, gasless test-USDC deposits, a deposit pause and settlement against a clearly labelled mock price feed (`contracts/`, M2 and M3), the Base Sepolia adapter with a deploy script and runbook for Patrick to run (`packages/adapter-base`, `docs/DEPLOY.md`, M4), and the x402 server with the geo-block, attestation and the `escrow-3009` paid flow (`apps/x402-server`, M5) are merged. In review: M6, the seller agent stub (`apps/seller-agent`), dry run by default. Nothing is deployed.

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

## Scope

- Chain-agnostic core with a chain adapter interface; one chain in the MVP, more adapters later (testnet first).
- Devnet/testnet and test tokens only. No mainnet, no real funds.
- No performance claims. Claw Guard, where referenced, is an unaudited prototype that ran in a paused demo on Arbitrum One. It is not a wallet firewall.

See `CLAUDE_BRIEF.md` for the build brief, `docs/PLAN.md` for the plan, `docs/THREAT_MODEL.md` for the threat model and `docs/PROVENANCE.md` for reused code.

## Development

Requires Node 22 (≥ 22.12) and pnpm 10.

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:coverage
```

- `packages/core`: seal format v1, call id, terms and deadlines, hit/miss and timeout rules, the escrow state machine and the `ChainAdapter` interface. Pure TypeScript, no I/O; its only runtime dependency is `@noble/hashes`.
- `pnpm vectors` regenerates the known-answer vectors in `packages/core/test/vectors/`. A test fails if the committed files are out of date.
- `apps/x402-server`: the x402 server (Hono): geo-block (US and US territories get 451, unknown locations fail closed), the "I am not a US person" attestation, the read-only call status and the `escrow-3009` paid flow. By default it holds no key, and quotes need an injected quote signer and relayer. See its README.
- `apps/seller-agent`: the seller agent stub. It seals, reveals and settles calls (demo outputs: a coin flip on the first mock feed), keeps openings in a local `0600` store and never prints them before reveal. It runs as a dry run by default, and its live mode is parked. It never trades. See its README.
- `packages/adapter-base`: the `ChainAdapter` for Base Sepolia (viem). It refuses every chain except Base Sepolia and a local anvil chain. See its README.
- `contracts/`: the Foundry escrow contract and its deploy script. Needs Foundry v1.9.0 and the `contracts/lib/forge-std` submodule (`git submodule update --init`). See `contracts/README.md` for its commands, and `docs/DEPLOY.md` for the deploy runbook.
- `pnpm test:anvil` runs the adapter against a throwaway local anvil chain, deployed by the same deploy script (needs Foundry and `forge build` in `contracts/`). No keys and no network.

## License

MIT. See `LICENSE`.
