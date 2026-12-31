# @riw/x402-server

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The single origin in front of the escrow (docs/PLAN.md sections 7 and 8).
- **M5a:** the geo-block, the attestation gate and the read-only status API.
- **M5b:** the 402 quote, the relayed deposit and the on-chain receipt check (the `escrow-3009` x402 flow).
- **R1:** the demo signing key with its pause switch and caps, the stated country source and the no-US notice check.
- **R2:** reference data beside each call, read from Base mainnet: read-only, no key (`GET /reference`, below).
- **R3:** `pnpm demo`, the judges' one command (below), and a timeout on every source, so a source that is down never hangs or stops the server.

**By default this server holds no key and no wallet.** `pnpm start` only reads the chain, and quotes answer `503`. The paid flow runs when a quote signer and a relayer wallet are passed to `startServer`. The entry point does that for one thing only: the demo signing key (below), which works on Base Sepolia alone.

## Gates, in order, on every route

1. **The notice goes on every response**, blocked or not: `X-Notice: Not available to US persons.` and `X-Disclaimer` with the verbatim disclaimer.
2. **Geo-block** (unknown routes included):
   - **US or a US territory** (AS, GU, MP, PR, UM, VI) → `451 Unavailable For Legal Reasons`. Including the territories is a conservative default.
   - **An unknown location** also gets `451` (fail closed). That covers: no address, a malformed address, an address the database doesn't know (loopback included), or a configured edge header that is missing or holds `XX`, `ZZ` or `T1`.
   - The 451 body carries the notice and the disclaimer. It never echoes the address or the country.
3. **Attestation**, on paid routes (`POST /calls/quote`): the header `x-attestation: I am not a US person` (case and surrounding spaces ignored).
   - Without it: `403`, and no quote is issued.
   - The paid retry runs both gates again.

## Where the country comes from: stated in `GEO_SOURCE`

The host states exactly one country source (decided on 6 Dec 2026). Nothing is inferred from the other settings, nothing is the default, and the other source's setting is refused, not ignored.

| `GEO_SOURCE` | Needs | The country is |
|---|---|---|
| `ip-database` | `GEO_DB_PATH` | looked up by client address in the DB-IP "IP to Country Lite" database |
| `edge-header` | `GEO_EDGE_HEADER`: `cf-ipcountry` or `x-vercel-ip-country` | read from that one header |

- **`ip-database`:** the client address is the socket's peer. With `TRUST_PROXY=N`, it is the address the N-th trusted proxy saw; entries the client wrote further left in `X-Forwarded-For` are ignored.
- **`edge-header`:** state it only when the host really sits behind that edge. Otherwise a client could write the header itself.
- **There is no bypass:** no value such as `none`, `off` or `loopback`, and no setting that names a country. Unknown locations get `451` whatever the source.
- **At startup** the server prints the stated source (never a path), so a recording shows which one was in force.

**Privacy:** addresses are used for the lookup only. They are never stored, logged or returned. The app writes no request logs; a test checks that nothing is logged.

**Disclosed limit (threat model T11):** a VPN can get around an IP check, and the escrow contract is permissionless. The seller's quote signature means deposits can only start from this gated server.

## The country database (a human downloads it)

The database is not in the repo.

1. Download the **IP to Country Lite** CSV from DB-IP (free, no key; licensed CC BY 4.0).
2. Unzip it.
3. Point `GEO_DB_PATH` at the `.csv` file. Its format is `ip_start,ip_end,country` per line.
4. Any page that uses it must credit DB-IP, as CC BY 4.0 requires ("IP Geolocation by DB-IP"). The web page (M7) will show this.

The parser is strict. Any malformed, unsorted or overlapping line stops the server from starting, with its line number. `.gitignore` keeps `dbip-*.csv` files out of git.

**Local use:** loopback and private addresses are not in the database, so a browser on the same machine or the same local network gets `451`. That is deliberate, and there is no bypass switch. To get past the gate, a browser has to reach the server over a public address (`ip-database`) or through the edge (`edge-header`). For the demo recording, `docs/DEMO.md` step 3 puts a public tunnel in front of a server on `127.0.0.1`, with `TRUST_PROXY=1`, so the gate still decides on the visitor's own address.

## The no-US notice check (page and API)

The Quest does not accept projects that enable trading for US users. This server enables no trading, turns US persons away, and never answers without the notice:

