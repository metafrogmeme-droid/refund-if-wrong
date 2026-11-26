# Demo script (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The run sheet for the demo video: what has to be in place before recording, and the local rehearsal. **The script itself** (scenes, narration and what is on screen) is [`docs/submission/video-script.md`](submission/video-script.md), next to the X post and form drafts.

**This is a draft:** Patrick records the video, and nothing is recorded, posted or submitted without his explicit yes. Wording follows `CLAUDE_BRIEF.md` section 8:
- no performance or hit-rate claims and no results figures;
- "refund rule enforced by the escrow contract on testnet";
- calls are demo outputs.

## Before recording

Each step needs a decision or an action by Patrick:

1. **Deploy on Base Sepolia** with `docs/DEPLOY.md`: step 0 (the read-only USDC check), the dry run, the deploy (with Sourcify verification), then record `deployments/base-sepolia.json`.
2. **Demo key delivery (parked).** Until it is decided:
   - the x402 server answers `503` to quotes, because it has no quote signer or relayer;
   - the seller agent's `--live` is refused.

   Scenes 6 to 10 of the script (the quote to the settlement) need that decision. Until then, the page can be shown up to "This server is not taking payments right now", and the full flow can be shown from the local rehearsal below; the script's local cut does exactly that.
3. **Geo-block for the recording host (parked).** Unknown locations, loopback included, get `451`. The host serving the page needs a country source: a DB-IP Lite file that contains its address, or a trusted edge header. There is no bypass switch.
4. **The seller's opening store** is backed up as in `docs/DEPLOY.md` step 8.
5. **Timing.** The default horizon is 30 minutes, with reveal and settlement after it. Either record across that wait, or seal a call ahead of the recording and show its later steps.

## Scenes

The scenes are in [`docs/submission/video-script.md`](submission/video-script.md):
- the opening and closing disclaimer cards;
- the gate (`451`) and the page with its notices;
- connect and attest, the quote (`402`), sign and pay, and the on-chain receipt;
- the seal, the reveal and the settlement;
- a local cut for use while nothing is deployed.

## Local rehearsal (no keys, no network)

```bash
pnpm test:anvil
```

This runs the same flow on a throwaway local anvil chain, with anvil's dev accounts signing:
- the deploy script;
- a gasless deposit through the x402 server's paid flow;
- seal, reveal and settle by the seller agent.

The page itself can be opened against a local server (see `apps/x402-server/README.md`, `WEB_DIR`). Until demo key delivery is decided, it shows every screen up to the quote, which answers `503`.
