import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CORE = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(CORE, 'src');

describe('packages/core stays chain-agnostic and I/O-free', () => {
  it('has exactly one runtime dependency: @noble/hashes', () => {
    const pkg = JSON.parse(readFileSync(join(CORE, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(['@noble/hashes']);
    expect(pkg.peerDependencies).toBeUndefined();
  });

  it('source files import only relative modules and @noble/hashes', () => {
    const files = readdirSync(SRC).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(join(SRC, file), 'utf8');
      const specifiers = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
      for (const spec of specifiers) {
        expect(spec.startsWith('./') || spec.startsWith('@noble/hashes/'), `${file} imports ${spec}`).toBe(true);
      }
      expect(text, `${file} uses fetch`).not.toMatch(/\bfetch\s*\(/);
      expect(text, `${file} uses process`).not.toMatch(/\bprocess\./);
    }
  });
});
