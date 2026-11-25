// Entry point: `pnpm --filter @riw/seller-agent agent <command> <callId>` (see the README). Dry run only for now.
import { runCli } from './cli.ts';

process.exitCode = await runCli(process.argv.slice(2), process.env, {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});
