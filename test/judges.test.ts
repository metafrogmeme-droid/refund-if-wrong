// R3 (7 Dec 2026): what a judge reads and runs first. The README's section for judges, in simple words with no token,
// no price and no "safe"; and `pnpm demo`, one command on Base Sepolia only that turns no live mode on.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ');

const README = read('README.md');
/** The section, up to the next heading of the same level. */
const SECTION = README.split(/^## For judges$/m)[1]?.split(/^## /m)[0] ?? '';
/** The section's paragraphs in order, code blocks left out, each on one line. */
const PARAGRAPHS = SECTION.replace(/```[\s\S]*?```/g, '')
  .split(/\n\s*\n/)
  .map((p) => squash(p).trim())
  .filter((p) => p !== '');

describe('the README section for judges', () => {
  it('is there, before the details: right after the status, ahead of "How it works"', () => {
    expect(README).toMatch(/^## For judges$/m);
    expect(README.indexOf('## For judges')).toBeLessThan(README.indexOf('## How it works'));
    expect(SECTION.length).toBeGreaterThan(0);
  });

  it('says what the project is, how to run it, and what is mock and what is real read-only data', () => {
    const text = squash(SECTION);
    expect(text).toMatch(/\*\*What it is\.\*\*/);
    expect(text).toMatch(/\*\*How to run it\.\*\*/);
    expect(text).toMatch(/\*\*What is mock and what is real\.\*\*/);
    expect(text).toContain('pnpm install --frozen-lockfile');
    expect(text).toContain('pnpm demo');
    expect(text).toMatch(/Base Sepolia/);
    expect(text).toMatch(/MOCK FEED/);
    expect(text).toMatch(/synthetic/);
    expect(text).toMatch(/Real, read-only/);
    expect(text).toMatch(/Base mainnet/);
    expect(text).toContain('Not available to US persons.');
    expect(text).toContain('refund rule enforced by the escrow contract on testnet');
  });

  it('leads with the demo video, because a browser on the same machine gets 451 (decided on 7 Dec 2026)', () => {
    const [video = ''] = PARAGRAPHS;
    expect(video).toMatch(/^\*\*Start with the demo video\.\*\*/);
    expect(video).toMatch(/same machine gets `451`/);
    // The Loom link once Patrick has recorded the video; until then, the section says the link comes.
    expect(video).toMatch(/<https:\/\/\S+>|once the video is recorded/);
  });

  it('names the tunnel second, before how to run the demo', () => {
    const [, tunnel = ''] = PARAGRAPHS;
    expect(tunnel).toMatch(/^\*\*Or open it through a tunnel\.\*\*/);
    expect(tunnel).toContain('`TRUST_PROXY=1`');
    expect(tunnel).toContain('`cloudflared tunnel --url http://127.0.0.1:8402`');
    expect(tunnel).toContain('`docs/DEMO.md` step 3');
    const text = squash(SECTION);
    expect(text.indexOf('**Or open it through a tunnel.**')).toBeLessThan(text.indexOf('**How to run it.**'));
  });

  it('says "test money", not "test USDC" (decided on 7 Dec 2026)', () => {
    expect(squash(SECTION)).toContain('test money');
    expect(SECTION).not.toMatch(/test USDC/i);
  });

  it('is honest about what a judge will see: the gate on the same machine, and what needs the deploy', () => {
    const text = squash(SECTION);
    expect(text).toMatch(/same machine gets `451`/);
    expect(text).toContain('deployments/base-sepolia.json');
    expect(text).toMatch(/no network/i);
    expect(text).toMatch(/live mode[^.|]*off by default/i);
  });

  it('mentions no token and no price, and never says "safe"', () => {
    for (const word of [/token/i, /price/i, /\bsafe/i, /USDC/i, /\$[A-Za-z]/]) {
      expect(SECTION, `the section matches ${word}`).not.toMatch(word);
    }
  });

  it('stays short: under 450 words', () => {
    const words = SECTION.replace(/```[\s\S]*?```/g, ' ')
      .split(/\s+/)
      .filter((w) => /\w/.test(w));
    expect(words.length).toBeLessThan(450);
  });
});

describe('pnpm demo: one command', () => {
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

  it('builds the page, then starts the x402 server in demo mode', () => {
    expect(pkg.scripts.demo).toBe(
      'pnpm build:web && node --experimental-strip-types apps/x402-server/src/main.ts demo',
    );
  });

  it("no script turns the seller agent's live mode on: it stays off by default", () => {
    const manifests = [
      'package.json',
      ...['apps/', 'packages/'].flatMap((dir) =>
        readdirSync(new URL(dir, root))
          .map((name) => `${dir}${name}/package.json`)
          .filter((path) => existsSync(new URL(path, root))),
      ),
    ];
    expect(manifests).toContain('apps/seller-agent/package.json');
    for (const path of manifests) {
      const { scripts = {} } = JSON.parse(read(path)) as { scripts?: Record<string, string> };
      for (const [name, script] of Object.entries(scripts)) expect(script, `${path}: ${name}`).not.toMatch(/--live/);
    }
  });
});
