// Text the page must show. DISCLAIMER and NO_US_NOTICE are the core's constants copied verbatim (the browser build
// imports nothing); a test checks they stay identical to packages/core.

export const DISCLAIMER =
  'Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.';

export const NO_US_NOTICE = 'Not available to US persons.';

/** Threat model T3a: the MVP's prices come from labelled mock feeds. */
export const MOCK_FEED_NOTICE = 'Prices come from a MOCK FEED with synthetic prices, not market data.';

/** R2: the label of the reference data beside a call (the server's label, word for word; a test checks it). */
export const REFERENCE_LABEL = 'Reference data (Base mainnet, read-only)';

/** R2: what the reference data is, and is not, under every block of it. */
export const REFERENCE_NOTE =
  "For reference only: the call settles on its mock feed, not on this value. A NAV value is the token's total-return value, not a bid, ask or execution price. Not affiliated with or endorsed by Base, Coinbase or the issuer.";

/** The stock picker (12 Dec 2026): what the stock is for, beside the picker. */
export const STOCK_NOTE =
  'The call is paid in test money and settles on the MOCK FEED. The stock only picks the reference data shown beside it.';

/** What a call looked up by its id shows for reference data, and why (28 Dec 2026: never a silent blank). */
export const LOOKUP_REFERENCE_UNAVAILABLE =
  'Reference data is unavailable for a call looked up by its id: the stock it is tagged with is in its quote id, on its receipt.';

/** The DB-IP Lite country database is CC BY 4.0: pages that use it credit DB-IP. */
export const DBIP_ATTRIBUTION = 'IP geolocation by DB-IP';
export const DBIP_URL = 'https://db-ip.com';

/** The exact sentence of the attestation the server requires before any paid call. */
export const ATTESTATION_TEXT = 'I am not a US person';

/** What the escrow does: a mechanism, not a promise. */
export const MECHANISM =
  'Refund rule enforced by the escrow contract on testnet: a HIT pays the seller; a MISS, a FLAT move or no usable price refunds the buyer, and so does a seller who does not seal or reveal in time.';
