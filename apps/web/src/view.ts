import type { ReferenceEntry, ReferenceJson, StatusJson } from './api.ts';
import type { State } from './flow.ts';
import { escapeHtml as e } from './html.ts';
import {
  ATTESTATION_TEXT,
  DBIP_ATTRIBUTION,
  DBIP_URL,
  DISCLAIMER,
  LOOKUP_REFERENCE_UNAVAILABLE,
  MECHANISM,
  MOCK_FEED_NOTICE,
  NO_US_NOTICE,
  REFERENCE_LABEL,
  REFERENCE_NOTE,
  STOCK_NOTE,
} from './notice.ts';
import { STOCK_SYMBOLS } from './stocks.ts';
import { formatUsdc } from './wire.ts';

/** Unix seconds (decimal string) as an ISO time without milliseconds, e.g. 2023-11-14T22:23:20Z. */
function time(seconds: string | undefined): string {
  if (seconds === undefined) return '-';
  return new Date(Number(seconds) * 1000).toISOString().replace('.000Z', 'Z');
}

const SETTLEMENT_TEXT: Record<string, string> = {
  Hit: 'Paid to the seller: the call was a HIT.',
  Miss: 'Refunded to the buyer: the call was a MISS.',
  Flat: 'Refunded to the buyer: the price moved less than the flat band (FLAT).',
  Void: 'Refunded to the buyer: no usable price (VOID).',
  NotSealed: 'Refunded to the buyer: the seller did not seal in time.',
  NotRevealed: 'Refunded to the buyer: the call was not revealed in time.',
  NotSettled: 'Refunded to the buyer: the call was not settled in time.',
};

/** One stock and its token on Base mainnet, with the NAV value read for it. */
function referenceEntry(x: ReferenceEntry): string {
  const t = x.token;
  const token =
    t === null
      ? `${e(x.stock)}: its reference token is not listed by the Tokenized Stocks API.`
      : `${e(t.symbol)} (${e(t.name)}), token <code>${e(t.address)}</code>${t.multiplier === null ? '' : `, multiplier ${e(t.multiplier)}`}.`;
  const nav =
    x.navFeed === null
      ? 'No NAV feed for this token.'
      : x.nav === null
        ? `No NAV value from the feed <code>${e(x.navFeed)}</code>.`
        : `NAV value ${e(x.nav.value)} at ${e(x.nav.updatedAt)}, ${
            x.nav.from === 'eth_call'
              ? `read on-chain with eth_call from the Chainlink feed <code>${e(x.navFeed)}</code>.`
              : `from the Tokenized Stocks API (the Chainlink feed <code>${e(x.navFeed)}</code> was not read on-chain).`
          }`;
  return `<li>${token} ${nav}</li>`;
}

/** A call shown without its reference data says so, and why, under the same label (28 Dec 2026: no silent blank). */
function referenceUnavailable(why: string): string {
  return `<section class="reference"><h3>${e(REFERENCE_LABEL)}</h3><p>${e(why)}</p></section>`;
}

/**
 * R2: the reference data beside a call, labelled: the entry of the stock the call is tagged with (the stock picker,
 * 12 Dec 2026). The tag says nothing about the sealed call's feed or direction (T7), so the block is the same before
 * and after reveal. Without an entry for the call, the block says reference data is unavailable, and why.
 */
function renderReference(ref: ReferenceJson, stock: string | null): string {
  const head = `<section class="reference"><h3>${e(REFERENCE_LABEL)}</h3>`;
  if (ref.state === 'unavailable') return referenceUnavailable('Reference data is unavailable right now.');
  if (stock === null) {
    return referenceUnavailable(
      'Reference data is unavailable for this call: its receipt does not name the stock it is tagged with.',
    );
  }
  const entry = ref.entries.find((x) => x.stock === stock);
  if (entry === undefined) {
    return referenceUnavailable(`Reference data is unavailable for ${stock}: the server has none for it.`);
  }
  const read =
    ref.state === 'stale'
      ? `<p class="stale"><strong>STALE:</strong> the last refresh failed. This is the data read at ${e(ref.fetchedAt)}.</p>`
      : `<p>Read at ${e(ref.fetchedAt)} from Coinbase's Tokenized Stocks API and Base mainnet.</p>`;
  const tagged = `<p>For ${e(stock)}, the stock this call is tagged with.</p>`;
  return `${head}${read}${tagged}<ul>${referenceEntry(entry)}</ul><p>${e(REFERENCE_NOTE)}</p></section>`;
}

