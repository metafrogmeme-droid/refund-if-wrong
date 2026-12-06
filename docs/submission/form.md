# Submission Form (draft answers)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

**Draft only. Nothing has been submitted, and nothing has been registered.** Patrick submits the official Submission Form himself, with his explicit yes (`CLAUDE_BRIEF.md` section 10).

- **Deadline:** the form has to be received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec). The X post has to be live first, because the form asks for its link.
- **The form's own questions are not known yet.** On 6 Dec 2026 the Quest Page still linked only "Apply Now", the registration form. The Quest Page says registration is not needed to submit.
- **What these answers cover:** what the Official Rules say the form needs (sections 5, 6 and 9). When the real form is linked, map the answers onto its questions, and check the Quest Page and the rules again first.
- **Personal details are not written here:** names, email addresses, wallet addresses and X handles. Patrick enters them in the form directly (rules section 6: no unnecessary personal information).

## Fields

| Field | Draft answer |
|---|---|
| Project name | Refund-if-Wrong Signals |
| Track | Agentic Stock Finance |
| Entry path | Build Something New (see "Entry path" below) |
| X post link | (filled in after Patrick posts from `x-post.md`) |
| Demo video | (the Loom link, the same one as in the X post) |
| Repository | `https://github.com/metafrogmeme-droid/refund-if-wrong`, if Patrick agrees to link it (the repo is private; linking it means making it public, which needs Patrick's yes; brief section 10) |
| Network | Base Sepolia (chain id 84532), the Base testnet. Testnet only, with test funds only (rules section 5: testnet submissions are not judged less favourably) |
| Contract addresses | (from `deployments/base-sepolia.json` after Patrick's deploy; nothing is deployed yet) |
| Team and Team Representative | (Patrick enters them; rules section 4) |
| Contact for winner notification | (Patrick enters it; rules section 9) |

## One-line description

A stock agent sells sealed calls for test USDC over x402. The payment waits in an escrow contract on Base Sepolia, which pays the agent on a HIT and refunds the buyer otherwise.

## Description (how it works)

Refund-if-Wrong Signals lets a buyer, a person or an agent, pay for one sealed call on a stock price with the payment held in escrow. The rule that decides who gets the payment is enforced by the escrow contract on testnet:

1. **Quote.** The buyer asks the x402 server for a call. The server answers HTTP 402 with a quote signed by the seller's quote key.
   - It first checks the buyer's location: the US, US territories and unverifiable locations get HTTP 451.
   - It also requires the attestation "I am not a US person".
2. **Pay.** The buyer signs an EIP-3009 authorization for 1.00 test USDC, with the call id as its nonce.
   - The server relays it, and the escrow pulls the payment and books it to the call in one transaction, so the buyer sends no transaction.
   - The receipt is issued only after the server reads the `Deposited` event on-chain.
3. **Seal.** Within the seal window, the seller agent publishes only a commitment to the call. It is a hash of the feed, the direction and a secret salt, bound to the chain, the escrow and the call id. Nobody can read the call from it.
4. **Reveal.** After the target time, the agent reveals the call, and the contract checks it against the commitment.
5. **Settle.** Anyone can settle with price-round proofs from an allowlisted price feed. The contract scores the call itself:
   - a HIT pays the seller;
   - a MISS, a move inside the flat band, or no usable price refunds the buyer;
   - so does a seller who does not seal or reveal in time.
   - Credited funds are withdrawn by the credited account (pull payment).

**Why it is agentic:**
- **The seller is an agent:** it seals, reveals and settles calls with no person in the loop. In this demo, its calls are a coin flip on the first mock feed.
- **Buyers can be agents too.** The paid flow is plain HTTP: any client that can sign EIP-712 typed data can buy a call without a browser. The project's integration tests do exactly that on a local test chain.

## Entry path: Build Something New

The Quest Page gives two ways in under "Who Can Enter" (read again on 6 Dec 2026). They are entry paths, not tracks: the track is Agentic Stock Finance.

- **This entry takes "Build Something New":** "Ship a new tokenized-stock product on Base: an app, agent, community, or financial tool. Launching a token is optional."
  - Refund-if-Wrong Signals is a new product, written during the Quest Period (next section).
  - The project has no token: it launches none, sells none and promotes none. The only token in it is the test USDC a buyer pays with.
- **Not "Grow What You've Launched":** that path asks "Launched a token between August 5 and November 4?".
- **$RCLAW (disclosure):** the team's token $RCLAW has been minted but not launched, and this project does not use it.
- **Our reading, for Patrick to confirm before he submits:**
  - The Quest's FAQ says: "Any teams that have previously launched tokens are not eligible by default. Teams must ship a demonstrable stock-linked product or feature during the campaign."
  - A token that is minted but not launched is not a launched token, so the team enters under Build Something New.
  - Whether the Quest team reads "launched" the same way is theirs to say. Patrick decides whether to ask them first.

## What was built during the Quest Period

The Quest Period is 5 Nov to 12 Dec 2026 (Official Rules section 2). This repository was created on 22 Nov 2026 with its first commit, and **everything in it was written during the Quest Period**, in this repository. It was built milestone by milestone, each one a reviewed pull request:

| Milestone | What | Merged |
|---|---|---|
| M0, PR #1 | plan, threat model, provenance register, security scans | 23 Nov 2026 |
| M1, PR #2 | chain-agnostic TypeScript core: seal format v1, escrow state machine, hit/miss and timeout rules, chain adapter interface | 23 Nov 2026 |
| M2a and M2b, PRs #3 and #4 | the escrow contract (Solidity, Foundry): deposit, seal, reveal, refunds, withdrawals, signed quotes, EIP-3009 deposits, pause; fuzz and invariant tests | 24 and 25 Nov 2026 |
| M3, PR #5 | price settlement with round proofs against a clearly labelled mock feed | 25 Nov 2026 |
| M4, PRs #6 and #7 | the Base Sepolia adapter (viem), the deploy script and the deploy runbook | 25 Nov 2026 |
| M5a and M5b, PRs #8 and #9 | the x402 server: the geo-block, the attestation, the status API and the paid flow with on-chain receipts | 25 Nov 2026 |
| M6, PR #10 | the seller agent (dry run by default) | 26 Nov 2026 |
| M7, PR #11 | the buyer web page and the docs | 26 Nov 2026 |
| Drafts, PRs #12 and #13 | the status lines; the drafts of the video script, the X post and this form, with their checks | 30 Nov 2026 |
| CI, PR #14 | a manual trigger for the CI and security workflows | 4 Dec 2026 |
| R1, PR #15 | submission readiness: the x402 server's demo signing key (Base Sepolia only, behind a pause switch and caps), the stated country source, the no-US notice check on the page and the API, and the dates moved to the Quest deadline | in review since 6 Dec 2026 (add the merge date) |

Nothing is deployed yet. Add the deploy date here once Patrick has deployed.

**Pre-existing work and third-party code** (`docs/PROVENANCE.md` has the full register):
- **The seal commitment layout** matches the public format of our earlier Proof of Call project, so a seal from one can be checked by the other. It was re-implemented here from scratch; no code was copied.
- **No code was copied from any other repository.** That includes the x402 Paywall Kit, Claw Checkout and Claw Guard.
- **Open-source dependencies** are used under their licences and are not copied: OpenZeppelin Contracts, viem, Hono, `@noble/hashes` and forge-std.
- **Third-party data:** the geo-block uses DB-IP's "IP to Country Lite" database (CC BY 4.0). The operator downloads it; it is not in the repository, and the page credits DB-IP.

## How it uses Base

- **The escrow contract** is written for Base Sepolia (chain id 84532): Solidity 0.8.28 and OpenZeppelin Contracts 5.6.1.
- **Payments use Circle's test USDC on Base Sepolia** through EIP-3009 `receiveWithAuthorization`, so a buyer needs no ETH for gas.
- **The deploy script refuses** any other chain (except a local test chain) and any token other than Circle's test USDC on Base Sepolia.
- **The chain adapter** reads Base Sepolia through the public RPC endpoint by default, with no API key.
- **The contract source is to be verified on Sourcify** with the deploy (Patrick runs both).

## Limits and disclosures

- **Testnet only.** Everything runs on Base Sepolia (chain id 84532) or on a local test chain. No mainnet: the deploy script, the chain adapter and the server refuse every other chain.
- **Test funds only.** Payments are in Circle's test USDC, and gas is paid in test ETH. No real funds, no real stocks, and nothing here trades.
- **No US users.** The project enables no trading for anyone, and it is not available to US persons:
  - the server answers 451 to the US, to US territories and to any location it cannot verify, on every route;
  - a paid call also needs the attestation "I am not a US person";
  - the page and every API answer carry the notice "Not available to US persons.", and a check stops the server from serving a page or sending an answer without it;
  - the escrow contract itself is permissionless, and a VPN can get around an IP check. Every deposit needs the seller's signed quote, which only the gated server issues (threat model T11).
- **Prices come from a clearly labelled mock feed** with synthetic prices set by its operator, not market data. Every screen of the page says MOCK FEED, and each feed's on-chain description starts with "MOCK FEED (synthetic, not market data)". No tokenized-stock price feed that could be read on Base Sepolia without an API key was found.
- **The calls are demo outputs:** a coin flip on the first mock feed. They are not investment advice or a recommendation to trade, and the agent never trades.
- **The demo's signing key:** for the demo, the server holds one throwaway Base Sepolia key that signs quotes and relays the buyers' deposits. It is never in the repository, it refuses every chain but 84532, and it sits behind a pause switch and caps of 1.00 test USDC per quote and 25.00 test USDC per UTC day.
- **The seller agent's key:** in live mode, which is off by default, the agent seals, reveals and settles with one throwaway Base Sepolia key, the escrow's seller. It is never in the repository, it holds test ETH for gas only, and live mode is blocked on every chain but 84532. The key cannot move escrowed funds.
- **Unaudited.**
- **No affiliation:** the project is not affiliated with or endorsed by Base, Coinbase, any Quest Partner, any tokenized-stock issuer or any public company. It gives no rights in any company.
- **If nothing is deployed by submission day,** say so here, and say that the video shows the local test chain.

## Before submitting

- [ ] The X post is live (`x-post.md`), and its link is in the table above.
- [ ] The form's real questions are mapped from these answers, and the Quest Page and the rules have been checked again.
- [ ] The milestone table and the deploy status are up to date.
- [ ] Patrick confirms eligibility (18+, not OFAC-sanctioned) and the Team Representative.
- [ ] Patrick confirms the entry path (Build Something New) and the $RCLAW statement.
- [ ] Patrick has read the Official Rules, in particular the licence (section 11) and the arbitration agreement (section 15 and Appendix 1).
- [ ] Patrick says yes to submitting, in time for the form to be received by 23:59 UTC on 12 Dec 2026.
