// The escrow-3009 messages, browser side: read the 402 requirements, check them, hand the EIP-712 authorization to the
// buyer's wallet, and build the X-PAYMENT header. Mirrors apps/x402-server/src/payment.ts (tests check both agree).
import { type StockSymbol, stockOfQuoteId } from './stocks.ts';

export type Hex = `0x${string}`;

export interface TypedDataJson {
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: { from: Hex; to: Hex; value: string; validAfter: string; validBefore: string; nonce: Hex };
}

export interface QuoteJson {
  buyer: Hex;
  quoteId: Hex;
  expiry: string;
  terms: Record<string, string>;
  signature: Hex;
}

export interface Requirements {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: Hex;
  maxTimeoutSeconds: number;
  asset: Hex;
  extra: {
    callId: Hex;
    /** The stock the server says the call is tagged with; checked against the stock picked and the quote id. */
    stock: string;
    quote: QuoteJson;
    authorization: { validAfter: string; validBefore: string; typedData: TypedDataJson };
  };
}

export const SCHEME = 'escrow-3009';

const DOMAIN_FIELDS = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The escrow-3009 entry of a 402 body. Throws if there is none or it is malformed. */
export function parseRequirements(body: unknown): Requirements {
  if (!isObject(body) || !Array.isArray(body.accepts)) throw new Error('not a 402 payment-requirements body');
  const entry: unknown = body.accepts.find((a: unknown) => isObject(a) && a.scheme === SCHEME);
  if (!isObject(entry) || !isObject(entry.extra)) throw new Error('no escrow-3009 payment requirements');
  const extra = entry.extra;
  if (!isObject(extra.quote) || !isObject(extra.authorization) || !isObject(extra.authorization.typedData)) {
    throw new Error('malformed escrow-3009 payment requirements');
  }
  if (typeof extra.stock !== 'string') throw new Error('malformed escrow-3009 payment requirements: stock');
  for (const key of ['network', 'maxAmountRequired', 'payTo', 'asset']) {
    if (typeof entry[key] !== 'string') throw new Error(`malformed escrow-3009 payment requirements: ${key}`);
  }
  return entry as unknown as Requirements;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * What must hold before the page asks the wallet to sign. Every entry is a reason not to sign: the authorization must
 * be for this account and chain, pay exactly the quoted amount of the quoted token to the escrow, and use the call id
 * as its nonce; and the quote must be for the stock picked, with that stock in its quote id.
 */
export function checkRequirements(
  req: Requirements,
  account: string,
  walletChainId: number,
  stock: StockSymbol,
): string[] {
  const problems: string[] = [];
  const td = req.extra.authorization.typedData;
  if (req.scheme !== SCHEME) problems.push('unknown payment scheme');
  if (req.network !== `eip155:${walletChainId}`) {
    problems.push(`the wallet is on chain ${walletChainId}, but the payment is for ${req.network}`);
  }
  if (td.domain.chainId !== walletChainId) problems.push('the authorization is for another chain');
  if (td.primaryType !== 'ReceiveWithAuthorization') problems.push('unexpected authorization type');
  if (!same(td.message.from, account) || !same(req.extra.quote.buyer, account)) {
    problems.push('the payment is not for this wallet account');
  }
  if (!same(td.message.to, req.payTo)) problems.push('the payee is not the escrow');
  if (td.message.value !== req.maxAmountRequired) problems.push('the amount differs from the quoted amount');
  if (!same(td.message.nonce, req.extra.callId)) problems.push('the authorization nonce is not the call id');
  if (!same(td.domain.verifyingContract, req.asset)) problems.push('the token is not the quoted asset');
  if (req.extra.stock !== stock)
    problems.push(`the quote is for ${req.extra.stock}, not for ${stock}, the stock picked`);
  else if (stockOfQuoteId(req.extra.quote.quoteId) !== stock) {
    problems.push(`the quote id does not carry the stock ${stock}`);
  }
  return problems;
}

/** The JSON string eth_signTypedData_v4 takes: the server's typed data plus the EIP712Domain type. */
export function walletTypedData(req: Requirements): string {
  const td = req.extra.authorization.typedData;
  return JSON.stringify({
    types: { ...td.types, EIP712Domain: DOMAIN_FIELDS },
    domain: td.domain,
    primaryType: td.primaryType,
    message: td.message,
  });
}

/** The X-PAYMENT header for the paid retry: base64 JSON, x402 version 1, scheme escrow-3009. */
export function paymentHeader(req: Requirements, signature: string): string {
  return btoa(
    JSON.stringify({
      x402Version: 1,
      scheme: SCHEME,
      network: req.network,
      payload: {
        quote: req.extra.quote,
        authorization: {
          validAfter: req.extra.authorization.validAfter,
          validBefore: req.extra.authorization.validBefore,
          nonce: req.extra.callId,
        },
        signature,
      },
    }),
  );
}

/** 6-decimal base units as test USDC, e.g. "1000000" → "1.00". */
export function formatUsdc(units: string): string {
  const value = BigInt(units);
  const whole = value / 1_000_000n;
  const fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${whole.toString()}.${fraction}`;
}
