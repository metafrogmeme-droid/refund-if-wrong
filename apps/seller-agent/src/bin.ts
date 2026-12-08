// Entry point: `pnpm --filter @riw/seller-agent agent <command> <callId>` (see the README). A dry run unless --live is
// given. Live mode runs on Base Sepolia (84532) only, with the seller key from the key file SELLER_KEY_FILE.
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultCliDeps, runCli } from './cli.ts';

// The settings are read from this copy. SELLER_KEY is refused (the key comes from a key file only), and it is taken
// out of the process's own environment all the same, so that nothing started from this process inherits it.
const env = { ...process.env };
delete process.env.SELLER_KEY;

process.exitCode = await runCli(
  process.argv.slice(2),
  env,
  {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  },
  {
    ...defaultCliDeps,
    repoRoot: fileURLToPath(new URL('../../..', import.meta.url)),
    // Windows has no owner-only mode bits to check.
    ...(process.platform === 'win32' ? {} : { fileMode: (path: string) => statSync(path).mode }),
  },
);
