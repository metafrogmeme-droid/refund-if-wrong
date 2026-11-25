/** An IP address as a number. IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are returned as IPv4. */
export interface ParsedIp {
  family: 4 | 6;
  value: bigint;
}

const OCTET = /^(?:0|[1-9]\d{0,2})$/;
const HEXTET = /^[0-9a-fA-F]{1,4}$/;
const MAPPED_PREFIX = 0xffffn << 32n;

function parseIpv4(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!OCTET.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseHextets(text: string): bigint[] | null {
  if (text === '') return [];
  const out: bigint[] = [];
  for (const part of text.split(':')) {
    if (!HEXTET.test(part)) return null;
    out.push(BigInt(`0x${part}`));
  }
  return out;
}

function parseIpv6(input: string): bigint | null {
  let text = input;
  // An embedded IPv4 tail (e.g. ::ffff:192.0.2.1) stands for the last two hextets.
  let tail: bigint[] = [];
  const lastColon = text.lastIndexOf(':');
  if (text.includes('.', lastColon)) {
    const v4 = parseIpv4(text.slice(lastColon + 1));
    if (v4 === null) return null;
    tail = [v4 >> 16n, v4 & 0xffffn];
    text = text.slice(0, lastColon + 1);
    if (text.endsWith(':') && !text.endsWith('::')) text = text.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = parseHextets(halves[0] ?? '');
  const rest = halves.length === 2 ? parseHextets(halves[1] ?? '') : [];
  if (head === null || rest === null) return null;
  const given = head.length + rest.length + tail.length;
  if (halves.length === 1 ? given !== 8 : given > 7) return null;
  const words = [...head, ...Array<bigint>(8 - given).fill(0n), ...rest, ...tail];
  return words.reduce((acc, w) => (acc << 16n) | w, 0n);
}

/** Parses a textual IPv4 or IPv6 address (optionally in brackets). Zone ids and anything malformed give null. */
export function parseIp(input: string): ParsedIp | null {
  const text = input.startsWith('[') && input.endsWith(']') ? input.slice(1, -1) : input;
  if (text.includes(':')) {
    const v6 = parseIpv6(text);
    if (v6 === null) return null;
    if (v6 >> 32n === MAPPED_PREFIX >> 32n) return { family: 4, value: v6 & 0xffff_ffffn };
    return { family: 6, value: v6 };
  }
  const v4 = parseIpv4(text);
  return v4 === null ? null : { family: 4, value: v4 };
}
