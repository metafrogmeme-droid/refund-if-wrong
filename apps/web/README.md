# @riw/web

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The buyer page (M7). It lets a buyer:
- see the notices;
- attest "I am not a US person";
- connect a wallet;
- pick the stock the call is tagged with (NVDAc by default; 12 Dec 2026);
- get a quote (HTTP 402);
- let the wallet sign the EIP-3009 authorization and pay through the x402 server;
- follow any call's status up to its settlement;
- see reference data beside each call (R2), labelled "Reference data (Base mainnet, read-only)", when the server has some.

## How it is built

- **Plain TypeScript, no runtime dependencies, no bundler.** `pnpm build:web` compiles `src/` with `tsc` into `dist/`, which is gitignored.
- **Served by the x402 server** (`WEB_DIR`, the path of `apps/web`), so the page, its scripts and the API share one origin behind one geo gate.
  - US and unknown locations get the server's `451` page instead of the app.
- **The page never holds a key.** Only the buyer's own wallet (EIP-1193) signs, and only when the buyer clicks "Sign and pay". The tests use a fake wallet.
- **Before asking the wallet to sign,** the page checks the 402 requirements and refuses to sign if anything differs:
  - the authorization must be for the connected account and chain;
  - it must pay exactly the quoted amount of the quoted token to the escrow;
  - its nonce must be the call id;
  - the quote must be for the stock picked, with that stock in its quote id.
- **The stock picker** lists the nine stocks by symbol only, before a quote is asked for. The stock only picks the reference data shown beside the call: the call is paid in test money and settles on the MOCK FEED. `src/stocks.ts` copies the core's list and its quote id tag, and a test keeps them identical.
- **Recording mode (decided on 28 Dec 2026),** for the public video, which names no real ticker: when the server marks the page (`RECORDING=on`, `data-recording="on"` on `<div id="app">`), no screen shows a stock symbol or a company name. There is no picker, no "Stock" row on the quote, no stock on the receipt and no reference data. The call is tagged with the default stock, and its quote id stays on the receipt for the seller agent.
- **Every screen shows the notices:**
  - the no-US notice;
  - the verbatim disclaimer;
  - the MOCK FEED notice (threat model T3a);
  - the DB-IP credit that the CC BY 4.0 licence requires.

  The static `index.html` shows them too, before any script runs. The server serves it only if it passes the no-US notice check (`apps/x402-server/src/noticeCheck.ts`), and a test runs the same check on every step of the flow.
- **Reference data (R2)** comes from the server's `GET /reference`; the browser calls no other site. Beside a call the page shows the stock it is tagged with (from its receipt), its token, the NAV value and its update time:
  - the call keeps its MOCK FEED label, and the block says that the call settles on its mock feed, not on this value;
  - the block is the same before and after reveal: the stock says nothing about the call's feed or direction (T7);
  - a call shown without its reference data says that reference data is unavailable, and why, never a blank (28 Dec 2026): a call looked up by its id, whatever the server's setting (the stock is in its quote id, on its receipt), a receipt without a stock, a stock without an entry, or data the server could not read. With reference data off (the default), a paid call shows nothing beside it, as in R2;
  - cached data is marked STALE with the time it was read. If the page cannot reach the server, it keeps the last data it had, marked stale too.
- **Hardening:**
  - every value from outside is HTML-escaped before rendering;
  - the server sends a strict Content-Security-Policy: no inline scripts or styles, nothing from other origins, no framing.

## Files

| File | What it does |
|---|---|
| `src/wire.ts` | reads the `escrow-3009` requirements; pre-sign checks; the wallet's EIP-712 payload; the `X-PAYMENT` header |
| `src/api.ts` | the server calls: quote, paid retry, status, and the reference data (with a strict shape check) |
| `src/flow.ts` | the buy flow's state and steps (injected `fetch` and wallet) |
| `src/view.ts` | renders a state to escaped HTML; plain-words settlement results |
| `src/notice.ts` | the notice texts; a test checks them against `packages/core` |
| `src/stocks.ts` | the stock list and the quote id's stock tag; a test checks them against `packages/core` |
| `src/main.ts` | binds the page's events to the flow (the only untested file: wiring only) |

## Tests

`pnpm test` runs these with no browser, no network and no key:
- **the wire helpers,** against requirements built by the server's real paid-flow code. The `X-PAYMENT` header decodes with the server's own decoder, and the wallet's EIP-712 domain hashes the same.
- **every pre-sign check;**
- **the API mapping;**
- **the whole flow with a fake server and wallet,** including refusing to sign mismatched requirements, a rejected signature and the server's `503`, whatever its reason (no key, paused or at a limit);
- **the renderer:** notices on every screen, the server's no-US notice check on every step, escaping, and every settlement text;
- **the stock picker,** one row for each of the ten stocks asked for (SPXCc, which could not be verified, is refused);
- **recording mode,** for each of the nine stocks: no screen names a ticker or a company, and the quote, the quote id and the lookup line are still there;
- **the reference data,** with snapshots the server's own code builds from the recorded answers of its sources: its label, its place beside a call, each stock's own entry, the same block before and after reveal, the stale and unavailable states, and escaping.

The root claims test also scans `src/` and `index.html` for banned claims. CI fails below 80% line coverage in `src/`.
