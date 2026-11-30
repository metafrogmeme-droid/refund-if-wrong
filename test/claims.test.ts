import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DISCLAIMER, NO_US_NOTICE } from '../packages/core/src/index.ts';

const root = new URL('..', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

/** Joins markdown blockquote lines and collapses whitespace, so a wrapped quote still compares verbatim. */
const normalise = (text: string) => text.replace(/\n>\s*/g, ' ').replace(/\s+/g, ' ');

describe('honesty and claims rules (CLAUDE_BRIEF.md section 8)', () => {
  it('the DISCLAIMER constant is the brief text, verbatim', () => {
    expect(normalise(read('CLAUDE_BRIEF.md'))).toContain(DISCLAIMER);
  });

  // The submission drafts (video script, X post, form): every file, including any added later.
  const submission = readdirSync(new URL('docs/submission/', root))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/submission/${f}`);

  it('the submission drafts exist', () => {
    expect(submission).toEqual(
      expect.arrayContaining([
        'docs/submission/README.md',
        'docs/submission/video-script.md',
        'docs/submission/x-post.md',
        'docs/submission/form.md',
      ]),
    );
  });

  it.each(['README.md', 'docs/PLAN.md', 'docs/THREAT_MODEL.md', 'docs/DEMO.md', 'apps/web/index.html', ...submission])(
    '%s carries the disclaimer verbatim',
    (path) => {
      expect(normalise(read(path))).toContain(DISCLAIMER);
    },
  );

  it('the web page shell shows the notices even without JavaScript (T3a, T9, DB-IP licence)', () => {
    const shell = normalise(read('apps/web/index.html'));
    expect(shell).toContain(NO_US_NOTICE);
    expect(shell).toContain('MOCK FEED');
    expect(shell).toContain('IP geolocation by DB-IP');
  });

  // Files where marketing-style claims could appear: docs, the page shell, every web source file and every
  // submission draft.
  const webSources = readdirSync(new URL('apps/web/src/', root)).map((f) => `apps/web/src/${f}`);
  const SCANNED = ['README.md', 'docs/DEMO.md', 'apps/web/index.html', ...webSources, ...submission];
  const BANNED = [
    /guarantee/i,
    /profitable/i,
    /accurate/i,
    /hit[\s-]?rate/i,
    /wallet firewall/i,
    // Official Rules section 6: no claimed relationship with, or endorsement by, Base, Coinbase, a Partner, an
    // issuer or a public company.
    /endorsed by/i,
    /backed by (?:base|coinbase)/i,
    /partner(?:ed|ship)? with (?:base|coinbase)/i,
    /official (?:base|coinbase)/i,
  ];
  // Negated uses that state the rules themselves are allowed.
  const ALLOWED = [
    /not a wallet firewall/gi,
    /no (?:performance or )?hit[\s-]?rate claims/gi,
    /not (?:affiliated with or )?endorsed by/gi,
  ];

  it.each(SCANNED)('%s makes no banned claims', (path) => {
    let text = read(path);
    for (const allowed of ALLOWED) text = text.replace(allowed, '');
    for (const banned of BANNED) expect(text, `${path} matches ${banned}`).not.toMatch(banned);
  });

  it.each([
    'Our agent is profitable and the refund is guaranteed.',
    'Endorsed by Base.',
    'Built in partnership with Coinbase.',
  ])('the banned-phrase check catches a claim: %s', (claim) => {
    let text = claim;
    for (const allowed of ALLOWED) text = text.replace(allowed, '');
    expect(BANNED.some((b) => b.test(text))).toBe(true);
  });

  it('the banned-phrase check allows the negated statement', () => {
    let text = 'Not affiliated with or endorsed by Base or Coinbase.';
    for (const allowed of ALLOWED) text = text.replace(allowed, '');
    expect(BANNED.some((b) => b.test(text))).toBe(false);
  });
});
