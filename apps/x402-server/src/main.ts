// Entry point: `pnpm --filter @riw/x402-server start` with the settings in environment variables (see the README).
// Testnet or local only. It logs no request and no buyer address.
//
// Keys: by default this process holds none, and quotes answer 503. With DEMO_SIGNING_KEY_FILE (or DEMO_SIGNING_KEY)
// it holds the demo signing key: Base Sepolia (84532) only, behind a pause switch and small caps (demoKey.ts).
// `pnpm --filter @riw/x402-server demo-address` prints that key's address and starts nothing.
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BaseError } from 'viem';
import { describeGeo, describeReference, loadConfig } from './config.ts';
import { type KeyIo, demoLines, demoWallets, loadDemoSigning, pauseSwitch } from './demoKey.ts';
import { startServer } from './server.ts';

const readText = (path: string) => readFileSync(path, 'utf8');
const say = (line: string) => {
  console.log(line);
};

async function main(): Promise<void> {
  const keyIo: KeyIo = {
    readText,
    repoRoot: fileURLToPath(new URL('../../..', import.meta.url)),
    // Windows has no owner-only mode bits to check.
    ...(process.platform === 'win32' ? {} : { fileMode: (path: string) => statSync(path).mode }),
  };
  const demo = loadDemoSigning(process.env, keyIo);
  // From here on the key lives inside the account only: nothing started from this process inherits it.
  delete process.env.DEMO_SIGNING_KEY;

  if (process.argv[2] === 'address') {
    if (demo === undefined) throw new Error('no demo signing key: set DEMO_SIGNING_KEY_FILE first');
    say(demo.account.address);
    return;
  }

  const config = loadConfig(process.env, readText);
  const wallets =
    demo === undefined
      ? undefined
      : await demoWallets(demo, config, { isPaused: pauseSwitch(demo, statSync), clock: Date.now, say });
  const server = await startServer(config, wallets);

  say(`x402 server (chain ${config.deployment.chainId}) listening on ${server.url}`);
  say(describeGeo(config.geo));
  say(describeReference(config.reference));
  if (demo === undefined || wallets === undefined) {
    say('no demo signing key: this server holds no key, and quotes answer 503');
  } else {
    for (const line of demoLines(demo)) say(line);
    say(wallets.guard.status().text);
  }

  const stop = () => {
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

try {
  await main();
} catch (error) {
  // One line, and never the library's long message: that one repeats the RPC URL, which can hold an API key.
  const reason =
    error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : 'unknown error';
  console.error(`x402 server: ${reason}`);
  process.exitCode = 1;
}
