import { DISCLAIMER, NO_US_NOTICE } from '@riw/core';

/** For HTML responses: nothing inline, nothing from elsewhere, no framing. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** CC BY 4.0: pages that use the DB-IP Lite database credit it. */
export const DBIP_CREDIT =
  '<a href="https://db-ip.com" rel="noopener noreferrer">IP geolocation by DB-IP</a> (CC BY 4.0)';

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body>
<p><strong>${NO_US_NOTICE}</strong></p>
${body}
<p>${DISCLAIMER}</p>
<p>${DBIP_CREDIT}</p>
</body>
</html>`;
}

/** The 451 page browsers get (the brief: a geo-block and the notice). Static text only: nothing from the request. */
export function blockedPage(reason: 'region' | 'location'): string {
  const text =
    reason === 'region'
      ? 'This service is not available in your region.'
      : 'Your location could not be verified, so this service is not available. Unknown locations are blocked.';
  return page('Not available (451)', `<h1>Not available</h1><p>${text}</p>`);
}

/** The 403 page browsers get on a paid route without the attestation. */
export function attestationPage(): string {
  return page(
    'Attestation required (403)',
    '<h1>Attestation required</h1><p>Before any paid call, confirm: "I am not a US person".</p>',
  );
}
