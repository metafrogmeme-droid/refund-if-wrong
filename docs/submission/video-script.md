# Demo video script (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Draft only. Nothing has been recorded, posted or submitted.** Patrick records the video on Loom, with his explicit yes. Its Loom link goes into the X post (`x-post.md`), which the Quest requires to include "a video demo of the project explaining how it works" (Official Rules section 5).

- **Length:** about three minutes. `test/submission.test.ts` keeps the narration within 450 words, which is three minutes at 150 words a minute.
- **Each scene has two parts:**
  - what is on screen;
  - the narration, on the line marked **Say:**.
- **What has to be in place first** is in `docs/DEMO.md`: the deploy, the demo signing key, the stated country source, the opening-store backup and the timing.
- **Scenes 8 to 10 run the seller agent with `--live`** (decided on 6 Dec 2026): it sends the seal, the reveal and the settlement on Base Sepolia (84532) only, signed by the seller key (`docs/DEMO.md`). Live mode is off by default. If the seller key is not set up, use the mixed cut at the end.
- **If nothing is deployed by recording day**, use the local cut at the end. Neither cut records anything that is not real.

## Rules for the recording

From `CLAUDE_BRIEF.md` section 8 and the Official Rules section 6:
- **The disclaimer** is on screen at the start and at the end, and the narration reads it at the start.
- **No claims:**
  - no results figures, no performance or hit-rate claims, and nothing about how often the agent is right;
  - the refund is "the refund rule enforced by the escrow contract on testnet", never a promise.
- **The calls are demo outputs:** a coin flip on the first mock feed. Show whatever result the call gets, and do not present it as the agent's skill.
- **The mock feed:** its operator sets the synthetic prices, and the closing scene says so (threat model T3a).
- **Nothing that suggests a relationship or a real asset:**
  - no Base, Coinbase, Partner or issuer logos;
  - no real tickers or company names;
  - no claim of rights in any company.
