// Text the page must show. DISCLAIMER and NO_US_NOTICE are the core's constants copied verbatim (the browser build
// imports nothing); a test checks they stay identical to packages/core.

export const DISCLAIMER =
  'Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a recommendation to trade. Not available to US persons. Unaudited.';

export const NO_US_NOTICE = 'Not available to US persons.';

/** Threat model T3a: the MVP's prices come from labelled mock feeds. */
export const MOCK_FEED_NOTICE = 'Prices come from a MOCK FEED with synthetic prices, not market data.';

/** The DB-IP Lite country database is CC BY 4.0: pages that use it credit DB-IP. */
export const DBIP_ATTRIBUTION = 'IP geolocation by DB-IP';
export const DBIP_URL = 'https://db-ip.com';

/** The exact sentence of the attestation the server requires before any paid call. */
export const ATTESTATION_TEXT = 'I am not a US person';

/** What the escrow does: a mechanism, not a promise. */
export const MECHANISM =
  'Refund rule enforced by the escrow contract on testnet: a HIT pays the seller; a MISS, a FLAT move or no usable price refunds the buyer, and so does a seller who does not seal or reveal in time.';