- **API:** every answer carries `X-Notice: Not available to US persons.` and `X-Disclaimer`.
  - `checkApiNotice` is the check.
  - `noticeGuard` runs it as the last step before an answer leaves the server. Anything without the notice (a failure the app did not handle, for one) is replaced by a plain `500` that carries it.
- **Page:** `checkPageNotice` wants the notice on its own and the disclaimer verbatim, in text a browser shows. A comment, a script or a style block does not count.
  - A page shell that fails it is not served: `GET /` answers `503` with `page_without_notice`.
  - The server does not start with such a shell in `WEB_DIR`.
  - The page's own tests run the same check on every step of the buy flow.
- **Wording:** these checks answer like every check here: "Allowed: within your limits" or "Blocked by your rule: ...".
- **Below the app:** a request that is not valid HTTP, or that has an invalid `Host`, never reaches the app or its gates. The HTTP layer answers it with a bare `400` and no content, so nothing is served, and there is no notice on it.

## The demo signing key (Base Sepolia only)

Decided on 6 Dec 2026, for the demo. One throwaway key signs quotes as the escrow's `QUOTE_SIGNER` and relays the buyers' deposits, paying their gas in test ETH.

- **Loaded from a file or an environment variable, and from nowhere else:**
  - `DEMO_SIGNING_KEY_FILE` names a file that holds the key as 64 hex digits. It must be outside the repository and readable by its owner only (`chmod 600`), or the server refuses to start.
  - `DEMO_SIGNING_KEY` holds the key itself. Prefer the file: a variable stays readable in the process's starting environment.
  - Setting both is refused.
  - The key is never written to the repository, printed or logged, and no error repeats it. `.gitignore` also covers `*.key`, `keys/` and `.env*`.
- **Its address:** `pnpm --filter @riw/x402-server demo-address` prints it and starts nothing. That address is the deploy's `QUOTE_SIGNER`, and it needs test ETH for gas.
- **Base Sepolia (84532) only:** with the key configured, the server refuses to start when the deployment file names another chain, or when the RPC answers `eth_chainId` with another one. A local anvil chain is refused too.
- **Pause switch:** while the file named by `DEMO_PAUSE_FILE` exists, nothing is signed and nothing is relayed.
  - It is looked at before every signature and every relay, so it works while the server runs.
  - A pause file that cannot be looked at counts as paused.
  - `DEMO_PAUSED=1` starts paused, until a restart without it.
- **Caps:** at most 1.00 test USDC per quote, and at most 25.00 test USDC of signed quotes per UTC day.
  - `DEMO_PER_QUOTE_CAP` and `DEMO_DAILY_CAP` can lower them. Raising them or switching them off is refused.
  - A relay is held to the pause switch and the per-quote cap. It is not counted again: its quote was counted when it was signed.
- **What the operator sees:** the three check wordings and no others, at startup and each time the answer changes. Nothing about a request or a buyer is printed.
  - "Allowed: within your limits";
  - "Needs your OK: ..." (the pause switch);
  - "Blocked by your rule: ..." (a cap, or the chain).
- **What a buyer sees:** `503` with a plain code, `quotes_paused` or `quote_limit_reached`. On a payment, the answer adds that nothing was relayed.
- **Disclosed limits:**
  - one key holds both roles, the quote signer and the relayer;
  - the day's total is counted in memory, so a restart starts it again: the caps bound what one run signs, they are not a ledger;
  - the day's total counts every signed quote, paid or not: 25 quotes of 1.00 use up the day, and after that quotes answer `quote_limit_reached` until 00:00 UTC or a restart;
  - whoever can read the key file can sign quotes for this escrow, until the owner pauses new deposits on-chain;
  - this is an arrangement for a demo with test funds, not a way to hold a key that matters.

## Routes

