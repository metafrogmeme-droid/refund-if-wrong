// The seller key for the agent's live mode (decided 6 Dec 2026): a key file only (decided 7 Dec 2026), outside the
// repository and readable by its owner only, and from nowhere else; the variable SELLER_KEY is refused. Every key in
// these tests is generated when the test runs and thrown away with it: no key is written in this repository.
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it, vi } from 'vitest';
import { type KeyIo, loadSellerKey } from '../src/sellerKey.ts';

const KEY = generatePrivateKey();
const KEY_HEX = KEY.slice(2);
const ADDRESS = privateKeyToAccount(KEY).address;
const KEY_FILE = '/home/operator/riw-keys/seller.key';

function io(files: Record<string, string> = {}, extra: Partial<KeyIo> = {}): KeyIo {
  return {
    readText: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    ...extra,
  };
}

/** The error a refused setting gives. */
function refusal(env: Record<string, string>, keyIo: KeyIo = io()): Error {
  try {
    loadSellerKey(env, keyIo);
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected a refusal');
}

describe('loadSellerKey: no key', () => {
  it('loads nothing unless a key is configured', () => {
    expect(loadSellerKey({}, io())).toBeUndefined();
    expect(loadSellerKey({ SELLER_KEY: '', SELLER_KEY_FILE: '' }, io())).toBeUndefined();
    expect(loadSellerKey({ DEMO_SIGNING_KEY: KEY }, io())).toBeUndefined();
  });
});

describe('loadSellerKey: the key', () => {
  it.each([
    ['as written by the generator', KEY],
    ['without 0x', KEY_HEX],
    ['in upper case', `0x${KEY_HEX.toUpperCase()}`],
    ['with spaces and a line break around it', `  ${KEY}\n`],
  ])('reads it from the key file that SELLER_KEY_FILE names (%s)', (_name, value) => {
    expect(loadSellerKey({ SELLER_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: value }))?.address).toBe(ADDRESS);
  });

  it('reads it from the file that SELLER_KEY_FILE names', () => {
    expect(loadSellerKey({ SELLER_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: `${KEY_HEX}\n` }))?.address).toBe(ADDRESS);
  });

  it.each([
    ['a valid key', KEY],
    ['a valid key without 0x', KEY_HEX],
    ['a valid key in upper case', `0x${KEY_HEX.toUpperCase()}`],
    ['a malformed key', KEY.slice(0, -1)],
  ])(
    'refuses the variable SELLER_KEY (%s): the key comes from a key file only, and the value is not repeated',
    (_name, value) => {
      const error = refusal({ SELLER_KEY: value });
      expect(error.message).toMatch(/^SELLER_KEY is not read: the seller key comes from a key file only/);
      expect(error.message).toMatch(/SELLER_KEY_FILE/);
      expect(error.message.toLowerCase()).not.toContain(KEY_HEX.slice(0, 12).toLowerCase());
      expect(error.cause).toBeUndefined();
    },
  );

  it('refuses SELLER_KEY next to a key file too, before the file is read', () => {
    const keyIo = io({ [KEY_FILE]: KEY });
    const readText = vi.spyOn(keyIo, 'readText');
    expect(refusal({ SELLER_KEY: KEY, SELLER_KEY_FILE: KEY_FILE }, keyIo).message).toMatch(/^SELLER_KEY is not read/);
    expect(readText).not.toHaveBeenCalled();
  });

  it.each([
    ['one digit short', KEY.slice(0, -1)],
    ['one digit long', `${KEY}0`],
    ['with a digit that is not hex', `${KEY.slice(0, -1)}g`],
    ['two keys', `${KEY} ${KEY}`],
    ['an empty 0x', '0x'],
    ['zero, which is no key', '00'.repeat(32)],
    ['above the curve order, which is no key', 'ff'.repeat(32)],
  ])('refuses a malformed key (%s), and does not repeat it', (_name, value) => {
    // What must not come back in the message: the start of what was given (or of the real key, for short values).
    const given = value.trim().replace(/^0x/, '');
    const needle = given.length >= 12 ? given.slice(0, 12) : KEY_HEX.slice(0, 12);
    const inFile = refusal({ SELLER_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: value }));
    const inVariable = refusal({ SELLER_KEY: value });
    expect(inFile.message).toMatch(/64 hex digits|not a valid/);
    expect(inVariable.message).toMatch(/^SELLER_KEY is not read/);
    for (const error of [inFile, inVariable]) {
      expect(error.message).toMatch(/SELLER_KEY/);
      expect(error.message).not.toContain(needle);
      expect(error.message).not.toContain(KEY_HEX.slice(0, 12));
      expect(error.cause).toBeUndefined();
    }
  });

  it('reports a key file that cannot be read', () => {
    expect(refusal({ SELLER_KEY_FILE: '/home/operator/missing.key' }).message).toMatch(/ENOENT/);
  });

  it('keeps the key inside the account: nothing that could be printed holds it', () => {
    const account = loadSellerKey({ SELLER_KEY_FILE: KEY_FILE }, io({ [KEY_FILE]: KEY }));
    expect(inspect(account, { depth: 10, showHidden: true })).not.toContain(KEY_HEX);
    expect(JSON.stringify(account)).not.toContain(KEY_HEX);
  });
});

describe('loadSellerKey: the key file', () => {
  const fromFile = (path: string, extra: Partial<KeyIo>) =>
    loadSellerKey({ SELLER_KEY_FILE: path }, io({ [path]: KEY }, extra));

  it.each([0o644, 0o640, 0o604, 0o660, 0o666, 0o100644])('refuses a file others can read (mode %o)', (mode) => {
    expect(() => fromFile(KEY_FILE, { fileMode: () => mode })).toThrow(/chmod 600/);
  });

  it.each([0o600, 0o400, 0o100600])('accepts a file only its owner can read (mode %o)', (mode) => {
    expect(fromFile(KEY_FILE, { fileMode: () => mode })?.address).toBe(ADDRESS);
  });

  it('does not check the mode where the system has none', () => {
    expect(fromFile(KEY_FILE, {})?.address).toBe(ADDRESS);
  });

  it.each(['/work/repo/seller.key', '/work/repo/apps/seller-agent/seller.key', '/work/elsewhere/../repo/keys/s.key'])(
    'refuses a file inside the repository (%s), so it cannot be committed by mistake',
    (path) => {
      expect(() => fromFile(path, { repoRoot: '/work/repo' })).toThrow(/outside the repository/);
    },
  );

  it('refuses a relative path that lands inside the repository', () => {
    expect(() => fromFile('seller.key', { repoRoot: process.cwd() })).toThrow(/outside the repository/);
  });

  it.each([KEY_FILE, '/work/repo-keys/seller.key', '/work/seller.key'])('accepts a file outside it (%s)', (path) => {
    expect(fromFile(path, { repoRoot: '/work/repo' })?.address).toBe(ADDRESS);
  });

  it('the repository ignores key files and env files, should one land in it anyway', () => {
    const ignored = readFileSync(new URL('../../../.gitignore', import.meta.url), 'utf8').split('\n');
    for (const pattern of ['*.key', 'keys/', '.env', '.env.*', '.seller/']) expect(ignored).toContain(pattern);
  });
});
