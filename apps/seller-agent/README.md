# @riw/seller-agent

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.

The seller agent stub (M6): it seals paid calls, keeps their openings until reveal, reveals them, and settles them.

- **Dry run by default.** It reads the chain and computes everything, but sends nothing.
- **It never trades** and looks at no price to decide a call.
- **Live mode is parked.** `--live` is refused (exit code 2) until it is decided how the seller key is delivered for the demo. The steps take an injected wallet in code; the anvil tests use anvil's dev account for the seller, and no key exists in the repo.

## What a call is (demo output)

By default the agent calls **the first allowlisted mock feed** and flips a coin for the direction, using the platform CSPRNG. These are demo outputs: not signals, forecasts or advice. `--feed` and `--direction` pick the call explicitly, for a scripted demo.

## The steps

| Step | When | What it does |
|---|---|---|
| `seal` | the call is `Paid` and the seal window is open | picks the call; makes a 32-byte CSPRNG salt; **writes the opening to the store first**; computes the seal format v1 commitment; prints only the public seal (commitment and envelope); in live mode sends `seal` |
| `reveal` | the call is `Sealed`, from the target time until `revealBy` | loads the opening; checks it against the on-chain commitment; in live mode sends `reveal`; prints the plaintext call, never the salt |
| `settle` | the call is `Revealed` | finds both round proofs and previews the outcome with the core's rules (the adapter's `previewSettlement`); in live mode sends `settle` |

Any other state or time is reported as `skipped`, with a reason (e.g. `seal_window_closed`, or `too_early` with `notBefore`). Nothing is sent in that case.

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

```bash
DEPLOYMENT_FILE=deployments/base-sepolia.json pnpm --filter @riw/seller-agent agent seal 0x<callId>
```

- **Required:** `DEPLOYMENT_FILE`, the deployment file from `docs/DEPLOY.md` (addresses only).
- **Optional:**
  - `RPC_URL`: defaults to Base's public Base Sepolia endpoint (no key), or `http://127.0.0.1:8545` for a local deployment;
  - `SELLER_STATE_DIR`: defaults to `.seller`.
- **Output:** JSON on stdout. The disclaimer and errors go to stderr, and errors are printed as one short line, without request details.

There is no deployment yet. Any deploy first needs Patrick to run `docs/DEPLOY.md` step 0 (the read-only USDC check) and the dry run.

## Tests

`pnpm test` runs these with no chain, no network and no key:
- **the store:** permissions, never overwriting, call-id checks;
- **the strategies;**
- **every step against a fake chain:** windows at their exact edges, the opening saved before the seal, reuse after a crash, mismatched openings;
- **the CLI:** every command; the parked `--live`; usage errors; no opening material in the output; no RPC details in errors.

CI fails below 80% line coverage in `src/`.

`pnpm test:anvil` adds seal, reveal and settle end to end against the escrow deployed by `contracts/script/Deploy.s.sol`:
- the outcome matches the preview;
- a dry run leaves the call untouched;
- a crash-and-retry reuses the stored opening;
- a wallet that is not the seller is rejected by the simulation, so nothing is sent.