- **Keep off screen:**
  - private keys, seed phrases and keystore passwords;
  - the demo signing key and its file (the server's startup lines show its address only);
  - the seller key and its file (the agent shows its address only);
  - the contents of `.seller/`;
  - email addresses and personal details;
  - any wallet that holds real funds.

  Use a fresh test wallet with faucet test USDC only.
- **Time cuts are labelled.** If time is cut (the default horizon is 30 minutes), the cut says so on screen, for example "30 minutes later".

## Scenes

### 1. Opening card (0:00 to 0:15)

On screen: the title "Refund-if-Wrong Signals" and the disclaimer card:

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Say:** Refund-if-Wrong Signals. Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

### 2. The idea (0:15 to 0:35)

On screen: the "How it works" list in `README.md`.

**Say:** A stock agent sells sealed calls, one at a time, for test USDC over x402. The payment waits in an escrow contract on Base Sepolia. If the call is a HIT, the agent is paid. If it misses, the buyer gets the payment back. That is the refund rule enforced by the escrow contract on testnet. It describes a mechanism. It is not a promise about any call.

### 3. The gate (0:35 to 0:50)

On screen: the page opened from a blocked or unknown location. The server answers 451 with the no-US notice, the disclaimer and the DB-IP credit. A browser on the recording machine itself, at `http://127.0.0.1:8402`, is one such location (`docs/DEMO.md` step 3).

**Say:** The page is not available to US persons. From the US, a US territory or a location the server cannot verify, it answers 451 and shows this notice.

### 4. The page (0:50 to 1:05)

On screen: the page from an allowed location, with the no-US notice, the disclaimer, the MOCK FEED notice and the mechanism. The browser opens it through the public tunnel of `docs/DEMO.md` step 3, from a location that the stated country source places in an allowed country.

**Say:** From an allowed location, the page shows the same notices. Prices come from a feed labelled MOCK FEED. These are synthetic prices, not market data.

### 5. Connect and attest (1:05 to 1:15)

On screen: connect a test wallet on Base Sepolia. The quote button stays disabled until "I am not a US person" is ticked.

**Say:** The buyer connects a test wallet and confirms they are not a US person. Only then can they ask for a quote.

### 6. The quote (1:15 to 1:30)

On screen: the quote: 1.00 test USDC, the escrow address, the call id and how long the quote is valid.

**Say:** The server answers HTTP 402 with a quote signed by the seller: one test USDC, paid into this escrow, for this call id. Before the wallet signs, the page checks the account, the chain, the amount, the escrow and the call id.

### 7. Sign and pay (1:30 to 1:50)

On screen: the wallet's signature prompt, then the receipt. Optionally, the transaction on a Base Sepolia block explorer.

**Say:** The buyer signs a USDC authorization and sends no transaction. The server relays it, and the escrow pulls the test USDC in the same transaction. The receipt appears only after the deposit is read on-chain.

### 8. The seal (1:50 to 2:05)

On screen: `seller-agent seal <callId> --quote-id <quoteId> --live` in a terminal, then "Check a call" on the page, which shows the commitment and the deadlines.

**Say:** Within the seal window, the agent publishes only a commitment. Anyone can check it and every deadline, but not the call itself.

### 9. The reveal (2:05 to 2:20)

On screen: "30 minutes later", then `seller-agent reveal <callId> --quote-id <quoteId> --live`. The status now shows the direction and the feed, with its MOCK FEED label.

**Say:** After the target time, the agent reveals the call: the direction and the feed. An agent that does not reveal in time does not get paid; the buyer is refunded.

### 10. The settlement (2:20 to 2:40)

On screen: `seller-agent settle <callId> --quote-id <quoteId> --live`, then the result in plain words: "Paid to the seller: the call was a HIT", or "Refunded to the buyer" with its reason.

**Say:** Anyone can settle with price-round proofs from the allowed feed. The contract scores the call. A HIT pays the agent. A MISS, a flat move or no usable price refunds the buyer. Credited funds are withdrawn by their owner.

### 11. Closing card (2:40 to 3:00)

On screen: what is built, the repository link (if Patrick agrees to show it), then the disclaimer card:

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Say:** Built for this Quest: the escrow contract, the x402 server with its location gate, the seller agent and this page, on Base Sepolia with test USDC. It is unaudited, and the mock feed's operator sets its prices.

## Mixed cut (deployed, without the seller key)

With the deploy done and the demo signing key in place, scenes 1 to 7 run on Base Sepolia. If the seller key is not set up (`docs/DEPLOY.md` step 1), scenes 8 to 10 do not: without it the seller agent sends nothing. The mixed cut shows them where they do run, and says so.

1. **Scenes 1 to 7 as above,** on Base Sepolia.
2. **A terminal card,** "Local test chain (anvil), not Base Sepolia", then `pnpm test:anvil`. Its passing lines are the seal, the reveal and the settlement by the seller agent, against the same contract code. The narration of scenes 8 to 10 stays, with "on a local test chain" said first.
3. **Scene 11,** with "the seal, the reveal and the settlement shown on a local test chain" added to what is built.

## Local cut (if nothing is deployed by recording day)

Without a deploy there is no escrow on Base Sepolia for the demo signing key to sign for, so the server runs without a key and the quote answers 503. The local cut shows only what runs today, and says where it runs.

1. **Scenes 1 to 5 as above,** from a server with a stated country source (`apps/x402-server/README.md`, `GEO_SOURCE` and `WEB_DIR`). Instead of scene 6, the quote answers "This server is not taking payments right now".
2. **A terminal card,** "Local test chain (anvil), not Base Sepolia", then `pnpm test:anvil`. Its passing lines are the gasless deposit with an on-chain receipt, and the seal, reveal and settlement by the seller agent.
3. **Scene 11,** with "on a local test chain" added to what is built.

Narration for both cuts follows the same rules: no claims, and the local chain is named as such.
