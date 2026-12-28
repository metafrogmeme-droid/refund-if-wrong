# Deploy runbook: Base Sepolia (for Patrick to run)

> Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a
> recommendation to trade. Not available to US persons. Unaudited.

**Who runs this:** Patrick, on his own machine. Claude does not deploy anything. It never holds a key and never sees one.

**Network:** Base Sepolia (chain id 84532), a testnet, with test ETH for gas and Circle's test USDC. No mainnet. No paid services: Base's public RPC endpoint needs no API key.

## What the script deploys

`contracts/script/Deploy.s.sol` deploys:

- **One `MockPriceFeed` per label**, by default one feed labelled `STOCK-A / USD`.
  - Its `description()` always starts with `MOCK FEED (synthetic, not market data): `.
  - Only the `PUSHER` address can add rounds, with synthetic prices.
- **`RefundIfWrongEscrow`**, set up with:
  - Circle's test USDC, `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (fixed by the script on Base Sepolia);
  - the `SELLER`, `QUOTE_SIGNER` and `OWNER` addresses;
  - the new feeds, each with answer bounds of 0.01 to 1,000,000.00 (8 decimals) unless you override them.
  - The owner's only power is pausing and unpausing new deposits.

**The script stops before sending anything if:**

- the chain is not Base Sepolia (84532) or a local anvil chain (31337), which rules out mainnet;
- on Base Sepolia, the token is anything other than Circle's test USDC;
- two of seller, quote signer and pusher are the same address (threat model T3a and T10);
- the escrow rejects the feed list: none, more than 8, or bad bounds.

## Before you start

1. **Tools:** Foundry v1.9.0 (`foundryup --install v1.9.0`; check with `forge --version`), Node 22 and pnpm 10.
2. **Repo:** check out the branch to deploy, then:

   ```bash
   git submodule update --init
   ```

   ```bash
   pnpm install --frozen-lockfile
   ```

3. **Build and test** from `contracts/`:

   ```bash
   forge build && forge test
   ```

4. **Optional local rehearsal.** This runs the same deploy script against a throwaway local anvil chain, then the adapter's end-to-end tests. It is what CI runs, and it needs no stored key and no network:

   ```bash
   pnpm test:anvil
   ```

## 0. Check the test USDC (read-only)

Before any deploy, read the token's EIP-712 domain. These are `eth_call` reads only: nothing is signed or sent, and no key is needed.

```bash
cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "name()(string)" --rpc-url https://sepolia.base.org
```

```bash
cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "version()(string)" --rpc-url https://sepolia.base.org
```

```bash
cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "DOMAIN_SEPARATOR()(bytes32)" --rpc-url https://sepolia.base.org
```

```bash
cast call 0x036CbD53842c5426634e7929541eC2318f3dCF7e "RECEIVE_WITH_AUTHORIZATION_TYPEHASH()(bytes32)" --rpc-url https://sepolia.base.org
```

**Recorded on 25 Nov 2026 at block 63430788:**

| Read | Value |
|---|---|
| `name()` | `USDC` |
| `version()` | `2` |
| `decimals()` | `6` |
| `DOMAIN_SEPARATOR()` | `0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818` |
| `RECEIVE_WITH_AUTHORIZATION_TYPEHASH()` | `0xd099cc98ef71107a616c4f0f941f04c322d8e254fe26b3c6668db87aae413de8` |
| `eip712Domain()` | reverts: FiatToken v2 has no EIP-5267, so the adapter reads `name()` and `version()` |

- The domain separator recomputed with the adapter's code from `USDC`, `2`, chain 84532 and the token address equals the value above.
- The type hash of the adapter's `ReceiveWithAuthorization` type equals the value above too.
- `packages/adapter-base/test/typedData.test.ts` pins both values, so CI fails if the adapter's encoding ever drifts.
- **If a value differs when you run this again, stop: do not deploy.** The adapter would refuse to build payment authorizations anyway.

## 1. Keys: local only

Use **four separate accounts**: deployer (also the owner), seller, quote signer and feed pusher. (Decided 25 Nov 2026; Patrick runs the deploy himself.)

- **Only the deployer signs in this runbook.** The others appear only as addresses.
- **Keep the deployer and pusher keys in Foundry's encrypted keystore** (`~/.foundry/keystores`), outside the repo.
- **Never put a key in a file in the repo, a chat or a screenshot,** and never put one of those two keys in an environment variable.
- **Two keys live in key files outside the keystore,** because a program signs with each of them unattended (both decided on 6 Dec 2026):
  - the quote signer, which is the x402 server's demo signing key and also its relayer;
  - the seller key, for the seller agent's live mode.

