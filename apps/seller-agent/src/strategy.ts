import { type CallPlaintext, DOWN, type Hex, UP } from '@riw/core';

/** Picks the call (feed and direction) for a paid call. The result stays private until reveal. */
export type Strategy = (input: { callId: Hex; feeds: readonly Hex[] }) => CallPlaintext;

function cryptoByte(): number {
  const byte = new Uint8Array(1);
  globalThis.crypto.getRandomValues(byte);
  return byte[0] ?? 0;
}

/**
 * DEMO ONLY. The first configured (mock) feed and a direction from the platform CSPRNG: a coin flip. This makes demo
 * outputs, not signals, forecasts or advice; nothing here looks at prices or trades.
 */
export function demoStrategy(randomByte: () => number = cryptoByte): Strategy {
  return ({ feeds }) => {
    const feed = feeds[0];
    if (feed === undefined) throw new Error('demo strategy: no feed configured');
    return { feed, direction: (randomByte() & 1) === 0 ? UP : DOWN };
  };
}

/** Always the given call (the operator chose it, e.g. for a scripted demo). */
export function fixedStrategy(call: CallPlaintext): Strategy {
  return () => call;
}
