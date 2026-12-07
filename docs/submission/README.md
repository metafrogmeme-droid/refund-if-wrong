# Submission drafts

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Drafts only. Nothing here has been recorded, posted, registered or submitted.** Patrick records and posts, each only with his explicit yes. Chief submits the form once Patrick has reviewed its wording and said yes (decided on 7 Dec 2026; `CLAUDE_BRIEF.md` sections 9 and 10). Nobody else registers, posts, submits or contacts anyone.

| File | What it is | Who acts |
|---|---|---|
| [`video-script.md`](video-script.md) | The demo video: scenes, narration and what is on screen | Patrick records |
| [`x-post.md`](x-post.md) | The public X post with the video, tagging @buildonbase | Patrick posts |
| [`form.md`](form.md) | Draft answers for the official Submission Form | Patrick reviews the wording; Chief submits |

`docs/DEMO.md` lists what has to be in place before recording, and the local rehearsal.

## What the Quest asks for (read again on 6 Dec 2026)

Sources: the [Quest Page](https://www.base.org/stocksmaxxing) and the [Official Rules](https://www.base.org/stocksmaxxing/rules), read on 26 Nov 2026 and again on 6 Dec 2026. Both say that dates and criteria may change, so check them once more before submitting.

- **A Submission is two things** (rules section 5):
  1. a public X post that includes a video demo explaining how the project works, and tags @buildonbase;
  2. the official Submission Form linked on the Quest Page, with the X post's link, the track and anything else the form asks.

  A Submission is complete only when the form is received.
- **Deadline:** the form has to be received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec). The Quest Period is 5 Nov to 12 Dec 2026, and the rules count in UTC. The team's own target was 5 Dec until 6 Dec 2026; since R1 the plan runs to the Quest's deadline, 12 Dec, with no slack behind it (open question 16 in `docs/PLAN.md`).
- **Track:** Agentic Stock Finance: "Build agents that research, earn or trade around tokenized stocks in novel ways."
- **Entry path:** "Build Something New", under "Who Can Enter" on the Quest Page. It is an entry path, not a track. `form.md` has the wording, approved on 6 Dec 2026.
- **Testnet:** Base testnet submissions are allowed and "will not be judged less favorably" (rules section 5).
- **Registration** ("Apply Now") is not needed to submit, and nothing has been registered.
- **The Submission Form is not linked yet.** On 6 Dec 2026 the Quest Page still links only "Apply Now", so the form's questions are unknown. `form.md` answers what the rules name; the rest waits for the real form.
- **Judging criteria are not listed yet.** Rules section 7 says the Quest Page will set them.
- **What every Submission must meet** (rules section 6); the drafts follow it:
  - built on, or meaningfully integrating with, Base (here: Base Sepolia);
  - the form says clearly what was built during the Quest Period;
  - no unnecessary personal information;
  - no claimed relationship with, or endorsement by, Base, Coinbase, a Partner, an issuer of a tokenized asset or a public company, and no claimed rights in any company;
  - Base's name used only to say that the project took part (section 11).
- **Eligibility:**
  - entrants must be 18 or older and not in an OFAC-sanctioned country or region;
  - teams have up to five members, with one Team Representative;
  - projects that enable trading for US users are not eligible. This one enables no trading and blocks US persons, and a check keeps the no-US notice on the page and on every API answer (`apps/x402-server/src/noticeCheck.ts`).

## Checklist (each item needs Patrick's yes)

From `CLAUDE_BRIEF.md` section 10, with today's status:

- [ ] **Deploy** on Base Sepolia with `docs/DEPLOY.md`: step 0 (the read-only USDC check), the dry run, then the deploy. Not done: nothing is deployed.
- [ ] **Set up the demo signing key and the country source** as in `docs/DEMO.md` (defaults applied on 6 Dec 2026): a throwaway Base Sepolia key in a file outside the repo, and `GEO_SOURCE` stated on the recording host.
- [ ] **Set up the seller key** for the seller agent's live mode (decided on 6 Dec 2026: Base Sepolia only, off by default; a key file only, decided on 7 Dec 2026), as in `docs/DEPLOY.md` step 1. Scenes 8 to 10 of the video need it; without it, `video-script.md` has a mixed cut.
- [ ] **Record** the video from `video-script.md`.
- [ ] **Post** on X from `x-post.md`: Version A, the standard post with the Loom link, tagging @buildonbase (decided on 26 Nov 2026).
- [ ] **Submit** (Chief, once Patrick has reviewed the wording; decided on 7 Dec 2026) the form from `form.md`, with the X post's link and the track, so that it is received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec).
- [ ] **Repo link:** the repo is private; linking it means making it public, which needs Patrick's yes (brief section 10).
- [ ] **Eligibility:** 18+, not OFAC-sanctioned; Patrick confirms the Team Representative. The entry path is Build Something New, with the wording in `form.md` (approved on 6 Dec 2026).
- [ ] **The disclaimer** is in the post, the video, the repo and the UI. Repo and UI: done, and checked by `test/claims.test.ts`.
- [ ] **Patrick reads the Official Rules,** in particular the licence (section 11) and the arbitration agreement (section 15 and Appendix 1). The brief's "sections 10 and 15" predates the current numbering: section 10 is now Prizes.

## Checks on these drafts

`pnpm test` runs `test/claims.test.ts` and `test/submission.test.ts` over every file here:
- the disclaimer, verbatim;
- no banned claims (the list is in `test/claims.test.ts`), including claimed endorsement;
- no email addresses and no 32-byte hex values (keys or hashes);
- the X post (Version A) carries the disclaimer and @buildonbase, links only the Loom video, and fits X's 280 characters (the link counts as 23);
- the video script shows the disclaimer at the start and the end, and its narration fits in three minutes;
- the form names the track and the entry path, and says what was built during the Quest Period: the repository's start date and every merged pull request;
- the form says testnet only, test funds only and no US users, and keeps the mock feed labelled;
- every document states the deadline, 12 Dec, the same way, and none still presents 5 Dec as the target;
- no draft calls the repo public: it is private, and making it public needs Patrick's yes;
- the form says that Patrick reviews the wording and Chief submits it, and its disclosures are marked as a draft for Patrick's review;
- the token answer, for a form that asks about one, is one row of the form's table, and no other line of the drafts answers it.
