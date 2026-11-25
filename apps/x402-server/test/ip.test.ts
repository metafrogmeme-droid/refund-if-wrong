import { describe, expect, it } from 'vitest';
import { parseIp } from '../src/geo/ip.ts';

describe('parseIp', () => {
  it('parses IPv4', () => {
    expect(parseIp('0.0.0.0')).toEqual({ family: 4, value: 0n });
    expect(parseIp('192.0.2.1')).toEqual({ family: 4, value: (192n << 24n) | (2n << 8n) | 1n });
    expect(parseIp('255.255.255.255')).toEqual({ family: 4, value: 0xffff_ffffn });
  });

  it('parses IPv6, compressed or not', () => {
    expect(parseIp('::')).toEqual({ family: 6, value: 0n });
    expect(parseIp('::1')).toEqual({ family: 6, value: 1n });
    expect(parseIp('2001:db8::1')).toEqual({ family: 6, value: (0x2001_0db8n << 96n) | 1n });
    expect(parseIp('2001:0DB8:0000:0000:0000:0000:0000:0001')).toEqual(parseIp('2001:db8::1'));
    expect(parseIp('[2001:db8::1]')).toEqual(parseIp('2001:db8::1'));
    expect(parseIp('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')).toEqual({ family: 6, value: (1n << 128n) - 1n });
  });

  it('treats IPv4-mapped IPv6 (how Node reports IPv4 clients on dual-stack sockets) as IPv4', () => {
    expect(parseIp('::ffff:192.0.2.1')).toEqual(parseIp('192.0.2.1'));
    expect(parseIp('::ffff:c000:201')).toEqual(parseIp('192.0.2.1'));
  });

  it.each([
    '',
    'localhost',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '01.2.3.4',
    '1.2.3.-4',
    ' 1.2.3.4',
    '1:2:3:4:5:6:7:8:9',
    '1::2::3',
    '12345::',
    'g::1',
    'fe80::1%eth0',
    '::ffff:999.1.1.1',
  ])('rejects %j', (text) => {
    expect(parseIp(text)).toBeNull();
  });
});
