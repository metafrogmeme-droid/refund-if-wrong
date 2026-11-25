import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'test/**/*.test.ts'],
    // The anvil integration tests need Foundry; they run with vitest.anvil.config.ts (pnpm test:anvil).
    exclude: ['**/node_modules/**', 'packages/*/test/anvil/**'],
    coverage: {
      provider: 'v8',
      include: ['packages/core/src/**/*.ts'],
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        // Brief section 7: the core must keep at least 90% line coverage; CI fails below it.
        'packages/core/src/**': { lines: 90, statements: 90, functions: 90, branches: 85 },
      },
    },
  },
});
