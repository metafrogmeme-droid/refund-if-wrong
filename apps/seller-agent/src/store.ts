import { randomBytes } from 'node:crypto';
import { chmod, link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type ChainRef, type Hex, type Opening, decodeOpening, encodeOpening, requireBytes32 } from '@riw/core';

export interface StoredOpening {
  chain: ChainRef;
  opening: Opening;
}

/**
 * Where the seller keeps each call's opening (feed, direction, salt) until reveal. The salt exists nowhere else:
 * lose it and the call cannot be revealed (the buyer is then refunded after revealBy).
 */
export interface OpeningStore {
  readonly dir: string;
  /** Saves an opening. Never overwrites one: a call has exactly one salt. */
  save(chain: ChainRef, opening: Opening): Promise<void>;
  load(callId: Hex): Promise<StoredOpening | null>;
}

export class OpeningExistsError extends Error {
  override readonly name = 'OpeningExistsError';
  readonly callId: Hex;
  constructor(callId: Hex) {
    super(`an opening for call ${callId} already exists; it is never overwritten`);
    this.callId = callId;
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/**
 * A directory of opening files (seal format v1 opening JSON from packages/core), one per call. The directory is 0700
 * and every file 0600; writes go to a temp file first and are linked into place, so a file is either complete or
 * absent, and an existing opening can never be replaced. The default location (.seller/) is gitignored.
 */
export function createFileOpeningStore(dir: string): OpeningStore {
  // requireBytes32 only lets 0x + 64 hex digits through, so a call id can never point outside the directory.
  const fileOf = (callId: Hex) => join(dir, `${requireBytes32(callId, 'callId')}.json`);

  return {
    dir,

    async save(chain, opening) {
      const file = fileOf(opening.callId);
      const text = encodeOpening(chain, opening);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      const tmp = join(dir, `.${randomBytes(8).toString('hex')}.tmp`);
      await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      try {
        await chmod(tmp, 0o600);
        await link(tmp, file); // atomic, and fails if the opening already exists
      } catch (error) {
        if (errorCode(error) === 'EEXIST') throw new OpeningExistsError(opening.callId);
        throw error;
      } finally {
        await unlink(tmp);
      }
    },

    async load(callId) {
      const file = fileOf(callId);
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return null;
        throw error;
      }
      const stored = decodeOpening(text);
      if (stored.opening.callId !== requireBytes32(callId, 'callId')) {
        throw new Error(`opening file ${file} is for another call`);
      }
      return stored;
    },
  };
}
