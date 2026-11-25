import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Hex, type Opening, UP, encodeOpening } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { OpeningExistsError, createFileOpeningStore } from '../src/store.ts';

const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const opening: Opening = {
  chainId: 84532n,
  contract: '0x00000000000000000000000000000000000000e5',
  publisher: '0x00000000000000000000000000000000000000aa',
  callId: CALL_ID,
  feed: '0x00000000000000000000000000000000000000fe',
  direction: UP,
  salt: `0x${'5a'.repeat(32)}`,
};

const tempDir = () => join(mkdtempSync(join(tmpdir(), 'riw-store-')), 'openings');

describe('createFileOpeningStore', () => {
  it('saves an opening as its own private file and loads it back', async () => {
    const dir = tempDir();
    const store = createFileOpeningStore(dir);
    await store.save('eip155:84532', opening);
    expect(await store.load(CALL_ID)).toEqual({ chain: 'eip155:84532', opening });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const file = join(dir, `${CALL_ID}.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe(encodeOpening('eip155:84532', opening));
    expect(readdirSync(dir)).toEqual([`${CALL_ID}.json`]); // no temp files left behind
  });

  it('never overwrites an opening (a second salt for the same call would be lost or mixed up)', async () => {
    const store = createFileOpeningStore(tempDir());
    await store.save('eip155:84532', opening);
    await expect(store.save('eip155:84532', { ...opening, salt: `0x${'11'.repeat(32)}` })).rejects.toThrow(
      OpeningExistsError,
    );
    expect((await store.load(CALL_ID))?.opening.salt).toBe(opening.salt);
  });

  it('returns null for a call it has no opening for', async () => {
    expect(await createFileOpeningStore(tempDir()).load(CALL_ID)).toBeNull();
  });

  it('accepts call ids in any case and stores them lower-cased', async () => {
    const store = createFileOpeningStore(tempDir());
    await store.save('eip155:84532', opening);
    expect(await store.load(`0x${'AB'.repeat(32)}`)).not.toBeNull();
  });

  it('refuses a file whose content is for another call', async () => {
    const dir = tempDir();
    const store = createFileOpeningStore(dir);
    await store.save('eip155:84532', opening);
    const other: Hex = `0x${'cd'.repeat(32)}`;
    writeFileSync(join(dir, `${other}.json`), encodeOpening('eip155:84532', opening), { mode: 0o600 });
    await expect(store.load(other)).rejects.toThrow(/another call/);
  });

  it('only takes 32-byte call ids, so a call id can never escape the directory', async () => {
    const store = createFileOpeningStore(tempDir());
    await expect(store.load('../../etc/passwd' as Hex)).rejects.toThrow(/callId/);
    await expect(store.save('eip155:84532', { ...opening, callId: '0x1234' })).rejects.toThrow(/callId/);
  });
});
