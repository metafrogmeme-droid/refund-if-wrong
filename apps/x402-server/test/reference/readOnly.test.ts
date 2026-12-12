// R2: no signing or transaction code path is reachable from the reference module. Base mainnet is read, never written:
// no wallet, no signature, no transaction, no funds (approved by Patrick on 7 Dec 2026, 14:47 CET, read-only).
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DECIMALS_CALL, LATEST_ROUND_DATA_CALL, READ_ONLY_METHODS, rpcCall } from '../../src/reference/chainlink.ts';
import { createReferenceService } from '../../src/reference/service.ts';
import { API, MAPPING, RECORDED_AT, RPC, fakeSources } from '../fixtures/reference.ts';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const MODULE = join(SRC, 'reference');
const MODULE_FILES = readdirSync(MODULE)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => join(MODULE, f));

/** Every module a file's source text names: imports, re-exports, side-effect imports. */
function specifiers(text: string): string[] {
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\w*{}\s,]+?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s+)?from\s+['"]([^'"]+)['"]/g,
  ];
  return patterns.flatMap((p) => [...text.matchAll(p)].map((m) => m[1] ?? ''));
}

/** The files reachable from the entry files through relative imports, and every package any of them names. */
function closure(entries: string[]): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else packages.add(spec);
    }
  }
  return { files, packages };
}

describe('the reference module reaches no signing or transaction code', () => {
  const reach = closure(MODULE_FILES);

  it('is the API reader, the eth_call reader, the cache and the stock list', () => {
    expect([...reach.files].map((f) => f.slice(MODULE.length + 1)).sort()).toEqual([
      'chainlink.ts',
      'coinbase.ts',
      'service.ts',
      'stocks.ts',
    ]);
  });

  it('imports only its own files: no chain library, no wallet, no key loader, no other part of the server', () => {
    expect([...reach.packages]).toEqual([]);
    for (const file of reach.files) expect(file.startsWith(MODULE + sep), file).toBe(true);
  });

  it('loads nothing at run time either: no dynamic import, no require', () => {
    for (const file of reach.files) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
    }
  });

  const NAMES = [
    /eth_send/i,
    /eth_sign/i,
    /personal_sign/i,
    /sign(?:Typed|Message|Transaction)/i,
    /send(?:Raw)?Transaction/i,
    /writeContract/i,
    /walletClient/i,
    /privateKey|mnemonic|seed phrase/i,
    /\bviem\b|\bethers\b|\bweb3\b/i,
    /process\.env/,
  ];

  it('names no way to sign or send, holds no key and reads no setting', () => {
    for (const file of reach.files) {
      const text = readFileSync(file, 'utf8');
      for (const name of NAMES) expect(text, `${file} matches ${name}`).not.toMatch(name);
    }
  });

  it('the server hands it no wallet, signer or key', () => {
    const server = readFileSync(join(SRC, 'server.ts'), 'utf8');
    const args = /createReferenceService\(\{([^}]*)\}\)/.exec(server)?.[1] ?? '';
    expect(args).not.toBe('');
    expect(args).not.toMatch(/wallet|relayer|signer|key|account/i);
  });

  it.each(['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'eth_signTypedData_v4', 'personal_sign'])(
    'its JSON-RPC builder refuses %s before anything is sent',
    (method) => {
      expect(() => rpcCall(0, method, [])).toThrow(/not a read-only method/);
    },
  );

  it('a whole refresh sends GETs to the API and read-only calls to the RPC: no sender, no value, no gas', async () => {
    const src = fakeSources();
    const service = createReferenceService({ stocks: MAPPING, rpcUrl: RPC, fetch: src.fetch, now: () => RECORDED_AT });
    expect((await service.snapshot()).state).toBe('fresh');

    expect(src.sent.length).toBeGreaterThan(0);
    for (const { method, url, body } of src.sent) {
      if (method === 'GET') {
        expect(url.startsWith(`${API}?`) || url.startsWith(`${API}/`), url).toBe(true);
        continue;
      }
      expect(method).toBe('POST');
      expect(url).toBe(RPC);
      const calls = body as { method: string; params: unknown[] }[];
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(READ_ONLY_METHODS).toContain(call.method);
        if (call.method !== 'eth_call') continue;
        const [tx, block] = call.params as [Record<string, unknown>, unknown];
        expect(Object.keys(tx).sort()).toEqual(['data', 'to']);
        expect([DECIMALS_CALL, LATEST_ROUND_DATA_CALL]).toContain(tx.data);
        expect(block).toBe('latest');
      }
    }
  });
});
