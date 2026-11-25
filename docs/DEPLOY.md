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

4. **Optional local rehearsal.** This runs the same deploy script against a throwaway local anvil chain, then the adapter's end-to-end tests. It is what CI runs, and it needs no keys and no network:

   ```bash
   pnpm test:anvil
   ```

## 1. Keys: local only

Use **four separate accounts**: deployer, seller, quote signer and feed pusher. The x402 relayer is a fifth, needed from M5.

- **Only the deployer signs in this runbook.** The others appear only as addresses.
- **Keep every key in Foundry's encrypted keystore** (`~/.foundry/keystores`), outside the repo.
- **Never put a key in a file in the repo, an environment variable, a chat or a screenshot.**

Create a new encrypted keystore. You are asked for a password, and the key is never printed:

```bash
cast wallet new deployer
```

Repeat for `seller`, `quote-signer` and `pusher`. To use an existing test key instead, `cast wallet import <name> --interactive` asks for it at a hidden prompt.

Read the addresses (prompts for each keystore password):

```bash
cast wallet address --account deployer
```

## 2. Fund the deployer

Send Base Sepolia test ETH to the deployer address from a free Base Sepolia faucet; Base's documentation lists them. It only pays for gas, and a small amount of test ETH covers the deployment.

## 3. Set the addresses

Export them in your shell only. They are addresses, not keys, but keep them out of committed files:

```bash
export SELLER=0x... QUOTE_SIGNER=0x... PUSHER=0x... OWNER=0x...
```

- `OWNER` can be the deployer address.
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

The same command with `--broadcast`. Foundry asks for the keystore password:

```bash
forge script script/Deploy.s.sol:Deploy --rpc-url https://sepolia.base.org --account deployer --sender 0xYourDeployerAddress --broadcast
```

Optional source verification on Sourcify, which needs no API key: add `--verify --verifier sourcify`. The demo does not need it.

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

## 7. Check it

```bash
cast call 0xEscrow "feeds()(address[])" --rpc-url https://sepolia.base.org
```

```bash
cast call 0xFeed "description()(string)" --rpc-url https://sepolia.base.org
```

The first command should list the feed addresses. The second should print `MOCK FEED (synthetic, not market data): STOCK-A / USD`.

## If something is wrong

- **Testnet contracts cannot be removed.** Deploy again and record the new addresses; nothing else depends on the old ones.
- **The owner can pause new deposits** (`pause()`). Seal, reveal, settle, refund and withdraw keep working, so every existing call still ends in a payout or a refund.
- **Nobody can move escrowed test USDC** outside those rules.
