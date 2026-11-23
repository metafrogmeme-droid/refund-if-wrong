import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  equalBytes,
  hexToBytes,
  idWord,
  isHex,
  requireAddress,
  requireBytes32,
  requireId,
  uintWord,
} from '../src/index.ts';

describe('bytes helpers', () => {
  it('validates hex', () => {
    expect(isHex('0x')).toBe(true);
    expect(isHex('0xabCD')).toBe(true);
    expect(isHex('0xabc')).toBe(false);
    expect(isHex('abcd')).toBe(false);
    expect(isHex(12)).toBe(false);
    expect(() => hexToBytes('0xabc')).toThrow(/even/);
    expect(bytesToHex(hexToBytes('0x00FF10'))).toBe('0x00ff10');
  });

  it('normalises and checks addresses, 32-byte values and ids', () => {
    const addr = `0x${'Ab'.repeat(20)}`;
    expect(requireAddress(addr, 'a')).toBe(addr.toLowerCase());
    expect(() => requireAddress(`0x${'ab'.repeat(19)}`, 'a')).toThrow(/address/);
    expect(requireBytes32(`0x${'CD'.repeat(32)}`, 'b')).toBe(`0x${'cd'.repeat(32)}`);
    expect(() => requireBytes32(`0x${'cd'.repeat(31)}`, 'b')).toThrow(/32 bytes/);
    expect(() => requireBytes32(undefined, 'b')).toThrow(/32 bytes/);
    expect(requireId(addr, 'i')).toBe(addr.toLowerCase());
    expect(requireId(`0x${'01'.repeat(32)}`, 'i')).toBe(`0x${'01'.repeat(32)}`);
    expect(() => requireId(`0x${'01'.repeat(31)}`, 'i')).toThrow(/20-byte address or a 32-byte id/);
  });

  it('writes ABI words like abi.encode', () => {
    expect(bytesToHex(uintWord(0n, 'x'))).toBe(`0x${'00'.repeat(32)}`);
    expect(bytesToHex(uintWord(84532n, 'x'))).toBe(`0x${'00'.repeat(29)}014a34`);
    expect(bytesToHex(uintWord((1n << 256n) - 1n, 'x'))).toBe(`0x${'ff'.repeat(32)}`);
    expect(() => uintWord(1n << 256n, 'x')).toThrow(/uint256/);
    expect(() => uintWord(-1n, 'x')).toThrow(/uint256/);
    expect(bytesToHex(idWord(`0x${'ab'.repeat(20)}`, 'id'))).toBe(`0x${'00'.repeat(12)}${'ab'.repeat(20)}`);
    expect(bytesToHex(idWord(`0x${'ab'.repeat(32)}`, 'id'))).toBe(`0x${'ab'.repeat(32)}`);
  });

  it('compares byte strings', () => {
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(equalBytes(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