| Route | Gates | Result |
|---|---|---|
| `GET /notice` | geo | the notice, the disclaimer and how to attest |
| `GET /calls/:callId` | geo | the call's on-chain status (see below); `404` unknown, `400` malformed id, `502` if the chain read fails (no details) |
| `GET /reference` (with `REFERENCE_DATA=on`) | geo | the reference data snapshot (Base mainnet, read-only, see below); `502` `reference_unavailable` (no details); `404` while it is off |
| `GET /` and `/app/*` (with `WEB_DIR`) | geo | the buyer page and its files; `503` `page_without_notice` if the page shell fails the notice check; with `RECORDING=on`, the page marked for recording mode, or `503` `page_without_recording_mark`; `404` if it is not built |
| `POST /calls/quote` `{ "buyer": "0x...", "stock": "NVDAc" }` | geo, attestation | `402` with the `escrow-3009` payment requirements for a call tagged with the stock (`NVDAc` if none is given); `400` `unknown_stock` with the list of stocks; `503` without a key (`quotes_disabled`), while paused (`quotes_paused`) or at a cap (`quote_limit_reached`); `400` bad body; `413` over 4 KB |
| `POST /calls/quote` with `X-PAYMENT` | geo, attestation (again) | `200` with the receipt and `X-PAYMENT-RESPONSE`; `402` invalid payment (with a reason); `409` already paid; `400` malformed header; `502` chain unavailable or the deposit not confirmed; `503` while paused or above the per-quote cap (nothing was relayed) |

## The paid flow (`escrow-3009`)

1. **Quote.** The server makes a fresh quote id tagged with the stock (see "The stock tag" below) and signs the quote: buyer, terms (`DEFAULT_TERMS`, 1.00 test USDC) and an expiry 5 minutes ahead on the chain's clock. The demo signing key's limits are asked right before it signs. The `402` response's `extra` carries:
   - the call id;
   - the stock;
   - the signed quote;
   - the EIP-3009 `ReceiveWithAuthorization` the buyer signs: test USDC, to the escrow, nonce = call id, valid until the quote's last second.
2. **Pay.** The buyer signs that typed data (`authorizationTypedDataFromJson` rebuilds it for any EIP-712 signer) and posts again with `X-PAYMENT`: base64 JSON with the quote, the authorization window, the nonce and the signature.
3. **Checks, all before anything is sent:**
   - the right network;
   - the quote not expired;
   - the quote signed by this server's quote signer (recovered off-chain; the server is stateless and recognises its own quotes this way);
   - the quote id tagged with a stock on the list (`unknown_stock` otherwise);
   - nonce = call id;
   - the authorization window open;
   - the buyer's signature valid for the buyer (EOA, verified off-chain);
   - the call not already paid.
4. **Relay.** The demo signing key's limits are asked once more, as the last check. Then the relayer sends `depositWithAuthorization` through the Base adapter, which simulates it first. If the escrow or the token would reject it, nothing is sent and the reason comes back as `402`.
5. **Receipt.** Issued only after the transaction's `Deposited(callId, buyer, quoteId, amount)` event is read back from its on-chain receipt and matches. It is never issued from headers. It carries the stock and the quote id.
   - **Replay:** a second payment for the same call answers `409`, and the escrow books a call id once.

**The status** is built only from the escrow's on-chain record, through the Base adapter:
- buyer, seller and terms;
- every deadline;
- after the seal: the commitment;
- after the reveal: the feed and direction;
- once settled: the settlement, the reason and the outcome.

Before reveal it carries nothing that could give the call away (threat model T7). The server never holds the opening.

### The stock tag (stock picker, 12 Dec 2026)

Every call is tagged with one of nine tokenized stocks: `NVDAc` (the default), `AAPLc`, `METAc`, `GOOGLc`, `AMZNc`, `TSLAc`, `MSFTc`, `SNDKc`, `MSTRc` (`packages/core/src/stock.ts`). The tag only says which stock's reference data is shown beside the call. Every call still settles on the deployment's MOCK FEED.

- **Where it is.** In the quote id: the symbol in ASCII in its first 8 bytes, zero-padded, then 24 random bytes. The quote signer signs it, and the escrow emits it in `Deposited`, so it is on-chain with the call. The contracts and the seal format do not change.
- **Who checks it.** The server, before it signs a quote and before it relays a payment. The page, before the wallet signs: the quote must be for the stock picked, with that stock in its quote id. The seller agent, given the quote id from the receipt (`--quote-id`): the call id must be made from it and the call's buyer.
- **What it does not say.** The feed and direction of the sealed call (T7).

## Reference data (R2: Base mainnet, read-only)

Approved by Patrick on 7 Dec 2026 at 14:47 CET: read-only Base mainnet data, with no wallet, no signing, no transactions and no funds.

- **What it shows.** Beside each call, the page shows a block labelled "Reference data (Base mainnet, read-only)", for the stock the call is tagged with (see "The stock tag" above). It gives:
  - the stock's token: symbol, name, token address and multiplier, from Coinbase's Tokenized Stocks API;
  - the latest value of the token's Chainlink NAV feed, with its update time, read with `eth_call`.
