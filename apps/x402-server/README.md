# @riw/x402-server

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The single origin in front of the escrow (docs/PLAN.md sections 7 and 8).
- **M5a:** the geo-block, the attestation gate and the read-only status API.
- **M5b:** the 402 quote, the relayed deposit and the on-chain receipt check (the `escrow-3009` x402 flow).

**By default this server holds no key and no wallet.** `pnpm start` only reads the chain, and quotes answer `503`. The paid flow runs only when whoever starts the server passes a quote signer and a relayer wallet to `startServer`; nothing in this repo loads a key. How those keys are held for a demo is Patrick's decision, together with the deploy.

## Gates, in order, on every route

1. **The notice goes on every response**, blocked or not: `X-Notice: Not available to US persons.` and `X-Disclaimer` with the verbatim disclaimer.
2. **Geo-block** (unknown routes included):
   - **US or a US territory** (AS, GU, MP, PR, UM, VI) → `451 Unavailable For Legal Reasons`. Including the territories is a conservative default.
   - **An unknown location** also gets `451` (fail closed). That covers: no address, a malformed address, an address the database doesn't know (loopback included), or a configured edge header that is missing or holds `XX`, `ZZ` or `T1`.
   - The 451 body carries the notice and the disclaimer. It never echoes the address or the country.
3. **Attestation**, on paid routes (`POST /calls/quote`): the header `x-attestation: I am not a US person` (case and surrounding spaces ignored).
   - Without it: `403`, and no quote is issued.
   - The paid retry runs both gates again.

## Where the country comes from (in this order, only what is configured)

1. **A trusted edge header** (`GEO_EDGE_HEADER`: `cf-ipcountry` or `x-vercel-ip-country`).
   - Set it only when the host really sends that header. Otherwise a client could write it.
   - When it is set, it is the only source.
2. **The DB-IP "IP to Country Lite" database** (`GEO_DB_PATH`), looked up by client address.
   - The client address is the socket's peer.
   - With `TRUST_PROXY=N`, it is the address the N-th trusted proxy saw; entries the client wrote further left in `X-Forwarded-For` are ignored.

**Privacy:** addresses are used for the lookup only. They are never stored, logged or returned. The app writes no request logs; a test checks that nothing is logged.

**Disclosed limit (threat model T11):** a VPN can get around an IP check, and the escrow contract is permissionless. The seller's quote signature means deposits can only start from this gated server.

## The country database (a human downloads it)

The database is not in the repo.

1. Download the **IP to Country Lite** CSV from DB-IP (free, no key; licensed CC BY 4.0).
2. Unzip it.
3. Point `GEO_DB_PATH` at the `.csv` file. Its format is `ip_start,ip_end,country` per line.
4. Any page that uses it must credit DB-IP, as CC BY 4.0 requires ("IP Geolocation by DB-IP"). The web page (M7) will show this.

The parser is strict. Any malformed, unsorted or overlapping line stops the server from starting, with its line number. `.gitignore` keeps `dbip-*.csv` files out of git.

**Local use:** loopback addresses are not in the database, so requests from `127.0.0.1` get `451`. That is deliberate. How the local demo passes the gate (open question 4) is decided with M7. There is no bypass switch.

## Routes

| Route | Gates | Result |
|---|---|---|
| `GET /notice` | geo | the notice, the disclaimer and how to attest |
| `GET /calls/:callId` | geo | the call's on-chain status (see below); `404` unknown, `400` malformed id, `502` if the chain read fails (no details) |
| `POST /calls/quote` `{ "buyer": "0x..." }` | geo, attestation | `402` with the `escrow-3009` payment requirements; `503` without a quote signer and relayer; `400` bad body; `413` over 4 KB |
| `POST /calls/quote` with `X-PAYMENT` | geo, attestation (again) | `200` with the receipt and `X-PAYMENT-RESPONSE`; `402` invalid payment (with a reason); `409` already paid; `400` malformed header; `502` chain unavailable or the deposit not confirmed |

## The paid flow (`escrow-3009`)

1. **Quote.** The server makes a fresh random quote id and signs the quote: buyer, terms (`DEFAULT_TERMS`, 1.00 test USDC) and an expiry 5 minutes ahead on the chain's clock. The `402` response's `extra` carries:
   - the call id;
   - the signed quote;
   - the EIP-3009 `ReceiveWithAuthorization` the buyer signs: test USDC, to the escrow, nonce = call id, valid until the quote's last second.
2. **Pay.** The buyer signs that typed data (`authorizationTypedDataFromJson` rebuilds it for any EIP-712 signer) and posts again with `X-PAYMENT`: base64 JSON with the quote, the authorization window, the nonce and the signature.
3. **Checks, all before anything is sent:**
   - the right network;
   - the quote not expired;
   - the quote signed by this server's quote signer (recovered off-chain; the server is stateless and recognises its own quotes this way);
   - nonce = call id;
   - the authorization window open;
   - the buyer's signature valid for the buyer (EOA, verified off-chain);
   - the call not already paid.
4. **Relay.** The relayer sends `depositWithAuthorization` through the Base adapter, which simulates it first. If the escrow or the token would reject it, nothing is sent and the reason comes back as `402`.
5. **Receipt.** Issued only after the transaction's `Deposited(callId, buyer, amount)` event is read back from its on-chain receipt and matches. It is never issued from headers.
   - **Replay:** a second payment for the same call answers `409`, and the escrow books a call id once.

**The status** is built only from the escrow's on-chain record, through the Base adapter:
- buyer, seller and terms;
- every deadline;
- after the seal: the commitment;
- after the reveal: the feed and direction;
- once settled: the settlement, the reason and the outcome.

Before reveal it carries nothing that could give the call away (threat model T7). The server never holds the opening.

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

Environment variables only; none of them is a key.

| Variable | Default | |
|---|---|---|
| `DEPLOYMENT_FILE` | required | `deployments/<chain>.json` from `docs/DEPLOY.md` (addresses only; chain 84532 or 31337 only) |
| `GEO_DB_PATH` | unset | DB-IP Lite country CSV |
| `GEO_EDGE_HEADER` | unset | `cf-ipcountry` or `x-vercel-ip-country`, only behind a host that sets it |
| `TRUST_PROXY` | `0` | trusted reverse proxies in front (0 to 5) |
| `RPC_URL` | Base Sepolia: `https://sepolia.base.org` (public, no key); local: `http://127.0.0.1:8545` | |
| `HOST` / `PORT` | `127.0.0.1` / `8402` | |
| `WEB_DIR` | unset | the buyer page (`apps/web`, after `pnpm build:web`): served at `/` and `/app/*` behind the same gate |

At least one country source is required, or the server refuses to start.

```bash
DEPLOYMENT_FILE=deployments/base-sepolia.json GEO_DB_PATH=/path/to/dbip-country-lite.csv pnpm --filter @riw/x402-server start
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
- the configuration;
- the real HTTP server on a local socket.

CI fails below 80% line coverage in `src/`.

`pnpm test:anvil` adds the paid flow end to end on a throwaway anvil chain: the real server, the escrow deployed by `contracts/script/Deploy.s.sol`, and real EIP-712 signatures by anvil's unlocked dev accounts (anvil signs, so no key exists). It covers:
- a gasless deposit (the buyer sends no transaction) with an on-chain receipt;
- replay `409`;
- a signature by someone other than the buyer, refused off-chain;
- a tampered quote;
- an expired quote;
- a buyer without test USDC, refused by the simulation (no transaction);
- both gates on the retry;
- startup refusing a quote signer that is not the escrow's.
