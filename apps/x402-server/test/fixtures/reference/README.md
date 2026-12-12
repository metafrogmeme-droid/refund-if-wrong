# Reference data fixtures (R2): recorded, read-only

Real answers of two public, read-only sources, recorded once on 7 Dec 2026 at 14:02:23 UTC with plain GET requests and one JSON-RPC `eth_call` batch. No key, no wallet and no signature were involved, and the tests never reach the network: they serve these files through a fake `fetch`.

| File | Recorded from | Kept |
|---|---|---|
| `tokens-page-1.json` | `GET https://api.coinbase.com/v1/tokenized-stocks?page_size=20` | 2 of the page's 20 records (RKTc, CRCLc), and a placeholder for its `next_page_token` |
| `tokens-page-2.json` | the same, with `page_token` set to page 1's `next_page_token` | 3 of the page's 20 records (CAVAc, TSLAc, GOOGLc), and a placeholder for its `next_page_token` |
| `nav-feeds.json` | `GET https://api.coinbase.com/v1/tokenized-stocks/nav-feeds` | all of it |
| `api-error-400.json` | `GET https://api.coinbase.com/v1/tokenized-stocks?page_size=-1` (HTTP 400) | all of it |
| `rpc-request.json` | what was sent to `https://mainnet.base.org` (Base mainnet, chain 8453) | all of it: `eth_chainId`, then `decimals()` and `latestRoundData()` on the TSLAc and GOOGLc NAV feeds |
| `rpc-response.json` | that endpoint's answer | all of it |

- **Records are whole:** every kept record has all the fields the API sent, with the values it sent. Only the number of records is cut, and Prettier formats the files.
- **Page tokens are placeholders:** the API's `next_page_token` is an opaque cursor (the recorded ones were base64 text of a token address). They are replaced by `page-2` and `page-3`, because the secret scan (gitleaks) reads a long opaque value under a `token` key as an API key. The code passes the cursor back unchanged, so its content does not matter to the tests.
- **The API's documentation:** <https://docs.base.org/sdks/tokenized-stocks/overview> (base URL, endpoints, field meanings) and <https://docs.base.org/build-on-base/integrate-defi/list-tokenized-stocks> (the feeds: Chainlink V3 aggregator interface, read with `latestRoundData()`, 8 decimals, total-return values).
- **What the recording shows:** the chain and the API agree. TSLAc's feed answered `37133500000` with 8 decimals (371.335), updated at 13:58:35 UTC, and the API's `nav_price` was 371.335 with the same time. GOOGLc's feed answered 289.50413625, updated at 11:45:00 UTC, as the API did.
- These values are reference data, not settlement prices: the demo's calls settle on the labelled mock feed on Base Sepolia.

## The stock picker's nine stocks (12 Dec 2026)

Recorded the same way on 12 Dec 2026, for the nine stocks a call can be tagged with (`apps/x402-server/src/reference/stocks.ts`). The NAV feed list was fetched again that day and was the same as `nav-feeds.json`, so that file serves both recordings.

| File | Recorded from | Kept |
|---|---|---|
| `tokens-stocks.json` | `GET https://api.coinbase.com/v1/tokenized-stocks?page_size=500`, at 10:05:47 UTC | the 9 records of the nine stocks, whole and in the API's order (TSLAc, GOOGLc, SNDKc, MSTRc, NVDAc, METAc, MSFTc, AAPLc, AMZNc), of the page's 498; the page had no `next_page_token` |
| `stocks-rpc-request.json` | what was sent to `https://mainnet.base.org` (chain 8453) at 10:11:41 UTC, built by the module's own `roundsBatch` | all of it: `eth_chainId`, then `decimals()` and `latestRoundData()` on the nine NAV feeds, 19 calls in one batch |
| `stocks-rpc-response.json` | that endpoint's answer | all of it |

- **The chain and the API agree** for all nine: each feed's latest round (8 decimals) is the API's `nav_price`, with the same update time. For example, NVDAc's feed answered `12797880785` (127.97880785), updated at 21:10:28 UTC on 11 Dec 2026.
- **The public endpoint allows 25 requests a second,** and counts each call of a batch. The nine stocks take 19 calls, one batch a minute at most. A first try that also asked each token's `symbol()` and `name()` (37 calls) went over the limit; it was not recorded.
