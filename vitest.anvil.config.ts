import { defineConfig } from 'vitest/config';

// The Base adapter's tests (unit and anvil integration), the x402 server's paid flow and the seller agent end to end. The anvil tests
// start a local anvil chain and deploy with contracts/script/Deploy.s.sol. Needs Foundry and `forge build` in
// contracts/. Run with `pnpm test:anvil`.
export default defineConfig({
  test: {
    include: [
      'packages/adapter-base/test/**/*.test.ts',
      'apps/x402-server/test/anvil/**/*.test.ts',
      'apps/seller-agent/test/anvil/**/*.test.ts',
    ],
    globalSetup: ['packages/adapter-base/test/anvil/globalSetup.ts'],
    // One chain for all files: time travel and snapshots must not interleave.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 180_000,
    coverage: {
      provider: 'v8',
      include: ['packages/adapter-base/src/**/*.ts'],
      exclude: ['packages/adapter-base/src/abi.ts'],
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: 'coverage/adapter-base',
      thresholds: {
        'packages/adapter-base/src/**': { lines: 90, statements: 90, functions: 90, branches: 80 },
      },
    },
  },
});
