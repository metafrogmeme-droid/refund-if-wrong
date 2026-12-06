# @riw/web

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The buyer page (M7). It lets a buyer:
- see the notices;
- attest "I am not a US person";
- connect a wallet;
- get a quote (HTTP 402);
- let the wallet sign the EIP-3009 authorization and pay through the x402 server;
- follow any call's status up to its settlement.

## How it is built

- **Plain TypeScript, no runtime dependencies, no bundler.** `pnpm build:web` compiles `src/` with `tsc` into `dist/`, which is gitignored.
- **Served by the x402 server** (`WEB_DIR`, the path of `apps/web`), so the page, its scripts and the API share one origin behind one geo gate.
  - US and unknown locations get the server's `451` page instead of the app.
- **The page never holds a key.** Only the buyer's own wallet (EIP-1193) signs, and only when the buyer clicks "Sign and pay". The tests use a fake wallet.
- **Before asking the wallet to sign,** the page checks the 402 requirements and refuses to sign if anything differs:
  - the authorization must be for the connected account and chain;
  - it must pay exactly the quoted amount of the quoted token to the escrow;
  - its nonce must be the call id.
- **Every screen shows the notices:**
  - the no-US notice;
  - the verbatim disclaimer;
  - the MOCK FEED notice (threat model T3a);
  - the DB-IP credit that the CC BY 4.0 licence requires.

  The static `index.html` shows them too, before any script runs. The server serves it only if it passes the no-US notice check (`apps/x402-server/src/noticeCheck.ts`), and a test runs the same check on every step of the flow.
- **Hardening:**
  - every value from outside is HTML-escaped before rendering;
  - the server sends a strict Content-Security-Policy: no inline scripts or styles, nothing from other origins, no framing.

## Files

| File | What it does |
|---|---|
| `src/wire.ts` | reads the `escrow-3009` requirements; pre-sign checks; the wallet's EIP-712 payload; the `X-PAYMENT` header |
| `src/api.ts` | the three server calls: quote, paid retry, status |
| `src/flow.ts` | the buy flow's state and steps (injected `fetch` and wallet) |
| `src/view.ts` | renders a state to escaped HTML; plain-words settlement results |
| `src/notice.ts` | the notice texts; a test checks them against `packages/core` |
| `src/main.ts` | binds the page's events to the flow (the only untested file: wiring only) |

## Tests

`pnpm test` runs these with no browser, no network and no key:
- **the wire helpers,** against requirements built by the server's real paid-flow code. The `X-PAYMENT` header decodes with the server's own decoder, and the wallet's EIP-712 domain hashes the same.
- **every pre-sign check;**
- **the API mapping;**
- **the whole flow with a fake server and wallet,** including refusing to sign mismatched requirements, a rejected signature and the server's `503`, whatever its reason (no key, paused or at a limit);
- **the renderer:** notices on every screen, the server's no-US notice check on every step, escaping, and every settlement text.

The root claims test also scans `src/` and `index.html` for banned claims. CI fails below 80% line coverage in `src/`.
