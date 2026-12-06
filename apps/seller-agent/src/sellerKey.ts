// The seller key for the agent's live mode (decided 6 Dec 2026): a throwaway Base Sepolia key, the escrow's seller,
// holding test ETH for gas only. It comes from a file outside the repository or from an environment variable, never
// from the repository. Without it the agent runs as a dry run, and only a dry run.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';

/** How the key file is reached. Injected, so tests need no file and no key on disk. */
export interface KeyIo {
  readText(path: string): string;
  /** The file's mode bits (fs.statSync(path).mode). Left out where the system has none (Windows). */
  fileMode?(path: string): number;
  /** The repository's root. A key file inside it is refused, so it cannot be committed by mistake. */
  repoRoot?: string;
}

const KEY = /^(?:0x)?([0-9a-fA-F]{64})$/;
const NOT_REPEATED = 'the value given is not repeated here';

const given = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Reads the key text from the one place it was given in. `name` is the setting to name in an error. */
function keyText(env: Record<string, string | undefined>, io: KeyIo): { text: string; name: string } | undefined {
  const inline = given(env.SELLER_KEY);
  const file = given(env.SELLER_KEY_FILE);
  if (inline !== undefined && file !== undefined) throw new Error('set SELLER_KEY_FILE or SELLER_KEY, not both');
  if (inline !== undefined) return { text: inline, name: 'SELLER_KEY' };
  if (file === undefined) return undefined;

  if (io.repoRoot !== undefined && isInside(io.repoRoot, file)) {
    throw new Error('SELLER_KEY_FILE must name a file outside the repository, so that the key cannot be committed');
  }
  if (io.fileMode !== undefined && (io.fileMode(file) & 0o077) !== 0) {
    throw new Error('SELLER_KEY_FILE can be read by other users of this machine: run chmod 600 on it first');
  }
  return { text: io.readText(file), name: 'the key in SELLER_KEY_FILE' };
}

/**
 * Loads the seller key from SELLER_KEY_FILE or SELLER_KEY. Without either it loads nothing, and the agent stays a dry
 * run. The key lives inside the returned account's closures: no property holds it, so printing the account prints no key.
 */
export function loadSellerKey(env: Record<string, string | undefined>, io: KeyIo): PrivateKeyAccount | undefined {
  const key = keyText(env, io);
  if (key === undefined) return undefined;
  const match = KEY.exec(key.text.trim());
  if (match === null) throw new Error(`${key.name} must be 64 hex digits, with or without 0x (${NOT_REPEATED})`);
  try {
    return privateKeyToAccount(`0x${match[1] ?? ''}`);
  } catch {
    // The library's own error is dropped on purpose: nothing about the value may travel in a message or a cause.
    throw new Error(`${key.name} is not a valid private key (${NOT_REPEATED})`);
  }
}
