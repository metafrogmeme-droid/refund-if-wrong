import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    // The anvil integration tests need Foundry; they run with vitest.anvil.config.ts (pnpm test:anvil).
    exclude: ['**/node_modules/**', 'packages/*/test/anvil/**', 'apps/*/test/anvil/**'],
    coverage: {
      provider: 'v8',
      include: [
        'packages/core/src/**/*.ts',
        'apps/x402-server/src/**/*.ts',
        'apps/seller-agent/src/**/*.ts',
        'apps/web/src/**/*.ts',
      ],
      // Entry points only wire tested code to the process or the page (startServer, runCli, createFlow).
      exclude: ['apps/x402-server/src/main.ts', 'apps/seller-agent/src/bin.ts', 'apps/web/src/main.ts'],
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        // Brief section 7: the core must keep at least 90% line coverage; CI fails below it.
        'packages/core/src/**': { lines: 90, statements: 90, functions: 90, branches: 85 },
        // docs/PLAN.md section 12: the x402 server must keep at least 80% line coverage.
        'apps/x402-server/src/**': { lines: 80, statements: 80, functions: 80, branches: 75 },
        // The seller agent holds openings (salts): it gets the same bar as the server.
        'apps/seller-agent/src/**': { lines: 80, statements: 80, functions: 80, branches: 75 },
        // The buyer page: what it shows (notices, escaping) and what it lets the wallet sign.
        'apps/web/src/**': { lines: 80, statements: 80, functions: 80, branches: 75 },
      },
    },
  },
});