/**
 * One call's status, from the server's on-chain view, and beside it the reference data of the stock the call is
 * tagged with, when the server has some: the data, or why it is unavailable. With reference data off (the default,
 * R2), nothing beside it. Every value is escaped.
 */
export function renderStatus(
  s: StatusJson,
  reference: ReferenceJson | null = null,
  stock: string | null = null,
): string {
  const d = s.deadlines ?? {};
  const rows: string[] = [
    `<dt>Status</dt><dd>${e(s.status)}</dd>`,
    `<dt>Call id</dt><dd><code>${e(s.callId)}</code></dd>`,
  ];
  if (s.status === 'Paid') {
    rows.push(`<dt>Next</dt><dd>Paid into escrow. Waiting for the seller to seal (by ${e(time(d.sealBy))}).</dd>`);
  }
  if (s.seal) {
    rows.push(`<dt>Sealed call</dt><dd><code>${e(s.seal.commitment)}</code> (the call stays hidden until reveal)</dd>`);
    rows.push(`<dt>Target time</dt><dd>${e(time(d.target))}</dd>`);
    rows.push(`<dt>Reveal by</dt><dd>${e(time(d.revealBy))}</dd>`);
    rows.push(`<dt>Settle by</dt><dd>${e(time(d.settleBy))}</dd>`);
  }
  if (s.reveal) {
    rows.push(
      `<dt>Call</dt><dd>${e(s.reveal.direction)} on <code>${e(s.reveal.feed)}</code> <span class="mock-label">MOCK FEED (synthetic prices, not market data)</span></dd>`,
    );
  }
  if (s.settlement) {
    const text = SETTLEMENT_TEXT[s.settlement.reason] ?? `${s.settlement.result} (${s.settlement.reason})`;
    rows.push(`<dt>Result</dt><dd>${e(text)} <small>${e(time(s.settlement.settledAt))}</small></dd>`);
  }
  const beside = reference === null ? '' : renderReference(reference, stock);
  return `<dl class="status">${rows.join('')}</dl>${beside}`;
}

function attestation(state: State): string {
  return `<label class="attest"><input type="checkbox" data-action="attest"${state.attested ? ' checked' : ''}> ${e(ATTESTATION_TEXT)}</label>`;
}

/** The stock picker (12 Dec 2026): symbols only, before a quote is asked for. */
function stockPicker(state: State): string {
  const options = STOCK_SYMBOLS.map(
    (s) => `<option value="${e(s)}"${s === state.stock ? ' selected' : ''}>${e(s)}</option>`,
  ).join('');
  return `<label class="stock">Stock <select data-action="stock"${state.busy ? ' disabled' : ''}>${options}</select> <small>${e(STOCK_NOTE)}</small></label>`;
}

