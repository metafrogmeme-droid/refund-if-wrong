import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Modules and globals the chain-agnostic core must never touch: no chain client, no Node I/O, no network.
const CORE_BANNED_IMPORTS = [
  { name: 'viem', message: 'packages/core is chain-agnostic: no chain clients.' },
  { name: 'fs', message: 'packages/core does no I/O.' },
  { name: 'http', message: 'packages/core does no I/O.' },
  { name: 'https', message: 'packages/core does no I/O.' },
  { name: 'net', message: 'packages/core does no I/O.' },
  { name: 'child_process', message: 'packages/core does no I/O.' },
];

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'coverage/**',
      'packages/core/test/vectors/**',
      'contracts/lib/**',
      'contracts/out/**',
      'contracts/cache/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['eslint.config.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    languageOptions: { globals: {} },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: CORE_BANNED_IMPORTS,
          patterns: [{ group: ['node:*', 'viem/*'], message: 'packages/core does no I/O.' }],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'packages/core does no I/O.' },
        { name: 'process', message: 'packages/core does no I/O.' },
        { name: 'Buffer', message: 'Use Uint8Array in packages/core.' },
        { name: 'require', message: 'ES modules only.' },
      ],
    },
  },
  { files: ['**/*.js', '**/*.mjs'], extends: [tseslint.configs.disableTypeChecked] },
);
