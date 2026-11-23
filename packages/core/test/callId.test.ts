import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deriveCallId } from '../src/index.ts';
import { CALLID_VECTORS_PATH, callIdVectorsFile, type CallIdVector } from './gen-vectors.ts';

describe('deriveCallId', () => {
  const file = readFileSync(CALLID_VECTORS_PATH, 'utf8');
  const vectors = (JSON.parse(file) as { vectors: CallIdVector[] }).vectors;

  it('committed vector file is up to date with the generator', () => {
    expect(file).toBe(callIdVectorsFile());
  });

  it.each(vectors.map((v) => [v.name, v] as const))('matches known-answer vector %s', (_name, v) => {
    expect(deriveCallId({ chainId: BigInt(v.chainId), escrow: v.escrow, buyer: v.buyer, quoteId: v.quoteId })).toBe(
      v.callId,
    );
  });

  it('binds the buyer: another buyer with the same quote gets another id', () => {
    const v = vectors[0];
    if (!v) throw new Error('no vectors');
    const other = deriveCallId({
      chainId: BigInt(v.chainId),
      escrow: v.escrow,
      buyer: `0x${'11'.repeat(20)}`,
      quoteId: v.quoteId,
    });
    expect(other).not.toBe(v.callId);
  });

  it('rejects malformed input', () => {
    expect(() =>
      deriveCallId({ chainId: 1n, escrow: '0x12', buyer: `0x${'11'.repeat(20)}`, quoteId: `0x${'00'.repeat(32)}` }),
    ).toThrow(/escrow/);
    expect(() =>
      deriveCallId({ chainId: 1n, escrow: `0x${'11'.repeat(20)}`, buyer: `0x${'11'.repeat(20)}`, quoteId: '0x00' }),
    ).toThrow(/quoteId/);
  });
});
