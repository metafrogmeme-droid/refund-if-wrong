// Starts a throwaway local anvil chain (chain id 31337) and deploys onto it with the same deploy script Patrick runs
// on Base Sepolia (docs/DEPLOY.md), using anvil's unlocked dev accounts. No keys anywhere: anvil signs for its own
// accounts. Needs Foundry on PATH (or ANVIL_BIN / FORGE_BIN) and a prior `forge build` in contracts/.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Hex, createPublicClient, createWalletClient, http } from 'viem';
import { foundry } from 'viem/chains';
import type { TestProject } from 'vitest/node';

export interface AnvilContext {
  rpcUrl: string;
  /** anvil's dev accounts: 0 deployer/owner, 1 seller, 2 quote signer, 3 pusher, 4 relayer, 5 and 6 buyers. */
  accounts: Hex[];
  usdc: Hex;
  escrow: Hex;
  feeds: Hex[];
}

declare module 'vitest' {
  export interface ProvidedContext {
    anvil: AnvilContext;
  }
}

const CONTRACTS = fileURLToPath(new URL('../../../../contracts/', import.meta.url));

export function artifact(file: string, name: string): { abi: unknown[]; bytecode: Hex } {
  const path = `${CONTRACTS}out/${file}/${name}.json`;
  const json = JSON.parse(readFileSync(path, 'utf8')) as { abi: unknown[]; bytecode: { object: Hex } };
  return { abi: json.abi, bytecode: json.bytecode.object };
}

async function waitForRpc(url: string): Promise<void> {
  const client = createPublicClient({ chain: foundry, transport: http(url, { retryCount: 0 }) });
  for (let i = 0; i < 100; i++) {
    try {
      await client.getChainId();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`anvil did not start at ${url}`);
}

interface BroadcastTx {
  transactionType: string;
  contractName: string | null;
  contractAddress: Hex | null;
}

export default async function setup(project: TestProject): Promise<() => void> {
  const port = Number(process.env.ANVIL_PORT ?? 18545);
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil: ChildProcess = spawn(
    process.env.ANVIL_BIN ?? 'anvil',
    ['--port', String(port), '--chain-id', '31337', '--silent'],
    { stdio: 'ignore' },
  );
  try {
    await waitForRpc(rpcUrl);
    const publicClient = createPublicClient({ chain: foundry, transport: http(rpcUrl) });
    const accounts = await createWalletClient({ chain: foundry, transport: http(rpcUrl) }).getAddresses();
    const [deployer, seller, quoteSigner, pusher] = accounts;
    if (deployer === undefined || seller === undefined || quoteSigner === undefined || pusher === undefined) {
      throw new Error('anvil returned too few dev accounts');
    }

    // The test-only EIP-3009 token stands in for Circle's test USDC.
    const token = artifact('MockUSDC.sol', 'MockUSDC3009');
    const deployerWallet = createWalletClient({ chain: foundry, transport: http(rpcUrl), account: deployer });
    const hash = await deployerWallet.deployContract({ abi: token.abi, bytecode: token.bytecode });
    const usdc = (await publicClient.waitForTransactionReceipt({ hash })).contractAddress;
    if (!usdc) throw new Error('token deployment failed');

    execFileSync(
      process.env.FORGE_BIN ?? 'forge',
      ['script', 'script/Deploy.s.sol:Deploy', '--rpc-url', rpcUrl, '--unlocked', '--sender', deployer, '--broadcast'],
      {
        cwd: CONTRACTS,
        stdio: 'pipe',
        env: {
          ...process.env,
          USDC: usdc,
          SELLER: seller,
          QUOTE_SIGNER: quoteSigner,
          PUSHER: pusher,
          OWNER: deployer,
          FEED_LABELS: 'STOCK-A / USD,STOCK-B / USD',
        },
      },
    );
    const broadcast = JSON.parse(readFileSync(`${CONTRACTS}broadcast/Deploy.s.sol/31337/run-latest.json`, 'utf8')) as {
      transactions: BroadcastTx[];
    };
    const created = (name: string): Hex[] =>
      broadcast.transactions.flatMap((t) =>
        t.transactionType === 'CREATE' && t.contractName === name && t.contractAddress !== null
          ? [t.contractAddress]
          : [],
      );
    const [escrow] = created('RefundIfWrongEscrow');
    if (escrow === undefined) throw new Error('the deploy script did not create the escrow');

    project.provide('anvil', { rpcUrl, accounts, usdc, escrow, feeds: created('MockPriceFeed') });
  } catch (error) {
    anvil.kill();
    throw error;
  }
  return () => {
    anvil.kill();
  };
}
