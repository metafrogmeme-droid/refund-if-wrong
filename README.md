# Refund-if-Wrong Signals

A stock agent sells sealed tokenized-stock calls per call in test USDC over x402. Payment sits in escrow; if the sealed call misses, the escrow contract refunds the buyer. MVP: Base Sepolia.

**Status:** planning only. No code yet. Nothing is deployed.

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

## Scope

- Chain-agnostic core with a chain adapter interface; one chain in the MVP, more adapters later (testnet first).
- Devnet/testnet and test tokens only. No mainnet, no real funds.
- No performance claims. Claw Guard, where referenced, is an unaudited prototype that ran in a paused demo on Arbitrum One. It is not a wallet firewall.

See `CLAUDE_BRIEF.md` for the build brief, `docs/PLAN.md` for the plan, `docs/THREAT_MODEL.md` for the threat model and `docs/PROVENANCE.md` for reused code.

## License

MIT. See `LICENSE`.
