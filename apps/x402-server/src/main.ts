// Entry point: `pnpm --filter @riw/x402-server start` with the settings in environment variables (see the README).
// Testnet or local only. It reads no key and logs no request or address.
import { readFileSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { startServer } from './server.ts';

const config = loadConfig(process.env, (path) => readFileSync(path, 'utf8'));
const server = await startServer(config);
console.log(`x402 server (chain ${config.deployment.chainId}) listening on ${server.url}`);

const stop = () => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
