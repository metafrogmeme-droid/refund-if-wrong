import { DISCLAIMER, NO_US_NOTICE } from '@riw/core';
import { ALLOWED, type Check, blocked } from './limits.ts';

/** The headers that carry the notice on every answer, blocked or not. */
export const NOTICE_HEADER = 'x-notice';
export const DISCLAIMER_HEADER = 'x-disclaimer';

/**
 * Text a browser does not show: comments, and what is inside script and style elements. One that is never closed
 * hides the rest of the page, so it is cut to the end.
 */
const NOT_SHOWN = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;

const count = (text: string, part: string) => text.split(part).length - 1;

/**
 * The no-US-users notice check for a page (the Quest does not accept projects that enable trading for US users, and
 * the brief asks for the notice on every page). A page passes when it shows, verbatim, the disclaimer and the notice
 * "Not available to US persons." on its own, besides the sentence inside the disclaimer. A page that does not pass is
 * not served.
 */
export function checkPageNotice(html: string): Check {
  const shown = html.replace(NOT_SHOWN, ' ').replace(/\s+/g, ' ');
  const disclaimers = count(shown, DISCLAIMER);
  if (disclaimers > 0 && count(shown, NO_US_NOTICE) > disclaimers) return ALLOWED;
  return blocked('the page does not show the no-US notice and the disclaimer, so it is not served');
}

/** The same check for an answer of the API: both headers, verbatim. */
export function checkApiNotice(headers: Headers): Check {
  if (headers.get(NOTICE_HEADER) === NO_US_NOTICE && headers.get(DISCLAIMER_HEADER) === DISCLAIMER) return ALLOWED;
  return blocked('an answer without the no-US notice and the disclaimer is not sent');
}

/**
 * The last step before an answer leaves the server. The app puts the notice on every answer itself; this replaces
 * whatever comes out without it (a failure the app did not handle, for one) with a plain 500 that carries it.
 */
export function noticeGuard<Rest extends unknown[]>(
  handle: (request: Request, ...rest: Rest) => Response | Promise<Response>,
): (request: Request, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    try {
      const response = await handle(request, ...rest);
      if (checkApiNotice(response.headers).verdict === 'allowed') return response;
    } catch {
      // Falls through: the failure is answered below, with the notice and without its details.
    }
    return Response.json(
      { error: 'internal', notice: NO_US_NOTICE, disclaimer: DISCLAIMER },
      {
        status: 500,
        headers: {
          [NOTICE_HEADER]: NO_US_NOTICE,
          [DISCLAIMER_HEADER]: DISCLAIMER,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        },
      },
    );
  };
}
