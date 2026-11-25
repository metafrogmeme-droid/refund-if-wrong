import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ABI_PATH, abiFileContent } from '../gen-abi.ts';

describe('src/abi.ts', () => {
  it('matches the current Foundry build (regenerate with `pnpm --filter @riw/adapter-base abi`)', () => {
    expect(readFileSync(ABI_PATH, 'utf8')).toBe(abiFileContent());
  });
});
