# @riw/x402-server

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The single origin in front of the escrow (docs/PLAN.md sections 7 and 8). **M5a:** the geo-block, the attestation gate and the read-only status API. **M5b** adds the 402 quote, the deposit relay and the on-chain receipt check.

This server holds **no key and no wallet**. It only reads the chain.

## Gates, in order, on every route

1. **The notice goes on every response**, blocked or not: `X-Notice: Not available to US persons.` and `X-Disclaimer` with the verbatim disclaimer.
2. **Geo-block** (unknown routes included):
   - **US or a US territory** (AS, GU, MP, PR, UM, VI) → `451 Unavailable For Legal Reasons`. Including the territories is a conservative default.
   - **An unknown location** also gets `451` (fail closed). That covers: no address, a malformed address, an address the database doesn't know (loopback included), or a configured edge header that is missing or holds `XX`, `ZZ` or `T1`.
   - The 451 body carries the notice and the disclaimer. It never echoes the address or the country.
3. **Attestation**, on paid routes (`POST /calls/quote`): the header `x-attestation: I am not a US person` (case and surrounding spaces ignored).
   - Without it: `403`, and no quote is issued.
   - In M5a a request that passes both gates gets `501`; the quote arrives in M5b.

## Where the country comes from (in this order, only what is configured)

1. **A trusted edge header** (`GEO_EDGE_HEADER`: `cf-ipcountry` or `x-vercel-ip-country`).
   - Set it only when the host really sends that header. Otherwise a client could write it.
   - When it is set, it is the only source.
2. **The DB-IP "IP to Country Lite" database** (`GEO_DB_PATH`), looked up by client address.
   - The client address is the socket's peer.
   - With `TRUST_PROXY=N`, it is the address the N-th trusted proxy saw; entries the client wrote further left in `X-Forwarded-For` are ignored.

**Privacy:** addresses are used for the lookup only. They are never stored, logged or returned. The app writes no request logs; a test checks that nothing is logged.

**Disclosed limit (threat model T11):** a VPN can get around an IP check, and the escrow contract is permissionless. The seller's quote signature (M5b) means deposits can only start from this gated server.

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
| `POST /calls/quote` | geo, attestation | `501` until M5b |

**The status** is built only from the escrow's on-chain record, through the Base adapter:
- buyer, seller and terms;
- every deadline;
- after the seal: the commitment;
- after the reveal: the feed and direction;
- once settled: the settlement, the reason and the outcome.

Before reveal it carries nothing that could give the call away (threat model T7). The server never holds the opening.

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
- the configuration;
- the real HTTP server on a local socket.

CI fails below 80% line coverage in `src/`.
