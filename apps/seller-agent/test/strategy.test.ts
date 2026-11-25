import { DOWN, type Hex, UP } from '@riw/core';
import { describe, expect, it } from 'vitest';
import { demoStrategy, fixedStrategy } from '../src/strategy.ts';

const CALL_ID: Hex = `0x${'ab'.repeat(32)}`;
const SECOND_FEED: Hex = '0x00000000000000000000000000000000000000f2';
const FEEDS: Hex[] = ['0x00000000000000000000000000000000000000f1', SECOND_FEED];

describe('demoStrategy (demo output only: the first feed and a direction from the CSPRNG)', () => {
  it('takes the direction from the lowest bit of a random byte', () => {
    expect(demoStrategy(() => 0)({ callId: CALL_ID, feeds: FEEDS })).toEqual({ feed: FEEDS[0], direction: UP });
    expect(demoStrategy(() => 1)({ callId: CALL_ID, feeds: FEEDS })).toEqual({ feed: FEEDS[0], direction: DOWN });
    expect(demoStrategy(() => 254)({ callId: CALL_ID, feeds: FEEDS })).toEqual({ feed: FEEDS[0], direction: UP });
  });

  it('uses the platform CSPRNG by default and gives both directions', () => {
    const seen = new Set(Array.from({ length: 64 }, () => demoStrategy()({ callId: CALL_ID, feeds: FEEDS }).direction));
    expect(seen).toEqual(new Set([UP, DOWN]));
  });

  it('needs at least one feed', () => {
    expect(() => demoStrategy(() => 0)({ callId: CALL_ID, feeds: [] })).toThrow(/feed/);
  });
});

describe('fixedStrategy', () => {
  it('always returns the given call', () => {
    const call = { feed: SECOND_FEED, direction: DOWN } as const;
    expect(fixedStrategy(call)({ callId: CALL_ID, feeds: FEEDS })).toEqual(call);
  });
});
