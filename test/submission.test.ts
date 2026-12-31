// Checks on the submission drafts in docs/submission: the X post must be postable as written, and every draft must
// stay within the brief (section 8) and the Quest's Official Rules (sections 5 and 6). Nothing here posts anything.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DISCLAIMER, STOCK_SYMBOLS } from '../packages/core/src/index.ts';

const root = new URL('..', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ');

const LINK = /https?:\/\/\S+/g;
const VIDEO_LINK = /https:\/\/www\.loom\.com\/share\/\S+/;

/**
 * Token wording the drafts leave out (decided on 6 Dec 2026): no token of the team's is named, and no token launch is
 * mentioned. The first entry is the team's token, which no document names. The one token answer the form gives, and
 * only if it asks, is "No token." (decided on 7 Dec 2026).
 */
const TOKEN_MENTIONS = [
  /\$RCLAW\b|\bRCLAW\b/i,
  /\blaunch(?:ed|es|ing)? (?:a |an |the |its |our |their |the team's )?tokens?\b/i,
  /\btokens? (?:launch|sale|holders?)\b/i,
  /\bminted\b/i,
  /\b(?:our|the team's|the project's) tokens?\b/i,
  /\bhas no token\b/i,
];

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

  it('states its own length, and the stated length is the real one', () => {
    const stated = /Today it is (\d+)\./.exec(read('docs/submission/x-post.md'))?.[1];
    expect(stated).toBeDefined();
    expect(Number(stated)).toBe(xLength(post?.text ?? ''));
  });

  it('tags @buildonbase and nobody else, and carries no hashtag and no cashtag (no token is promoted)', () => {
    const text = post?.text ?? '';
    expect(text.match(/@\w+/g)).toEqual(['@buildonbase']);
    expect(text).not.toMatch(/#\w/);
    expect(text).not.toMatch(/\$[A-Za-z]/);
  });

  it('is three lines: what it is, the video, the disclaimer', () => {
    const lines = (post?.text ?? '').split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(VIDEO_LINK);
    expect(lines[2]).toBe(DISCLAIMER);
  });

  it('says when it has to be out: the form needs its link before the deadline', () => {
    expect(squash(read('docs/submission/x-post.md'))).toContain(DEADLINE_TEXT);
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
  const text = squash(form);

  it('names the track and says what was built during the Quest Period (Official Rules section 6)', () => {
    expect(form).toContain('Agentic Stock Finance');
    expect(form).toMatch(/^## What was built during the Quest Period/m);
  });

  it('says when the repository started and that all of it falls inside the Quest Period', () => {
    const built = squash(form.split(/^## What was built during the Quest Period.*$/m)[1]?.split(/^## /m)[0] ?? '');
    expect(built).toContain('5 Nov to 12 Dec 2026');
    expect(built).toMatch(/created on 22 Nov 2026/);
    expect(built).toMatch(/everything in it was written during the Quest Period/);
    // Every merged pull request is in the table, and the one that made this entry submission-ready.
    for (let pr = 1; pr <= 15; pr++) expect(built, `PR #${pr}`).toMatch(new RegExp(`#${pr}\\b`));
    expect(built).toMatch(/\bR1\b/);
    expect(built).not.toMatch(/Add any later milestones/);
    // A merged pull request has its merge date, not a reminder to add one (R1 was merged on 6 Dec 2026).
    expect(built).not.toMatch(/add the merge date|in review since/i);
  });

  it('gives the entry path in the wording approved on 6 Dec 2026: Build Something New, and no token mentioned', () => {
    const entry = squash(form.split(/^## Entry path.*$/m)[1]?.split(/^## /m)[0] ?? '');
    expect(text).toMatch(/\| Entry path \| Build Something New/);
    expect(entry).toContain(
      '"Ship a new tokenized-stock product on Base: an app, agent, community, or financial tool."',
    );
    expect(entry).toMatch(/a new product, written during the Quest Period/);
    for (const mention of TOKEN_MENTIONS) expect(text, `${mention}`).not.toMatch(mention);
  });

  it('says testnet only and test funds only, in so many words', () => {
    expect(text).toMatch(/\*\*Testnet only[.:]\*\*/);
    expect(text).toMatch(/\*\*Test funds only[.:]\*\*/);
    expect(text).toContain('Base Sepolia (chain id 84532)');
    expect(text).toMatch(/No mainnet/);
    expect(text).toMatch(/no real funds/i);
  });

  it('says no US users, and that the project enables no trading', () => {
    expect(text).toMatch(/\*\*No US users[.:]\*\*/);
    expect(text).toMatch(/enables no trading/);
    expect(text).toMatch(/451/);
  });

  it('keeps the mock feed labelled', () => {
    expect(text).toContain('MOCK FEED');
    expect(text).toMatch(/synthetic prices/);
  });

  it('states the deadline', () => {
    expect(text).toContain(DEADLINE_TEXT);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The deadline. The target was 5 Dec until 6 Dec 2026; it is now the Quest's own deadline.
// ---------------------------------------------------------------------------------------------------------------------

/** How every document states the deadline. */
const DEADLINE_TEXT = '23:59 UTC on Sat 12 Dec 2026 (00:59 CET on Sun 13 Dec)';
const DEADLINE = new Date('2026-12-12T23:59:00Z');

/** Every markdown document in the repository (not the dependencies' own). */
function markdown(): string[] {
  const dir = (path: string) =>
    readdirSync(new URL(path, root))
      .filter((f) => f.endsWith('.md'))
      .map((f) => `${path}${f}`);
  const readmes = (path: string) =>
    readdirSync(new URL(path, root))
      .map((name) => `${path}${name}/README.md`)
      .filter((readme) => existsSync(new URL(readme, root)));
  return [
    'README.md',
    'CLAUDE_BRIEF.md',
    'contracts/README.md',
    ...dir('docs/'),
    ...dir('docs/submission/'),
    ...readmes('apps/'),
    ...readmes('packages/'),
  ];
}

describe('the deadline', () => {
  it('is a Saturday in UTC, and 00:59 on Sunday 13 Dec in CET, as the documents say', () => {
    expect(DEADLINE.getUTCDay()).toBe(6);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(DEADLINE);
    const part = (type: string) => parts.find((p) => p.type === type)?.value;
    expect([part('weekday'), part('day'), part('month'), part('hour'), part('minute')]).toEqual([
      'Sun',
      '13',
      'Dec',
      '00',
      '59',
    ]);
  });

  it.each(['CLAUDE_BRIEF.md', 'docs/PLAN.md', 'docs/DEMO.md', 'docs/submission/README.md'])(
    '%s states it, in UTC and in CET',
    (path) => {
      expect(squash(read(path))).toContain(DEADLINE_TEXT);
    },
  );

  it('the documents are found', () => {
    expect(markdown()).toEqual(
      expect.arrayContaining([
        'README.md',
        'CLAUDE_BRIEF.md',
        'docs/PLAN.md',
        'docs/DEMO.md',
        'docs/submission/form.md',
        'apps/x402-server/README.md',
        'packages/adapter-base/README.md',
      ]),
    );
  });

  // What an out-of-date document would still say.
  const STALE = [
    /5 Dec(?: 2026)? (?:stays|is|remains) the (?:target|deadline)/i,
    /\b(?:by|after|post-) ?5 Dec\b/i,
    /deadline:? 23:59 UTC (?:on )?Sat 5 Dec/i,
    /finish (?:on )?5 Dec/i,
    /fits 5 dec/i,
  ];
  const paragraphs = (text: string) => text.split(/\n\s*\n/);

  it.each(markdown())('%s does not present 5 Dec as the target any more', (path) => {
    const text = read(path);
    for (const stale of STALE) expect(text, `${path} matches ${stale}`).not.toMatch(stale);
    // 5 Dec may still be named as history, but only next to the deadline that replaced it.
    for (const paragraph of paragraphs(text)) {
      if (/\b5 Dec\b/i.test(paragraph)) expect(paragraph, `${path}: ${paragraph.slice(0, 80)}`).toMatch(/\b12 Dec\b/);
    }
  });

  it('the stale-date check catches the old wording, and allows the history note', () => {
    for (const old of [
      'Deadline 23:59 UTC Sat 5 Dec 2026 (00:59 CET Sun 6 Dec; plan to finish 5 Dec).',
      '**Decided on 26 Nov 2026: 5 Dec stays the target**',
      "| Submit | only with Patrick's explicit yes | by 5 Dec, before 23:59 UTC |",
      'After 5 Dec, each new adapter is its own small PR.',
      'the post-5 Dec QIE/HSK adapters',
      '2. MVP SCOPE (FITS 5 DEC, ONE CHAIN ONLY)',
    ]) {
      expect(
        STALE.some((stale) => stale.test(old)),
        old,
      ).toBe(true);
    }
    const history = 'The target was 5 Dec until 6 Dec 2026. It is now 23:59 UTC on Sat 12 Dec 2026.';
    expect(STALE.some((stale) => stale.test(history))).toBe(false);
    expect(/\b5 Dec\b/.test('due 25 Dec')).toBe(false);
  });
});

describe('the two decisions the live demo needed (defaults applied on 6 Dec 2026)', () => {
  it('docs/DEMO.md and the server README state the country source and the demo key settings', () => {
    for (const path of ['docs/DEMO.md', 'apps/x402-server/README.md']) {
      const text = squash(read(path));
      for (const setting of ['GEO_SOURCE', 'DEMO_SIGNING_KEY_FILE', 'DEMO_PAUSE_FILE', 'DEMO_DAILY_CAP']) {
        expect(text, `${path}: ${setting}`).toContain(setting);
      }
      expect(text, path).toMatch(/84532/);
      expect(text, path).toMatch(/no bypass/i);
      expect(text, path).toMatch(/unknown locations?[^.]*451/i);
    }
  });

  it('no document still calls them parked or undecided', () => {
    for (const path of markdown()) {
      const text = read(path);
      expect(text, path).not.toMatch(/Demo key delivery \(parked\)/);
      expect(text, path).not.toMatch(/Geo-block for the recording host \(parked\)/);
      expect(text, path).not.toMatch(/Decide the two parked questions/);
      expect(text, path).not.toMatch(/the two parked decisions the live flow needs/);
    }
  });

  // Decided on 6 Dec 2026: the seller agent's live mode sends on Base Sepolia only, is off by default, and takes the
  // seller key from a file outside the repository.
  it("the seller agent's live mode is described as decided: Base Sepolia only and off by default", () => {
    for (const path of ['apps/seller-agent/README.md', 'docs/DEMO.md', 'docs/DEPLOY.md']) {
      const text = squash(read(path));
      expect(text, path).toContain('`--live`');
      expect(text, path).toMatch(/Base Sepolia \(84532\) only/);
      expect(text, path).toMatch(/off by default/i);
      expect(text, path).toContain('SELLER_KEY_FILE');
    }
    expect(squash(read('docs/submission/video-script.md'))).toMatch(/Scenes 8 to 10[^.]*`--live`/);
  });

  it("no document still calls the seller agent's live mode parked", () => {
    const parked = [
      /live mode,? (?:which is )?(?:is |still )?parked/i,
      /`--live` is (?:still )?parked/i,
      /the parked `--live`/i,
      /`--live` is refused \(exit code 2\)/i,
      /How the seller key is delivered/i,
    ];
    for (const path of markdown()) {
      const text = squash(read(path));
      for (const phrase of parked) expect(text, `${path} matches ${phrase}`).not.toMatch(phrase);
    }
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

  // GitHub shows the repo as public (checked 28 Dec 2026). It was private on 7 Dec 2026, and until then no draft could
  // say it was public. Now no draft may say it is private.
  const PRIVATE_REPO = [/\bis private\b/i, /\breports?\b[^.\n]*\bas private\b/i];

  it.each(files)('%s does not say the repo is private', (path) => {
    const text = read(path);
    for (const pattern of PRIVATE_REPO) expect(text).not.toMatch(pattern);
  });

  it('the private-repo check catches both wordings, and allows saying what it was before', () => {
    for (const claim of ['The repo is private.', 'GitHub reports the repo as private.']) {
      expect(PRIVATE_REPO.some((p) => p.test(claim))).toBe(true);
    }
    expect(PRIVATE_REPO.some((p) => p.test('It was private on 7 Dec 2026.'))).toBe(false);
  });
});

describe('the repo is public (GitHub, checked 28 Dec 2026)', () => {
  const PUBLIC = 'the repo is public (GitHub, checked 28 Dec 2026)';

  it('CLAUDE_BRIEF.md gives it as public', () => {
    expect(read('CLAUDE_BRIEF.md')).toMatch(
      /^Repo: github\.com\/metafrogmeme-droid\/refund-if-wrong \(public; GitHub, checked 28 Dec 2026\)$/m,
    );
  });

  it("the checklist's repo link says so", () => {
    expect(squash(read('docs/submission/README.md'))).toContain(`- [ ] **Repo link:** ${PUBLIC}, so it can be linked.`);
  });

  it("the form's Repository row links it, says so, and leaves linking it to Patrick", () => {
    const row = read('docs/submission/form.md')
      .split('\n')
      .find((line) => line.startsWith('| Repository |'));
    expect(row).toBe(
      `| Repository | \`https://github.com/metafrogmeme-droid/refund-if-wrong\`, if Patrick agrees to link it; ${PUBLIC} |`,
    );
  });

  it('docs/PLAN.md no longer calls the repo private, and its question 1 records the update', () => {
    const plan = squash(read('docs/PLAN.md'));
    expect(plan).not.toMatch(/\b(?:this repo|`refund-if-wrong`) is (?:\*\*)?private\b/i);
    expect(plan).toContain(
      '**Update, 28 Dec 2026:** GitHub shows the repo as public (it was still private when checked on 7 Dec 2026).',
    );
    expect(plan).toContain('This repo is public now (question 1).');
  });
});

describe('the decisions of 6 Dec 2026: country source, recording setup, form wording, commit author', () => {
  const example = read('apps/x402-server/.env.example');
  const settings = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => ({ name: m[1], value: m[2] }));

  it('apps/x402-server/.env.example lists every setting of the server README, and no key', () => {
    const running =
      read('apps/x402-server/README.md')
        .split(/^## Running it$/m)[1]
        ?.split(/^## /m)[0] ?? '';
    const table = [...running.matchAll(/^\| `([A-Z][A-Z0-9_]*)`(?: \/ `([A-Z][A-Z0-9_]*)`)? \|/gm)]
      .flatMap((m) => [m[1], m[2]])
      .filter((name) => name !== undefined);
    expect(table.length).toBeGreaterThan(10);
    expect(settings.map((s) => s.name).sort()).toEqual(table.filter((name) => name !== 'DEMO_SIGNING_KEY').sort());
    // The key itself never goes in a settings file: only the path of its file, outside the repository.
    expect(example).not.toMatch(/^\s*#?\s*DEMO_SIGNING_KEY=/m);
    expect(example).not.toMatch(/[0-9a-f]{64}/i);
    expect(example).not.toMatch(/[\w.%+-]+@[\w-]+\.[a-z]{2,}/i);
  });

  it('GEO_SOURCE is required with no default: empty in .env.example, and so documented in both READMEs', () => {
    expect(settings.find((s) => s.name === 'GEO_SOURCE')?.value).toBe('');
    for (const path of ['README.md', 'apps/x402-server/README.md']) {
      const text = squash(read(path));
      expect(text, path).toMatch(/`GEO_SOURCE` is required/);
      expect(text, path).toContain('apps/x402-server/.env.example');
    }
  });

  it('docs/DEMO.md states the recording setup: a public tunnel to a server on 127.0.0.1, behind the same gate', () => {
    const demo = squash(read('docs/DEMO.md'));
    expect(demo).toContain('cloudflared tunnel --url http://127.0.0.1:8402');
    for (const setting of ['GEO_SOURCE=ip-database', 'TRUST_PROXY=1', 'HOST=127.0.0.1'])
      expect(demo).toContain(setting);
    expect(demo).toMatch(/Check before recording/);
    expect(demo).toMatch(/stop the tunnel/i);
    expect(demo).toMatch(/no bypass/i);
  });

  it('no document names the team token', () => {
    const [team] = TOKEN_MENTIONS;
    for (const path of markdown()) expect(read(path), path).not.toMatch(team ?? /./);
  });

  it.each(
    readdirSync(new URL('docs/submission/', root))
      .filter((f) => f.endsWith('.md'))
      .map((f) => `docs/submission/${f}`),
  )('%s mentions no token of the team and no token launch', (path) => {
    const text = squash(read(path));
    for (const mention of TOKEN_MENTIONS) expect(text, `${path} matches ${mention}`).not.toMatch(mention);
  });

  it('the token check catches the old wording, and allows the test USDC and tokenized stocks', () => {
    for (const old of [
      "the team's token $RCLAW has been minted but not launched",
      'Launching a token is optional.',
      'The project has no token: it launches none, sells none and promotes none.',
      'Launched a token between August 5 and November 4?',
      'Any teams that have previously launched tokens are not eligible by default.',
    ]) {
      expect(
        TOKEN_MENTIONS.some((m) => m.test(old)),
        old,
      ).toBe(true);
    }
    for (const fine of [
      'Ship a new tokenized-stock product on Base.',
      "any token other than Circle's test USDC on Base Sepolia",
      'the quoted amount of the quoted token',
    ]) {
      expect(
        TOKEN_MENTIONS.some((m) => m.test(fine)),
        fine,
      ).toBe(false);
    }
  });

  it('CLAUDE_BRIEF.md gives the commit author the commits use', () => {
    expect(read('CLAUDE_BRIEF.md')).toContain('- Commit author: HUMANOID-TRADERS <info@humanoid-traders.com>');
  });
});

// Decided on 7 Dec 2026 by Patrick: the seller key as a key file is OK on Base Sepolia testnet only (chmod 600,
// gitignored, never committed or logged); the seller agent's data folder is .seller/; the tunnel check; the disclosure
// wording stays a draft in the repo that Patrick reviews, and Chief submits the form; if it asks about tokens, no token.
describe('the decisions of 7 Dec 2026: seller key file, data folder, tunnel check, form review, token answer', () => {
  const form = read('docs/submission/form.md');
  const drafts = readdirSync(new URL('docs/submission/', root))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/submission/${f}`);
  const TOKEN_ANSWER = '| Token (only if the form asks about one) | No token. |';

  it('the seller key is a key file only, on Base Sepolia testnet only: chmod 600, gitignored, never committed or logged', () => {
    for (const path of ['apps/seller-agent/README.md', 'docs/DEPLOY.md']) {
      const text = squash(read(path));
      expect(text, path).toMatch(/a key file only \(decided on 7 Dec 2026\)/);
      for (const condition of ['Base Sepolia testnet only', 'chmod 600', 'gitignored', 'never committed or logged']) {
        expect(text, `${path}: ${condition}`).toContain(condition);
      }
      expect(text, path).toMatch(/`SELLER_KEY` is refused/);
    }
  });

  it('no document still offers the variable SELLER_KEY for the seller key', () => {
    for (const path of markdown()) {
      expect(squash(read(path)), path).not.toMatch(/\bor (?:from )?(?:the variable )?`?SELLER_KEY`?(?![_A-Z])/);
    }
    const t14 = read('docs/THREAT_MODEL.md')
      .split('\n')
      .find((line) => line.startsWith('| T14 |'));
    expect(t14).toMatch(/a key file only \(7 Dec 2026\)/);
    expect(t14).not.toMatch(/or from an environment variable/);
  });

  it("the seller agent's data folder is .seller/ at the repository root, as decided", () => {
    expect(squash(read('apps/seller-agent/README.md'))).toMatch(
      /`SELLER_STATE_DIR`: defaults to `\.seller` at the repository root \(decided on 7 Dec 2026\)/,
    );
  });

  it('docs/DEMO.md records the tunnel check of 7 Dec 2026, and keeps the live check before recording', () => {
    const demo = squash(read('docs/DEMO.md'));
    expect(demo).toMatch(/\*\*Tunnel check \(7 Dec 2026\):\*\*/);
    expect(demo).toMatch(/`cloudflared` adds no `X-Forwarded-For` entry of its own/);
    expect(demo).toContain('60656a9');
    expect(demo).toMatch(/rehearsed/i);
    expect(demo).toMatch(/Check before recording/);
  });

  it('form.md: the disclosure wording is a draft for Patrick to review, and Chief submits the form', () => {
    expect(squash(form)).toMatch(
      /Patrick reviews the wording, and Chief submits the official Submission Form \(decided on 7 Dec 2026\)/,
    );
    const limits = squash(form.split(/^## Limits and disclosures$/m)[1]?.split(/^## /m)[0] ?? '').trim();
    expect(limits).toMatch(/^\*\*Draft wording, for Patrick to review\.\*\*/);
    const sellerKey = limits.split("**The seller agent's key:**")[1]?.split(' - **')[0] ?? '';
    for (const condition of [
      'key file',
      'Base Sepolia testnet only',
      'chmod 600',
      'gitignored',
      'never committed or logged',
    ]) {
      expect(sellerKey, condition).toContain(condition);
    }
    expect(read('docs/submission/README.md')).toContain(
      '| [`form.md`](form.md) | Draft answers for the official Submission Form | Patrick reviews the wording; Chief submits |',
    );
    for (const path of markdown()) {
      expect(read(path), path).not.toMatch(/Patrick (?:records, posts and )?submits/);
    }
  });

  it('form.md answers a token question with "No token." and nothing more, and only if the form asks one', () => {
    expect(form.split('\n').filter((line) => line === TOKEN_ANSWER)).toHaveLength(1);
    for (const path of drafts) {
      const others = read(path)
        .split('\n')
        .filter((line) => /\bno tokens?\b/i.test(line) && line !== TOKEN_ANSWER);
      expect(others, path).toEqual([]);
    }
    // The answer passes the token check, which still catches the old disclosure.
    expect(TOKEN_MENTIONS.some((m) => m.test(TOKEN_ANSWER))).toBe(false);
  });

  it('docs/PLAN.md records the decisions of 7 Dec 2026', () => {
    const decided = squash(
      read('docs/PLAN.md')
        .split('**Decided on 7 Dec 2026 by Patrick:**')[1]
        ?.split(/\n\*\*/)[0] ?? '',
    );
    for (const item of ['a key file only', '`.seller/`', 'tunnel check', 'Chief submits', '"No token."']) {
      expect(decided, item).toContain(item);
    }
  });
});

// The stock picker (12 Dec 2026): the README and the form name the nine stocks a call can be tagged with, NVDAc first,
// and say that the call still settles on the mock feed. SPXCc could not be verified, so only the form names it, as left
// out.
describe('the stock lines', () => {
  const lines = (text: string) => text.split('\n').filter((l) => STOCK_SYMBOLS.every((s) => l.includes(s)));

  it.each(['README.md', 'docs/submission/form.md'])('%s names the nine stocks in one line, NVDAc first', (path) => {
    const [line] = lines(read(path));
    if (line === undefined) throw new Error(`${path}: no line names the nine stocks`);
    const at = STOCK_SYMBOLS.map((s) => line.indexOf(s));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(line).toMatch(/mock feed/i);
    expect(line).not.toContain('SPXCc');
  });

  it('the form says SPXCc is left out, and why', () => {
    expect(squash(read('docs/submission/form.md'))).toContain(
      'SPXCc was asked for but is not listed there, so it is left out.',
    );
  });
});

// Decided on 28 Dec 2026: the public video and the X post name no real ticker. Their drafts already say so ("no real
// tickers or company names"); this keeps their text to it. A ticker is a symbol a call can be tagged with, with or
// without its "c", or one of the two asked about (SPXCc, left out, and SPCXc, not added).
describe('the public drafts name no real ticker (decided on 28 Dec 2026)', () => {
  const TICKERS = [...STOCK_SYMBOLS, 'SPXCc', 'SPCXc'].flatMap((s) => [s, s.slice(0, -1)]);
  const tickersIn = (text: string) => TICKERS.filter((t) => new RegExp(`\\b${t}\\b`).test(text));

  it('the check finds a ticker, with or without its "c" and its "$"', () => {
    expect(tickersIn('Watch NVDAc, $TSLA and SPXC. A meta note.')).toEqual(['NVDAc', 'TSLA', 'SPXC']);
  });

  it.each(['docs/submission/video-script.md', 'docs/submission/x-post.md'])('%s names none', (path) => {
    expect(tickersIn(read(path))).toEqual([]);
  });
});

// Decided on 28 Dec 2026: recording mode for the public video. The run sheet sets RECORDING=on for the server and the
// seller agent, with reference data off; the deploy guide no longer turns reference data on for the recording server.
describe('recording mode in the run sheet (decided on 28 Dec 2026)', () => {
  it('docs/DEMO.md sets RECORDING=on for the server and the seller agent, and checks the page before recording', () => {
    const demo = squash(read('docs/DEMO.md'));
    const step = demo.slice(demo.indexOf('**Recording mode (decided on 28 Dec 2026).**'));
    expect(step.length).toBeLessThan(demo.length);
    for (const part of ['`RECORDING=on`', 'the seller agent', '`REFERENCE_DATA`', 'no stock picker']) {
      expect(step, part).toContain(part);
    }
  });

  it('docs/DEPLOY.md no longer turns reference data on for the recording server', () => {
    const deploy = squash(read('docs/DEPLOY.md'));
    expect(deploy).not.toMatch(/For the recording server[^.]*set `REFERENCE_DATA=on`/);
    expect(deploy).toMatch(/For the recording server[^.]*`RECORDING=on`/);
  });

  it.each(['apps/x402-server/.env.example', 'apps/x402-server/README.md', 'apps/seller-agent/README.md'])(
    '%s names RECORDING',
    (path) => {
      expect(read(path)).toMatch(/RECORDING=/);
    },
  );
});
