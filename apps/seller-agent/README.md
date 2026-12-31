# @riw/seller-agent

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The seller agent stub (M6): it seals paid calls, keeps their openings until reveal, reveals them, and settles them.

- **Dry run by default.** It reads the chain and computes everything, but sends nothing, and it does not read the seller key.
- **It never trades** and looks at no price to decide a call.
- **Live mode (decided on 6 Dec 2026):** with `--live` it sends the step on Base Sepolia (84532) only, with the seller key. Live mode is off by default. See "Live mode" below.

## What a call is (demo output)

By default the agent calls **the first allowlisted mock feed** and flips a coin for the direction, using the platform CSPRNG. These are demo outputs: not signals, forecasts or advice. `--feed` and `--direction` pick the call explicitly, for a scripted demo.

## The steps

| Step | When | What it does |
|---|---|---|
| `seal` | the call is `Paid` and the seal window is open | picks the call; makes a 32-byte CSPRNG salt; **writes the opening to the store first**; computes the seal format v1 commitment; prints only the public seal (commitment and envelope); in live mode sends `seal` |
| `reveal` | the call is `Sealed`, from the target time until `revealBy` | loads the opening; checks it against the on-chain commitment; in live mode sends `reveal`; prints the plaintext call, never the salt |
| `settle` | the call is `Revealed` | finds both round proofs and previews the outcome with the core's rules (the adapter's `previewSettlement`); in live mode sends `settle` |

Any other state or time is reported as `skipped`, with a reason (e.g. `seal_window_closed`, or `too_early` with `notBefore`). Nothing is sent in that case.

## The stock a call is tagged with (12 Dec 2026)

Each step needs `--quote-id`: the call's quote id, from its receipt. It carries the stock the call is tagged with (`packages/core/src/stock.ts`). The stock only says which reference data the page shows beside the call: the agent still calls a mock feed, and the call settles on the MOCK FEED.

- **Checked first.** The call id must be made from that quote id and the call's buyer, as the escrow makes it. Otherwise the step is `skipped` with `quote_id_not_for_call`, before anything is stored or sent.
- **A quote id without a stock on the list** is `skipped` with `unknown_stock`.
- **Every result names the stock** (`"stock": "NVDAc"`). The stock is public: it says nothing about the call's feed or direction.
- **Recording mode (decided on 28 Dec 2026):** with `RECORDING=on` the output leaves the stock out, for the public video, which names no real ticker (`docs/DEMO.md` step 6). The quote id is still checked first. A value other than `on` or `off` is refused before anything is read.

## The opening store (threat model T7)

- **Location:** one file per call, `<SELLER_STATE_DIR>/openings/<callId>.json` (dry runs use `.../dry-run/`), in the seal format v1 opening format from `packages/core`.
  - The directory is `0700` and each file is `0600`.
  - `.seller/` is gitignored.
- **Written atomically and never overwritten.** A call has exactly one salt.
- **Crash-safe:** if the agent stops after storing an opening but before the seal is sent, the next run seals with the stored opening.
- **Nothing private is printed.** The feed and direction are never printed before reveal, and the salt is never printed. A test checks the output for them.
- **Losing the store means the call cannot be revealed,** and the buyer is refunded after `revealBy`.
  - For the demo, Patrick keeps a local backup (decided on 25 Nov 2026). The commands and handling rules are in `docs/DEPLOY.md` step 8.
  - Never commit the store or a backup of it.

## Running it

From the repository root (pnpm runs the agent in `apps/seller-agent`, so give file paths in full):

```bash
DEPLOYMENT_FILE="$PWD/deployments/base-sepolia.json" pnpm --filter @riw/seller-agent agent seal 0x<callId> --quote-id 0x<quoteId>
```

- **Required:** `DEPLOYMENT_FILE`, the deployment file from `docs/DEPLOY.md` (addresses only).
- **Optional:**
  - `RPC_URL`: defaults to Base's public Base Sepolia endpoint (no key), or `http://127.0.0.1:8545` for a local deployment;
  - `SELLER_STATE_DIR`: defaults to `.seller` at the repository root (decided on 7 Dec 2026), which is gitignored.
