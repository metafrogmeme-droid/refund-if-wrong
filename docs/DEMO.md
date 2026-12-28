# Demo script (draft)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The run sheet for the demo video: what has to be in place before recording, and the local rehearsal. **The script itself** (scenes, narration and what is on screen) is [`docs/submission/video-script.md`](submission/video-script.md), next to the X post and form drafts.

**This is a draft:** Patrick records the video, and nothing is recorded, posted or submitted without his explicit yes. Wording follows `CLAUDE_BRIEF.md` section 8:
- no performance or hit-rate claims and no results figures;
- "refund rule enforced by the escrow contract on testnet";
- calls are demo outputs.

## Before recording

**The deadline:** the Submission Form has to be received by 23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec), and the X post with the video has to be live before the form goes in.

Each step needs a decision or an action by Patrick:

1. **Deploy on Base Sepolia** with `docs/DEPLOY.md`: step 0 (the read-only USDC check), the dry run, the deploy (with Sourcify verification), then record `deployments/base-sepolia.json`. The deploy's `QUOTE_SIGNER` is the demo signing key's address (step 2), and its `SELLER` is the seller key's address (below).
2. **The demo signing key (decided on 6 Dec 2026).** The x402 server signs quotes and relays deposits with one throwaway key, on Base Sepolia (chain id 84532) only:
   - **Where it lives:** in a file outside the repository that only its owner can read, named by `DEMO_SIGNING_KEY_FILE` (or in the variable `DEMO_SIGNING_KEY`). It is never committed, printed or logged. `docs/DEPLOY.md` step 1 has the commands.
   - **What it holds:** test ETH for gas, and nothing else. It is its own account, one of the four in `docs/DEPLOY.md`: not the seller, the owner or the price pusher. The deploy script refuses a quote signer that is also the seller or the pusher.
   - **Pause switch:** while the file named by `DEMO_PAUSE_FILE` exists, nothing is signed or relayed. `DEMO_PAUSED=1` starts paused.
   - **Caps:** 1.00 test USDC per quote and 25.00 test USDC per UTC day. `DEMO_PER_QUOTE_CAP` and `DEMO_DAILY_CAP` can lower them, never raise them.
   - **Every other chain is refused:** with the key configured, the server does not start on a deployment or an RPC that is not chain 84532, a local test chain included.
   - **Without the key** the server holds none and answers `503` to quotes, as before.

   **The seller agent's live mode (decided on 6 Dec 2026)** sends the seal, the reveal and the settlement of scenes 8 to 10 on Base Sepolia, with `--live`:
   - **Off by default:** without `--live` the agent is a dry run. It sends nothing and does not read the seller key.
   - **Base Sepolia (84532) only:** the agent checks the deployment file's chain and the RPC's own chain id. On any other chain, a local test chain included, it answers "Blocked by your rule" and sends nothing.
   - **The seller key** is the deploy's `SELLER`: a throwaway key with test ETH for gas only, in a key file outside the repository that only its owner can read (chmod 600), named by `SELLER_KEY_FILE`. It is a key file only (decided on 7 Dec 2026): the agent refuses `SELLER_KEY`. It is never committed, printed or logged, and it cannot move escrowed funds (threat model T14). `docs/DEPLOY.md` step 1 has the commands.
   - **Without the seller key,** the script's mixed cut shows those three steps on a local test chain, and says so.
