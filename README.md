# Refund-if-Wrong Signals

A stock agent sells sealed tokenized-stock calls per call in test USDC over x402. Payment sits in escrow; if the sealed call misses, the escrow contract refunds the buyer. MVP: Base Sepolia.

**Status:** the chain-agnostic core (`packages/core`, M1) and the escrow contract with seller-signed quotes, gasless test-USDC deposits and a pause for new deposits (`contracts/`, M2a and M2b) are merged. In review: M3, settlement against a clearly labelled mock price feed with synthetic prices, and M4, the Base Sepolia adapter (`packages/adapter-base`) with a deploy script and runbook for Patrick to run (`docs/DEPLOY.md`). No apps yet. Nothing is deployed.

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
- `packages/adapter-base`: the `ChainAdapter` for Base Sepolia (viem). It refuses every chain except Base Sepolia and a local anvil chain. See its README.
- `contracts/`: the Foundry escrow contract and its deploy script. Needs Foundry v1.9.0 and the `contracts/lib/forge-std` submodule (`git submodule update --init`). See `contracts/README.md` for its commands, and `docs/DEPLOY.md` for the deploy runbook.
- `pnpm test:anvil` runs the adapter against a throwaway local anvil chain, deployed by the same deploy script (needs Foundry and `forge build` in `contracts/`). No keys and no network.

## License

MIT. See `LICENSE`.