function buy(state: State): string {
  const parts: string[] = [];
  if (state.error !== null) parts.push(`<p class="error" role="alert">${e(state.error)}</p>`);
  switch (state.step) {
    case 'start':
      if (!state.recording) parts.push(stockPicker(state));
      parts.push(attestation(state));
      parts.push(`<button data-action="connect"${state.busy ? ' disabled' : ''}>Connect wallet</button>`);
      break;
    case 'connected':
      parts.push(`<p>Wallet <code>${e(state.account)}</code> on chain ${e(state.chainId)}.</p>`);
      if (!state.recording) parts.push(stockPicker(state));
      parts.push(attestation(state));
      parts.push(`<button data-action="quote"${!state.attested || state.busy ? ' disabled' : ''}>Get a quote</button>`);
      break;
    case 'quoted': {
      const req = state.requirements;
      if (req === null) break;
      const auth = req.extra.authorization;
      // Recording mode: no stock symbol on screen (the public video names no real ticker).
      const stockRow = state.recording
        ? ''
        : `<dt>Stock</dt><dd>${e(req.extra.stock)} <small>(reference data only: the call settles on the MOCK FEED)</small></dd>\n`;
      parts.push(`<dl class="quote">
<dt>Price</dt><dd>${e(formatUsdc(req.maxAmountRequired))} test USDC</dd>
<dt>Paid into</dt><dd>the escrow <code>${e(req.payTo)}</code></dd>
<dt>Token</dt><dd><code>${e(req.asset)}</code></dd>
<dt>Call id</dt><dd><code>${e(req.extra.callId)}</code></dd>
${stockRow}<dt>Quote valid until</dt><dd>${e(time((BigInt(auth.validBefore) - 1n).toString()))}</dd>
</dl>`);
      const problems = state.problems ?? [];
      if (problems.length > 0) {
        parts.push(
          `<p class="error">Not signing:</p><ul class="problems">${problems.map((p) => `<li>${e(p)}</li>`).join('')}</ul>`,
        );
      } else {
        parts.push(
          '<p>Your wallet signs an EIP-3009 authorization for this amount of test USDC to the escrow. You send no transaction: the server relays it.</p>',
        );
        parts.push(`<button data-action="pay"${state.busy ? ' disabled' : ''}>Sign and pay</button>`);
      }
      break;
    }
    case 'paid': {
      const r = state.receipt;
      if (r === null) break;
      const tagged = r.stock === undefined || state.recording ? '' : ` tagged ${e(r.stock)}`;
      parts.push(
        `<p>Paid. Receipt for call <code>${e(r.callId)}</code>${tagged}, transaction <code>${e(r.txHash)}</code>.</p>`,
      );
      if (r.quoteId !== undefined) {
        parts.push(`<p>Quote id <code>${e(r.quoteId)}</code>: it carries the stock the call is tagged with.</p>`);
      }
      parts.push(`<button data-action="refresh"${state.busy ? ' disabled' : ''}>Refresh status</button>`);
      if (state.status !== null) {
        // Recording mode: no reference data (it names the stock's token); the server keeps it off as well.
        parts.push(renderStatus(state.status, state.recording ? null : state.reference, r.stock ?? null));
      }
      break;
    }
    case 'blocked':
      break;
  }
  return `<section class="buy"><h2>Buy one sealed call</h2>${parts.join('')}</section>`;
}

function lookup(state: State): string {
  const l = state.lookup;
  const result =
    l === null
      ? ''
      : l.error !== null
        ? `<p class="error">${e(l.error)}</p>`
        : l.status !== null
          ? `${renderStatus(l.status)}${referenceUnavailable(LOOKUP_REFERENCE_UNAVAILABLE)}`
          : '';
  return `<section class="lookup"><h2>Check a call</h2>
<form data-action="lookup"><input name="callId" placeholder="0x..." autocomplete="off" value="${e(l?.callId ?? '')}"><button type="submit">Check</button></form>${result}</section>`;
}

/** The whole page for a state. The notices are on every screen. */
export function renderApp(state: State): string {
  const main =
    state.step === 'blocked'
      ? `<section class="blocked"><h2>Not available here</h2><p>This service is not available in your location. ${e(NO_US_NOTICE)}</p></section>`
      : `${buy(state)}${lookup(state)}`;
  return `<header>
<p class="notice"><strong>${e(NO_US_NOTICE)}</strong></p>
<p class="disclaimer">${e(DISCLAIMER)}</p>
<p class="mock">${e(MOCK_FEED_NOTICE)}</p>
</header>
<main>
<h1>Refund-if-Wrong Signals</h1>
<p>${e(MECHANISM)}</p>
${main}
</main>
<footer>
<p>${e(DISCLAIMER)}</p>
<p><a href="${e(DBIP_URL)}" rel="noopener noreferrer">${e(DBIP_ATTRIBUTION)}</a> (CC BY 4.0)</p>
</footer>`;
}
