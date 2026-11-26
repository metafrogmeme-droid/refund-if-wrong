# X post (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Draft only. Nothing has been posted.** Patrick posts it from the team's X account, with his explicit yes, once the video is recorded (`video-script.md`). Nobody else posts, replies or tags anyone.

What this draft follows:
- **The Quest:** a public X post that includes the video demo and tags @buildonbase (Official Rules section 5). The post's link then goes into the Submission Form (`form.md`).
- **The brief (section 8):**
  - the disclaimer, verbatim, in the post itself;
  - no performance or hit-rate claims and no results figures;
  - "refund rule enforced by the escrow contract on testnet", never a promised refund.
- **The rules (sections 6 and 11):**
  - no claimed relationship with, or endorsement by, Base, Coinbase, a Partner, an issuer or a public company;
  - no real tickers or company names;
  - Base's name only to say that this is an entry.
- **No other tags or hashtags.** The Quest Page asks only for @buildonbase, and tagging Partners or other accounts could suggest a link that does not exist.

**Links are placeholders:**
- `https://www.loom.com/share/VIDEO-ID` becomes the video's link. If the video is attached to the post instead, delete that line; the attached video does not count against the length.
- The repository link (long version only) stays only if Patrick agrees to link the repo (open question 1).

**Pick one version.** The checks in `test/submission.test.ts` keep both postable as written:
- each carries the disclaimer, @buildonbase and the video link;
- the standard post stays within X's 280 characters, where every link counts as 23.

## Version A: one standard post

Fits any X account.

```text standard
Refund-if-Wrong Signals: sealed stock calls; a miss refunds the buyer. @buildonbase
https://www.loom.com/share/VIDEO-ID
Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.
```

## Version B: one long post

Only for an account that can publish posts longer than 280 characters. Otherwise use Version A.

```text long
Refund-if-Wrong Signals: our entry for the Base Builder Quest, Stocks Maxxing Season, Agentic Stock Finance track. @buildonbase

A stock agent sells sealed calls, one at a time, for test USDC over x402. The payment waits in an escrow contract on Base Sepolia.

1. The buyer gets a quote (HTTP 402) and signs a USDC authorization. The server relays it, so the buyer sends no transaction.
2. The agent publishes only a commitment. The call stays hidden until the reveal.
3. After the target time, the agent reveals the call and anyone can settle it with price-round proofs.
4. A HIT pays the agent. A MISS, a flat move, no usable price or a missed deadline refunds the buyer. Refund rule enforced by the escrow contract on testnet.

Prices come from a clearly labelled mock feed with synthetic prices, not market data. US persons are blocked by a location check and an attestation.

Demo: https://www.loom.com/share/VIDEO-ID
Code: https://github.com/metafrogmeme-droid/refund-if-wrong

Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.
```

## Video description (alt text)

For an attached video:

```text
Screen recording of the Refund-if-Wrong Signals demo on Base Sepolia: the no-US notice and disclaimer, a quote paid in test USDC into an escrow contract, a sealed call, its reveal against a mock price feed, and the settlement.
```

## Before posting

- [ ] The video is recorded from `video-script.md` and shows the disclaimer.
- [ ] The video link replaces the placeholder, or the video is attached and the link line deleted.
- [ ] The repo link is kept or deleted (open question 1).
- [ ] Patrick says yes to the exact text.
- [ ] After posting, the post's link goes into `form.md`.