Create a new encrypted keystore. You are asked for a password, and the key is never printed:

```bash
cast wallet new deployer
```

Repeat for `pusher`. To use an existing test key instead, `cast wallet import <name> --interactive` asks for it at a hidden prompt.

Read the addresses (prompts for each keystore password):

```bash
cast wallet address --account deployer
```

### The demo signing key (quote signer and relayer)

The x402 server signs quotes and relays the buyers' deposits with one throwaway key (`apps/x402-server/README.md`). It works on Base Sepolia (84532) only, behind a pause switch and caps. It should hold a little test ETH and nothing else.

Create it in a file outside the repo that only you can read. The key is not printed:

```bash
mkdir -p -m 700 "$HOME/riw-keys" && (umask 077 && openssl rand -hex 32 > "$HOME/riw-keys/x402-demo.key")
```

Print its address. The key stays in the file:

```bash
DEMO_SIGNING_KEY_FILE="$HOME/riw-keys/x402-demo.key" pnpm --silent --filter @riw/x402-server demo-address
```

- **That address is `QUOTE_SIGNER`** in step 3.
- **It needs a little test ETH** (step 2): it pays the gas of the relayed deposits.
- **Never commit the file,** and keep it out of synced folders, chats and screenshots. The server refuses a key file inside the repo, and one that other users can read.
- **When the demo is over, delete the file.** The escrow keeps its `QUOTE_SIGNER` for good, so if the key may have leaked, pause new deposits (`pause()`, see "If something is wrong").

### The seller key (the seller agent's live mode)

The seller agent seals, reveals and settles calls with the seller key, but only in live mode (`--live`, `apps/seller-agent/README.md`). Live mode is off by default and runs on Base Sepolia (84532) only. The key should hold a little test ETH and nothing else: no mainnet funds.

The seller key is **a key file only (decided on 7 Dec 2026)**, on Base Sepolia testnet only: chmod 600, gitignored, never committed or logged. The agent reads it from the file that `SELLER_KEY_FILE` names; `SELLER_KEY` is refused, so the key is never typed on a command line.

Create it in a file outside the repo that only you can read (`umask 077` gives it mode 600). The key is not printed:

```bash
mkdir -p -m 700 "$HOME/riw-keys" && (umask 077 && openssl rand -hex 32 > "$HOME/riw-keys/seller.key")
```

Print its address. The key stays in the file:

```bash
SELLER_KEY_FILE="$HOME/riw-keys/seller.key" pnpm --silent --filter @riw/seller-agent agent address
```

- **That address is `SELLER`** in step 3.
- **It needs a little test ETH** (step 2): it pays the gas of the seal, the reveal and the settlement.
- **Never commit the file,** and keep it out of synced folders, chats and screenshots. The agent refuses a key file inside the repo, and one that other users can read. Key files (`*.key`, `keys/`) are gitignored as well.
- **It cannot move escrowed funds** (threat model T14). If it leaks, it can seal calls in the agent's place, and those calls are refunded because the agent cannot reveal them; it can also withdraw the test USDC credited to the seller.
- **When the demo is over, delete the file.**

## 2. Fund the deployer

Send Base Sepolia test ETH to the deployer address from a free Base Sepolia faucet; Base's documentation lists them. It only pays for gas, and a small amount of test ETH covers the deployment.

Send a little to the demo signing key's address and to the seller key's address too. They can wait until the server is to relay deposits and the agent is to seal.

## 3. Set the addresses

Export them in your shell only. They are addresses, not keys, but keep them out of committed files:

```bash
export SELLER=0x... QUOTE_SIGNER=0x... PUSHER=0x... OWNER=0x...
```

- `OWNER` can be the deployer address.
- `QUOTE_SIGNER` is the demo signing key's address (step 1). The server refuses to start with a key that is not the escrow's `QUOTE_SIGNER`.
- `SELLER` is the seller key's address (step 1). In live mode the seller agent refuses a key that is not the deployment's `seller`.
- **Optional overrides:**
  - `FEED_LABELS="STOCK-A / USD,STOCK-B / USD"`: neutral labels only (open question 13), 1 to 32 bytes each, 1 to 8 labels;
  - `FEED_MIN_ANSWER` and `FEED_MAX_ANSWER`, with 8 decimals.
- On Base Sepolia, `USDC` is ignored.

## 4. Dry run (simulates, sends nothing)

From `contracts/`. Without `--broadcast`, `forge script` only simulates:

```bash
forge script script/Deploy.s.sol:Deploy --rpc-url https://sepolia.base.org --account deployer --sender 0xYourDeployerAddress
```

