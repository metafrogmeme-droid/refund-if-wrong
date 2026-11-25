# Demo script (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

A walkthrough of the mechanism for the Loom video. **This is a draft:** Patrick records it, and nothing is recorded, posted or submitted without his explicit yes. Wording follows `CLAUDE_BRIEF.md` section 8:
- no performance or hit-rate claims and no results figures;
- "refund rule enforced by the escrow contract on testnet";
- calls are demo outputs.

## Before recording

Each step needs a decision or an action by Patrick:

1. **Deploy on Base Sepolia** with `docs/DEPLOY.md`: step 0 (the read-only USDC check), the dry run, the deploy (with Sourcify verification), then record `deployments/base-sepolia.json`.
2. **Demo key delivery (parked).** Until it is decided:
   - the x402 server answers `503` to quotes, because it has no quote signer or relayer;
   - the seller agent's `--live` is refused.

   Scenes 3 to 8 need that decision. Until then, the page can be shown up to "This server is not taking payments right now", and the full flow can be shown from the local rehearsal below.
3. **Geo-block for the recording host (parked).** Unknown locations, loopback included, get `451`. The host serving the page needs a country source: a DB-IP Lite file that contains its address, or a trusted edge header. There is no bypass switch.
4. **The seller's opening store** is backed up as in `docs/DEPLOY.md` step 8.
5. **Timing.** The default horizon is 30 minutes, with reveal and settlement after it. Either record across that wait, or seal a call ahead of the recording and show its later steps.

## Scenes

1. **The notice and the geo-block.** Open the page from a blocked or unknown location: the server answers `451` with the no-US notice, the disclaimer and the DB-IP credit.
2. **The page.** Show:
   - the no-US notice, the disclaimer and the MOCK FEED notice;
   - the mechanism: a HIT pays the seller; a MISS, a FLAT move or no usable price refunds the buyer, and so does a seller who does not seal or reveal in time.
3. **Connect and attest.** The buyer's own test wallet is on Base Sepolia, holding test USDC from Circle's faucet. Tick "I am not a US person"; the quote button stays disabled until then.
4. **The quote (HTTP 402).** It shows:
   - the price, 1.00 test USDC;
   - the escrow it is paid into and the call id;
   - how long the quote is valid.

   The page checks the authorization against the account, the chain, the amount, the escrow and the call id before it lets the wallet sign.
5. **Sign and pay.**
   - The wallet signs an EIP-3009 authorization. The buyer sends no transaction: the server relays it.
   - The receipt appears only after the `Deposited` event is read on-chain.
   - Optional: show the transaction on a Base Sepolia explorer.
6. **The seal.** `seller-agent seal <callId>`. Only the commitment becomes public: "Check a call" shows the commitment and every deadline, and nothing that gives the call away.
7. **The reveal**, after the target time. `seller-agent reveal <callId>`. The status shows the call: the direction, and the feed with its MOCK FEED label.
8. **The settlement.** `seller-agent settle <callId>`. The status shows the result in plain words:
   - "Paid to the seller: the call was a HIT";
   - or "Refunded to the buyer", with the reason (MISS, FLAT, VOID or a missed deadline).

   Credited funds are withdrawn by the credited account (pull payment).
9. **Close.** The rule is enforced by the escrow contract on testnet, with test USDC only. It is unaudited, and the mock feed's operator chooses its synthetic prices (threat model T3a).

## Local rehearsal (no keys, no network)

```bash
pnpm test:anvil
```

This runs the same flow on a throwaway local anvil chain, with anvil's dev accounts signing:
- the deploy script;
- a gasless deposit through the x402 server's paid flow;
- seal, reveal and settle by the seller agent.

The page itself can be opened against a local server (see `apps/x402-server/README.md`, `WEB_DIR`). Until demo key delivery is decided, it shows every screen up to the quote, which answers `503`.