- **Off unless `REFERENCE_DATA=on`.** The nine stocks and their token addresses are built in (`src/reference/stocks.ts`), checked against the API and on-chain on 12 Dec 2026 (`docs/PROVENANCE.md`). R2's `REFERENCE_TOKENS` is refused with a pointer to `REFERENCE_DATA`.
- **Settlement does not change.** Calls settle on the deployment's MOCK FEED on Base Sepolia (synthetic prices, not market data), and the page keeps that label on the call. The escrow, the seller agent and settlement never read the reference data.
- **The same before and after reveal.** The stock tag says nothing about the sealed call's feed or direction (T7), so the block does not change at reveal.
- **A call looked up by its id** says that reference data is unavailable, with or without `REFERENCE_DATA=on` (28 Dec 2026: never a blank): the lookup has the call id only, and the stock is in the quote id, on the receipt.
- **Read-only.** GET requests to the API, and one JSON-RPC batch of `eth_chainId` and `eth_call` to a Base mainnet endpoint: 19 calls for the nine stocks, under the public endpoint's 25 requests a second. No key, no wallet, no signature, no transaction.
  - The module (`src/reference/`) imports nothing outside its folder: no chain library and no key loader.
  - Its JSON-RPC builder refuses every other method before anything is sent.
  - A test checks that no signing or transaction code path is reachable from it.
- **Cached, with the time it was read.** The sources are asked only when `/reference` is requested, at most once a minute, with a 5-second timeout per request.
  - The API down: the cached data, marked stale, with the time it was read.
  - The RPC down, or answering for a chain other than 8453: the NAV value comes from the API's `nav_price`, which reports the same feeds.
  - Nothing read yet: "unavailable", and nothing else.
- **What the value is.** Base's documentation describes these feeds as total-return values. `nav_price` "is not a live bid/ask or execution price". Off market hours a feed holds its last value, so the update time is always shown.

Sources, checked against Base's documentation on 7 Dec 2026 and again on 12 Dec 2026:

| Source | What it gives | Documentation |
|---|---|---|
| `GET https://api.coinbase.com/v1/tokenized-stocks` (public, no key) | the token list, 100 records per page, at most 5 pages per refresh | <https://docs.base.org/sdks/tokenized-stocks/overview>, <https://docs.base.org/sdks/tokenized-stocks/api-reference/list-tokenized-stocks> |
| `GET https://api.coinbase.com/v1/tokenized-stocks/nav-feeds` | each token's Chainlink NAV feed address | <https://docs.base.org/sdks/tokenized-stocks/api-reference/list-nav-feed-addresses> |
| `REFERENCE_RPC_URL`, by default `https://mainnet.base.org` (Base's public endpoint, chain 8453, rate-limited) | `decimals()` and `latestRoundData()` on each NAV feed (a Chainlink V3 aggregator, 8 decimals) | <https://docs.base.org/build-on-base/integrate-defi/list-tokenized-stocks>, <https://docs.base.org/get-started/connect-to-base> |

The tests use answers of these sources recorded on 7 Dec 2026 and, for the nine stocks, on 12 Dec 2026 (`test/fixtures/reference/`, with its own README), so they never reach the network.

## Recording mode (28 Dec 2026)

Decided on 28 Dec 2026: the public video and the X post name no real ticker. `RECORDING=on` is for the recording (`docs/DEMO.md` step 6):
- **The page is marked.** `GET /` serves the same shell with `data-recording="on"` on its root, `<div id="app">`. The page then shows no stock picker, no "Stock" row on the quote, no stock on the receipt and no reference data. Calls are tagged with the default stock, as always, and settle on the MOCK FEED.
- **Fail closed.** A shell without exactly one `<div id="app">` is not served (`503` `page_without_recording_mark`), and the server does not start with one.
- **Reference data stays off.** `RECORDING=on` together with `REFERENCE_DATA=on` is refused at startup: the reference data names the stock's token.
- **Still on screen:** the quote id, which the seller agent needs. Its first 8 bytes are the stock's tag in hex (see "The stock tag"), not a readable symbol.
- **At startup** the server prints `recording mode: on` or `recording mode: off`. The seller agent has its own `RECORDING=on` (`apps/seller-agent/README.md`).

## The demo (`pnpm demo`, R3)

`pnpm demo`, run at the repository root, builds the buyer page and starts this server for the judges (`README.md`, "For judges"):

- **Base Sepolia (84532) only.** A deployment on any other chain, a local test chain included, is blocked: "Blocked by your rule: the demo runs on Base Sepolia (84532) only".
- **No key.** The demo never reads the demo signing key, and it does not start while `DEMO_SIGNING_KEY_FILE` or `DEMO_SIGNING_KEY` is set. Nothing is signed or sent, and quotes answer `503`. The recording runs `pnpm --filter @riw/x402-server start` with the key (`docs/DEMO.md`).
- **Its settings:** `apps/x402-server/demo.env`, committed, with no key and no country source. It names the deployment file, the page, `127.0.0.1:8402` and `REFERENCE_DATA=on`.
  - A variable set in the shell wins over it.
  - Paths are relative to the repository root.
  - It is read as plain `NAME=value` lines: nothing in it is expanded or run, and a name that holds a key is refused.
- **The R2 reference data is on.** `demo.env` sets `REFERENCE_DATA=on`: each call shows the reference data of the stock it is tagged with (NVDAc unless another is picked on the page).
  - After the deploy, the deployment file is all the demo needs (`docs/DEPLOY.md` step 6).
- **Every missing setting at once.** Before anything starts, it checks:
  - `GEO_SOURCE`, stated, with no default, and its file or header;
  - the deployment file;
  - `REFERENCE_DATA=on`;
  - the built page.

  It names each one that is missing, with where it comes from, and starts nothing until they are all there.
- **A source that does not answer.** Each request to a source gives up after 5 seconds:
  - the Base Sepolia RPC gets one more try, then the call status answers `502 chain_unavailable`, and the next request asks the RPC again;
  - the reference data falls back as above: its cached data, marked stale, or "unavailable".
- **No network:** it starts all the same, because nothing is read at startup without a key. The gate still answers, `/reference` says "unavailable", and a call's status answers `502`.
- **A port in use** stops it with one line: stop the other server, or set `PORT`.
- **The seller agent** is not started. It is a dry run by default, and its live mode is off unless `--live` is given.

## Pages and headers for browsers (M7)

- **HTML instead of JSON for browsers.** A request that accepts `text/html` gets an HTML page for `451` (blocked region, or a location that could not be verified) and for `403` (attestation missing).
  - The page carries the no-US notice, the verbatim disclaimer and the DB-IP credit, and nothing from the request.
  - API clients keep getting JSON.
- **`WEB_DIR` serves the buyer page** behind the same geo gate:
  - `index.html` at `/`;
  - `style.css` and the compiled `dist/*.js` (plain file names only) under `/app/`.
  - Nothing else in that directory is reachable.
- **Headers:**
  - every response: `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`;
  - HTML responses: a strict `Content-Security-Policy` (no inline scripts or styles, nothing from other origins, no framing).

## Running it

Environment variables only. The one that can hold a key is `DEMO_SIGNING_KEY`; prefer `DEMO_SIGNING_KEY_FILE`, which holds a path.

`apps/x402-server/.env.example` lists them all, with no values and no key. Copy it to `apps/x402-server/.env` (gitignored), fill it in, and load it from the repository root with `set -a; . apps/x402-server/.env; set +a`.

| Variable | Default | |
|---|---|---|
| `DEPLOYMENT_FILE` | required | `deployments/<chain>.json` from `docs/DEPLOY.md` (addresses only; chain 84532 or 31337 only) |
| `GEO_SOURCE` | required | the country source, stated: `ip-database` or `edge-header` |
| `GEO_DB_PATH` | with `ip-database` | DB-IP Lite country CSV |
| `GEO_EDGE_HEADER` | with `edge-header` | `cf-ipcountry` or `x-vercel-ip-country`, only behind a host that sets it |
| `TRUST_PROXY` | `0` | trusted reverse proxies in front (0 to 5) |
| `RPC_URL` | Base Sepolia: `https://sepolia.base.org` (public, no key); local: `http://127.0.0.1:8545` | |
| `HOST` / `PORT` | `127.0.0.1` / `8402` | |
| `WEB_DIR` | unset | the buyer page (`apps/web`, after `pnpm build:web`): served at `/` and `/app/*` behind the same gate |
| `DEMO_SIGNING_KEY_FILE` | unset | the demo signing key's file: outside the repo, `chmod 600`. Unset: no key, and quotes answer `503` |
| `DEMO_SIGNING_KEY` | unset | the key itself, instead of the file |
| `DEMO_PAUSE_FILE` | unset | the pause switch: paused while this file exists |
| `DEMO_PAUSED` | unset | `1` or `true`: start paused |
| `DEMO_PER_QUOTE_CAP` | `1` | test USDC per quote; can only be lowered |
| `DEMO_DAILY_CAP` | `25` | test USDC of signed quotes per UTC day; can only be lowered |
| `REFERENCE_DATA` | `off` | R2: `on` shows reference data beside each call, for the stock it is tagged with (the nine stocks are built in). Unset or `off`: no reference data. `REFERENCE_TOKENS` is refused |
| `REFERENCE_RPC_URL` | `https://mainnet.base.org` (public, no key) | R2: a Base mainnet endpoint, `https` only, for `eth_chainId` and `eth_call`. Never printed: a URL can hold a key |
| `RECORDING` | `off` | `on`: recording mode for the public video, the page marked to show no stock symbol (see "Recording mode"). Refused together with `REFERENCE_DATA=on` |

`GEO_SOURCE` is required, or the server refuses to start.

**Paths** are absolute, or relative to `apps/x402-server`, where pnpm runs the script. From the repository root, `"$PWD/..."` gives an absolute one.

Without a key (quotes answer `503`):

```bash
DEPLOYMENT_FILE="$PWD/deployments/base-sepolia.json" GEO_SOURCE=ip-database GEO_DB_PATH=/path/to/dbip-country-lite.csv pnpm --filter @riw/x402-server start
```

With the demo signing key and the buyer page:

```bash
DEPLOYMENT_FILE="$PWD/deployments/base-sepolia.json" GEO_SOURCE=ip-database GEO_DB_PATH=/path/to/dbip-country-lite.csv WEB_DIR="$PWD/apps/web" DEMO_SIGNING_KEY_FILE="$HOME/riw-keys/x402-demo.key" DEMO_PAUSE_FILE="$HOME/riw-keys/PAUSE" pnpm --filter @riw/x402-server start
```

To pause while it runs, create the pause file; to carry on, remove it:

```bash
touch "$HOME/riw-keys/PAUSE"
```

```bash
rm "$HOME/riw-keys/PAUSE"
```

There is no deployment yet. Any deploy first needs Patrick to run `docs/DEPLOY.md` step 0 (the read-only USDC check) and the dry run.

## Tests

`pnpm test` runs them, with no chain and no network:
- IP parsing, including IPv4-mapped IPv6;
- the DB-IP parser and lookup, against a fixture that maps only reserved documentation ranges to synthetic countries;
- the resolver, including spoofed headers and proxy hops;
- every gate on every route;
- the status view in every state, with no plaintext before reveal;
- the `escrow-3009` codecs (strict, size-limited);
- the paid flow with fakes: every refusal sends nothing, and a receipt comes only from a matching `Deposited` event;
- the quote route's status codes;
- the configuration, including the stated country source and every value that is not one;
- the demo signing key: loading, refusals that never repeat the key, the chain rule, the pause switch and the caps;
- the no-US notice check: the page shell, every route and every status the server answers with;
- the reference data (R2), with the recorded answers of the API and of Base mainnet: parsing, the cache and its stale marking, the route, and that no signing or transaction code path is reachable from `src/reference/`;
- the real HTTP server on a local socket, with a fake RPC for the startup checks;
- the demo (R3): its settings file, every missing setting named at once, Base Sepolia only, no key, and the real server with no network at all;
- sources that take a request and never answer (R3): the call status answers `502` in time and asks again next time, the reference data comes back stale in time, and a port in use is one clear line.

Every key in these tests is generated when the test runs and thrown away with it. No key is written in the repository.

CI fails below 80% line coverage in `src/`.

`pnpm test:anvil` adds the paid flow end to end on a throwaway anvil chain: the real server, the escrow deployed by `contracts/script/Deploy.s.sol`, and real EIP-712 signatures by anvil's unlocked dev accounts (anvil signs). It covers:
- a gasless deposit (the buyer sends no transaction) with an on-chain receipt;
- replay `409`;
- a signature by someone other than the buyer, refused off-chain;
- a tampered quote;
- an expired quote;
- a buyer without test USDC, refused by the simulation (no transaction);
- both gates on the retry;
- startup refusing a quote signer that is not the escrow's;
- the pause switch and the caps through the real server: `503`, and nothing relayed;
- a key generated when the test runs, signing a quote and relaying a deposit, to cover a server that holds its key;
- the demo signing key refusing the local chain.