**Check the log:**

- `chainId 84532`;
- `usdc 0x036CbD53842c5426634e7929541eC2318f3dCF7e`;
- the roles you exported;
- one `feed` line per label.

## 5. Deploy

Only once Patrick has OKed this deploy. The same command with `--broadcast`, plus source verification on Sourcify (needs no API key). Foundry asks for the keystore password:

```bash
forge script script/Deploy.s.sol:Deploy --rpc-url https://sepolia.base.org --account deployer --sender 0xYourDeployerAddress --broadcast --verify --verifier sourcify
```

Sourcify verification (decided 25 Nov 2026) runs only as part of this OKed deploy, never on its own. If verification fails, the deployment still stands; record the addresses anyway and note the failure.

## 6. Record the deployment

Create `deployments/base-sepolia.json` from the log and commit it in a draft PR. It holds addresses only; `parseDeployment` in `packages/adapter-base` checks it strictly.

```json
{
  "chainId": 84532,
  "escrow": "0x...",
  "usdc": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  "seller": "0x...",
  "quoteSigner": "0x...",
  "pusher": "0x...",
  "owner": "0x...",
  "feeds": [{ "address": "0x...", "label": "STOCK-A / USD" }],
  "deployBlock": "12345678"
}
```

- **`deployBlock`** is the escrow's block number, as a decimal string.
  - The exact value is in `contracts/broadcast/Deploy.s.sol/84532/run-latest.json` (`receipts[].blockNumber`, in hex).
  - The logged "lower bound" also works, because readers only use it as the block where event scans start.
- **`contracts/broadcast/` is gitignored.** Keep it locally; it holds no keys.
- **For `pnpm demo`** (the judges' command, `README.md` "For judges"), this file is all it needs. `apps/x402-server/demo.env` already sets `REFERENCE_DATA=on`: the nine stocks and their token addresses are built in, and no mock feed needs pairing. Until the file is in the repository, `pnpm demo` names it and starts nothing.
- **For the recording server** (`pnpm --filter @riw/x402-server start`), set `RECORDING=on` and leave `REFERENCE_DATA` unset or `off`: the public video names no real ticker (decided on 28 Dec 2026, `docs/DEMO.md` step 6), and the server refuses both at once. `REFERENCE_TOKENS` is no longer read: the server refuses to start with it set.

## 7. Check it

```bash
cast call 0xEscrow "feeds()(address[])" --rpc-url https://sepolia.base.org
```

```bash
cast call 0xFeed "description()(string)" --rpc-url https://sepolia.base.org
```

The first command should list the feed addresses. The second should print `MOCK FEED (synthetic, not market data): STOCK-A / USD`.

Then start the x402 server with the demo signing key (`apps/x402-server/README.md`, "Running it"). Its first lines name the country source, the key's address, its limits and its pause switch.

The seller agent sends the seal, the reveal and the settlement on Base Sepolia only with `--live` and the seller key (`apps/seller-agent/README.md`, "Live mode").

## 8. Back up the seller's opening store

The seller agent (`apps/seller-agent`) keeps each call's opening (feed, direction and salt) in `.seller/openings/` at the repository root, one `0600` file per call. Those are the live mode's openings; a dry run keeps its own in `.seller/dry-run/`.

- **Why it matters:** the salt exists nowhere else. If the store is lost, those calls cannot be revealed, and their buyers are refunded after `revealBy`.
- **Decided on 25 Nov 2026:** a local backup by Patrick is enough for the demo.

**How to back it up.** After each seal, or at least before stopping the agent, copy the store to a second local location that only you control, keeping its permissions. From the repository root:

```bash
mkdir -p -m 700 ~/riw-backups && cp -a .seller/openings ~/riw-backups/openings-$(date -u +%Y%m%dT%H%M%SZ)
```

**Handle it like a secret until the calls are revealed.** An opening gives the call away before reveal (threat model T7).
- Never commit a backup.
- Never put one in a synced or shared folder, a chat or a screenshot.
- Delete old backups once their calls are settled.

**How to restore:** copy the missing `<callId>.json` files back into `.seller/openings/`, keeping mode `0600`. The agent never overwrites an opening, and it checks each one against the on-chain commitment before it reveals.

## If something is wrong

- **Testnet contracts cannot be removed.** Deploy again and record the new addresses; nothing else depends on the old ones.
- **The owner can pause new deposits** (`pause()`). Seal, reveal, settle, refund and withdraw keep working, so every existing call still ends in a payout or a refund.
- **Nobody can move escrowed test USDC** outside those rules.