3. **The recording host's country source (decided on 6 Dec 2026).** The host that serves the page states where the geo gate gets a visitor's country from, in `GEO_SOURCE`. Nothing is inferred from other settings, and nothing is the default:
   - `GEO_SOURCE=ip-database` with `GEO_DB_PATH`: the DB-IP Lite country file, looked up by the visitor's address. This is the source for the recording.
   - `GEO_SOURCE=edge-header` with `GEO_EDGE_HEADER`: only behind Cloudflare or Vercel, which set the country header.

   There is no bypass and no third value. Unknown locations, loopback included, still get `451`: a browser on the recording machine itself is turned away, which is scene 3. The server prints the stated source when it starts.

   **The recording setup (decided on 6 Dec 2026): a public tunnel to a server on the recording machine.** Scenes 4 to 7 need a browser that the stated source can place in an allowed country, so the page has to be reached over a public address. A Cloudflare Quick Tunnel gives one with no account, no domain and no fee, and nothing is deployed:
   - **The server** runs on the recording machine with `GEO_SOURCE=ip-database`, `GEO_DB_PATH`, `TRUST_PROXY=1` (the tunnel is the one proxy in front of it) and `HOST=127.0.0.1` (the default), so it can be reached only from that machine and through the tunnel. `apps/x402-server/.env.example` lists the settings.
   - **The tunnel:** `cloudflared tunnel --url http://127.0.0.1:8402` prints a temporary public address, `https://<random words>.trycloudflare.com`. Cloudflare adds the visitor's address to `X-Forwarded-For`, and with `TRUST_PROXY=1` the server looks up the address Cloudflare saw. Entries a client writes itself further left are ignored.
   - **Tunnel check (7 Dec 2026):**
     - `cloudflared` adds no `X-Forwarded-For` entry of its own. Its source (the version of 4 Dec 2026, commit `60656a9`) passes Cloudflare's request headers to the server through Go's standard HTTP client, which adds none. So the rightmost entry is the address Cloudflare saw, which is the one `TRUST_PROXY=1` looks up.
     - The server half was rehearsed with the settings above and the DB-IP Lite file of December 2026, on requests shaped like the tunnel's. No `X-Forwarded-For`, a loopback address and a private address got `451` (location unverified). A US address as the rightmost entry got `451`, also with an allowed address written further left. Addresses in Germany and Switzerland got through, also with a US address written further left.
     - The tunnel itself was not run: the build environment allows no outbound connection to Cloudflare's tunnel edge (port 7844). So the check before recording is still needed, on the recording machine: it is the one check that uses the recording browser's own location.
   - **Check before recording:** the tunnel's address, opened in the browser that records, shows the page with its notices (scene 4), and `http://127.0.0.1:8402` on the recording machine answers `451` (scene 3). If the tunnel's address answers `451` as well, do not record, and do not loosen any setting to get past the gate: check `GEO_DB_PATH`, `TRUST_PROXY=1` and the browser's real location (no VPN).
   - **While it runs,** anyone with the address reaches the server, behind the same gate. Keep the address out of the post and the form, use the pause file between takes, and stop the tunnel (Ctrl+C) right after recording. A Quick Tunnel is meant for testing: it can drop at any time, and its address changes each time it starts.
   - **Not a deployed preview:** that would be a deploy on a hosting service, which Patrick would have to run. The tunnel needs neither.
4. **The seller's opening store** is backed up as in `docs/DEPLOY.md` step 8.
5. **Timing.** The default horizon is 30 minutes, with reveal and settlement after it. Either record across that wait, or seal a call ahead of the recording and show its later steps.
6. **Recording mode (decided on 28 Dec 2026).** The video and the X post name no real ticker, but the page and the seller agent show the stock a call is tagged with unless told not to. For the recording:
   - **The server** runs with `RECORDING=on`, and with `REFERENCE_DATA` unset or `off`: it refuses both at once, because the reference data names the stock's token. It marks the page, which then shows no stock picker, no "Stock" row on the quote, no stock on the receipt and no reference data. Calls are tagged with the default stock, as always, and settle on the MOCK FEED.
   - **The seller agent** runs with `RECORDING=on` as well, for scenes 8 to 10: its output leaves the stock out. Its commands stay as in the script.
   - **Check before recording:** the server prints `recording mode: on` when it starts, the page opened through the tunnel shows no stock picker, and a dry-run `seal` of a test call prints no `"stock"`.
   - **Still on screen:** the quote id, on the receipt and in the seller agent's commands. Its first 8 bytes are the stock's tag in hex (`apps/x402-server/README.md`, "The stock tag"), not a readable symbol.

## Scenes

The scenes are in [`docs/submission/video-script.md`](submission/video-script.md):
- the opening and closing disclaimer cards;
- the gate (`451`) and the page with its notices;
- connect and attest, the quote (`402`), sign and pay, and the on-chain receipt;
- the seal, the reveal and the settlement;
- a mixed cut for use if the seller key is not set up, and a local cut for use while nothing is deployed.

## Local rehearsal (no stored keys, no network)

```bash
pnpm test:anvil
```

This runs the same flow on a throwaway local anvil chain, with anvil's dev accounts signing:
- the deploy script;
- a gasless deposit through the x402 server's paid flow, with the pause switch and the caps;
- seal, reveal and settle by the seller agent.

One test signs with a key it generates when it runs and throws away afterwards, to cover a server that holds its key. The demo signing key itself refuses a local chain.

The page itself is served by a local server (see `apps/x402-server/README.md`, `WEB_DIR`), behind the same gate, so a browser on the same machine gets `451`. Without the demo signing key, the quote answers `503`.
