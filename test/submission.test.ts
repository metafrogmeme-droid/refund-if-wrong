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
  // Patrick chose Version A, the standard post with the Loom link, on 26 Nov 2026.
  const post = drafts[0];

  it('holds exactly one post: the standard one (Version A)', () => {
    expect(drafts.map((p) => p.kind)).toEqual(['standard']);
  });

  it('carries the disclaimer verbatim and tags @buildonbase', () => {
    expect(squash(post?.text ?? '')).toContain(DISCLAIMER);
    expect(post?.text).toContain('@buildonbase');
  });

  it('links the video on Loom, and nothing else', () => {
    expect(post?.text).toMatch(VIDEO_LINK);
    expect(post?.text.match(LINK)).toHaveLength(1);
  });

  it('fits X’s 280-character limit, with the link counted as 23', () => {
    expect(xLength(post?.text ?? 'x'.repeat(281))).toBeLessThanOrEqual(280);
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

  // The repo is private (it was public at creation on 22 Nov 2026). Making it public needs Patrick's yes (brief
  // section 10), so no draft may say it is public.
  const PUBLIC_REPO = [/\bis public\b/i, /\breports?\b[^.\n]*\bas public\b/i];

  it.each(files)('%s does not say the repo is public', (path) => {
    const text = read(path);
    for (const pattern of PUBLIC_REPO) expect(text).not.toMatch(pattern);
  });

  it('the public-repo check catches both wordings, and allows saying what making it public needs', () => {
    for (const claim of ['The repo is public.', 'GitHub reports the repo as public.']) {
      expect(PUBLIC_REPO.some((p) => p.test(claim))).toBe(true);
    }
    expect(PUBLIC_REPO.some((p) => p.test('Linking it means making it public, which needs a yes.'))).toBe(false);
  });
});