- **Output:** JSON on stdout. The disclaimer and errors go to stderr, and errors are printed as one short line, without request details.
- **Exit codes:** `0` done (a `skipped` step included), `1` an error, `2` blocked by a rule (live mode on a chain other than Base Sepolia).

## Live mode

With `--live`, the agent sends the seal, the reveal or the settlement on Base Sepolia, signed by the seller key. It is for the demo video's scenes 8 to 10 (`docs/submission/video-script.md`), and it is off by default.

```bash
SELLER_KEY_FILE="$HOME/riw-keys/seller.key" DEPLOYMENT_FILE="$PWD/deployments/base-sepolia.json" pnpm --filter @riw/seller-agent agent seal 0x<callId> --quote-id 0x<quoteId> --live
```

- **The seller key** is a throwaway Base Sepolia key, the deployment's `seller`, with test ETH for gas and nothing else: no mainnet funds.
  - **It is a key file only (decided on 7 Dec 2026),** for Base Sepolia testnet only. The agent reads it from the file that `SELLER_KEY_FILE` names, and only in live mode (and for `address`). `SELLER_KEY` is refused: a key typed into a variable ends up in shell history.
  - The file has to be outside the repository and readable by its owner only (`chmod 600`); the agent refuses any other. Key files are gitignored as well (`*.key`, `keys/`), should one land in the repository anyway.
  - It is never committed or logged: no command prints it, and no error repeats it. `docs/DEPLOY.md` step 1 has the commands to make it.
  - `pnpm --silent --filter @riw/seller-agent agent address` prints its address, to fund it and to set it as `SELLER`. It reads no chain.
- **Base Sepolia (84532) only.** Before the key signs anything, the agent checks:
  - that the deployment file names chain 84532;
  - that the key is the escrow's seller in the deployment file;
  - that the RPC endpoint answers for chain 84532.

  On any other chain, a local test chain included, it answers "Blocked by your rule: live mode runs on Base Sepolia (84532) only" with exit code `2`, and nothing is sent.
- **The Base adapter checks too:** it reads the RPC's chain id before its first read or write, and it simulates every write first, so a call the escrow would reject is never sent.
- **Live openings** are kept in `<SELLER_STATE_DIR>/openings/`, apart from the dry runs' `.../dry-run/`. Back them up as in `docs/DEPLOY.md` step 8.
- **What the seller key can do** (threat model T14): seal, reveal and settle. It cannot move escrowed funds, and a call it does not seal or reveal in time is refunded to the buyer.

There is no deployment yet. Any deploy first needs Patrick to run `docs/DEPLOY.md` step 0 (the read-only USDC check) and the dry run.

## Tests

`pnpm test` runs these with no chain, no network and no key:
- **the store:** permissions, never overwriting, call-id checks;
- **the strategies;**
- **every step against a fake chain:** windows at their exact edges, the opening saved before the seal, reuse after a crash, mismatched openings;
- **the CLI:** every command; usage errors; no opening material in the output; no RPC details in errors;
- **live mode, with fakes:** off by default, and the key not read without `--live`; seal and reveal sent with the seller key; blocked on a deployment or an RPC on chains 31337, 8453 and 1, before anything is sent; a key that is not the escrow's seller, a missing key, a key file others can read and the variable `SELLER_KEY` are refused; no path of the agent prints the key;
- **the seller key loader:** malformed keys, the variable `SELLER_KEY`, key files inside the repository and key files others can read are refused, without repeating the key.

CI fails below 80% line coverage in `src/`.

`pnpm test:anvil` adds seal, reveal and settle end to end against the escrow deployed by `contracts/script/Deploy.s.sol`:
- the outcome matches the preview;
- a dry run leaves the call untouched;
- a crash-and-retry reuses the stored opening;
- a wallet that is not the seller is rejected by the simulation, so nothing is sent;
- the CLI with its default chain access: a dry run sends nothing, and `--live` is blocked on the local chain, also when the deployment file claims Base Sepolia, so the call stays `Paid`.
