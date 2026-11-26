// Checks on the submission drafts in docs/submission: the X post must be postable as written, and every draft must
// stay within the brief (section 8) and the Quest's Official Rules (sections 5 and 6). Nothing here posts anything.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DISCLAIMER } from '../packages/core/src/index.ts';

const root = new URL('..', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ');

const LINK = /https?:\/\/\S+/g;
const VIDEO_LINK = /https:\/\/www\.loom\.com\/share\/\S+/;

/**
 * X's weighted post length (twitter-text v3 rules): every link counts 23; a code point in the light ranges counts 1,
 * any other (CJK, emoji and so on) counts 2.
 */
function xLength(text: string): number {
  let length = (text.match(LINK)?.length ?? 0) * 23;
  for (const char of text.replace(LINK, '')) {
    const cp = char.codePointAt(0) ?? 0;
    const light = cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247);
    length += light ? 1 : 2;
  }
  return length;
}

interface Post {
  kind: 'standard' | 'long';
  text: string;
}

/** The post drafts are the fenced blocks tagged `text standard` or `text long`. */
function posts(markdown: string): Post[] {
  return [...markdown.matchAll(/^```text (standard|long)\n([\s\S]*?)\n```$/gm)].map((m) => ({
    kind: m[1] === 'long' ? 'long' : 'standard',
    text: m[2] ?? '',
  }));
}

describe('xLength', () => {
  it.each([
    ['a'.repeat(280), 280],
    ['see https://example.com/a/very/long/path/that/x/shortens', 4 + 23],
    ['日本', 4],
    ['a–b', 3],
  ])('counts %j as %i', (text, expected) => {
    expect(xLength(text)).toBe(expected);
  });
});

describe('docs/submission/x-post.md', () => {
  const drafts = posts(read('docs/submission/x-post.md'));

  it('offers a standard post and a long post', () => {
    expect(drafts.map((p) => p.kind).sort()).toEqual(['long', 'standard']);
  });

  it.each(drafts.map((p) => [p.kind, p] as const))(
    'the %s post carries the disclaimer verbatim, tags @buildonbase and links the video',
    (_kind, post) => {
      expect(squash(post.text)).toContain(DISCLAIMER);
      expect(post.text).toContain('@buildonbase');
      expect(post.text).toMatch(VIDEO_LINK);
    },
  );

  it('the standard post fits X’s 280-character limit', () => {
    for (const post of drafts.filter((p) => p.kind === 'standard')) {
      expect(xLength(post.text)).toBeLessThanOrEqual(280);
    }
  });

  it('the long post fits X’s long-post limit and says how the refund works and where prices come from', () => {
    for (const post of drafts.filter((p) => p.kind === 'long')) {
      expect(xLength(post.text)).toBeLessThanOrEqual(25_000);
      expect(post.text).toContain('Refund rule enforced by the escrow contract on testnet');
      expect(post.text).toMatch(/mock feed/i);
      expect(post.text).toMatch(/synthetic prices/i);
    }
  });
});

describe('docs/submission/video-script.md', () => {
  const script = read('docs/submission/video-script.md');

  it('shows the disclaimer on an opening card and a closing card, besides the file header', () => {
    const count = squash(script).split(DISCLAIMER).length - 1;
    expect(count).toBeGreaterThanOrEqual(3);
  });

  it('shows the MOCK FEED label and says the refund rule the brief way', () => {
    expect(script).toContain('MOCK FEED');
    expect(script).toContain('refund rule enforced by the escrow contract on testnet');
  });

  it('the narration fits in three minutes at 150 words a minute', () => {
    const said = [...script.matchAll(/^\*\*Say:\*\* (.+)$/gm)].map((m) => m[1] ?? '');
    expect(said.length).toBeGreaterThan(5);
    const words = said.join(' ').split(/\s+/).filter(Boolean).length;
    expect(words).toBeLessThanOrEqual(450);
  });
});

describe('docs/submission/form.md', () => {
  const form = read('docs/submission/form.md');

  it('names the track and says what was built during the Quest Period (Official Rules section 6)', () => {
    expect(form).toContain('Agentic Stock Finance');
    expect(form).toMatch(/^## What was built during the Quest Period/m);
  });
});

describe('every submission draft', () => {
  const files = readdirSync(new URL('docs/submission/', root))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/submission/${f}`);

  it.each(files)('%s holds no email address and no 32-byte hex value (no personal details, keys or hashes)', (path) => {
    const text = read(path);
    expect(text).not.toMatch(/[\w.%+-]+@[\w-]+\.[a-z]{2,}/i);
    expect(text).not.toMatch(/0x[0-9a-f]{64}/i);
  });

  it.each(files)('%s says it is a draft and that nothing has been posted or submitted', (path) => {
    expect(read(path)).toMatch(/\*\*Drafts? only\./);
  });
});
