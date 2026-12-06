# X post (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Draft only. Nothing has been posted.** Patrick posts it from the team's X account, with his explicit yes, once the video is recorded (`video-script.md`). Nobody else posts, replies or tags anyone.

**Decided on 26 Nov 2026:** one standard post (Version A) that links the video on Loom. The long version was dropped.

**When:** the post has to be live before the form goes in, because the form asks for its link. The form has to be received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec).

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

**The link is a placeholder:** `https://www.loom.com/share/VIDEO-ID` becomes the Loom video's share link. It is the post's only link.

**The checks in `test/submission.test.ts` keep the post postable as written:**
- it carries the disclaimer and @buildonbase;
- it links the Loom video and nothing else;
- it stays within X's 280 characters, where the link counts as 23. Today it is 275.

## The post (Version A)

```text standard
Refund-if-Wrong Signals: sealed stock calls; a miss refunds the buyer. @buildonbase
https://www.loom.com/share/VIDEO-ID
Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.
```

The video itself explains the mechanism, the MOCK FEED and the no-US gate (`video-script.md`).

## Before posting

- [ ] The video is recorded from `video-script.md`, uploaded to Loom and shows the disclaimer.
- [ ] The Loom share link replaces the placeholder, and the Loom page is viewable without signing in.
- [ ] The post still fits 280 characters with the real link (any link counts as 23).
- [ ] Patrick says yes to the exact text.
- [ ] After posting, the post's link goes into `form.md`.
