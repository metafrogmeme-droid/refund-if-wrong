import { domainSeparator } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodePayment } from '../../x402-server/src/payment.ts';
import { checkRequirements, formatUsdc, parseRequirements, paymentHeader, walletTypedData } from '../src/wire.ts';
import { BUYER, CALL_ID, SIGNATURE, quoteIdFor, serverRequirements } from './fixtures.ts';

describe('parseRequirements', () => {
  it('accepts the escrow-3009 entry the server sends', async () => {
    const req = await serverRequirements();
    expect(parseRequirements({ x402Version: 1, accepts: [req] })).toEqual(req);
  });

  it.each([
    ['no accepts', { x402Version: 1 }],
    ['another scheme only', { x402Version: 1, accepts: [{ scheme: 'exact' }] }],
    ['not an object', 'nope'],
  ])('refuses %s', (_name, body) => {
    expect(() => parseRequirements(body)).toThrow();
  });

  it.each([
    ['without', undefined],
    ['with a number for', 7],
  ])('refuses requirements %s the stock', async (_name, stock) => {
    const req = await serverRequirements();
    const extra = { ...req.extra, stock } as unknown;
    expect(() => parseRequirements({ x402Version: 1, accepts: [{ ...req, extra }] })).toThrow(/stock/);
  });
});

describe('checkRequirements (what the page verifies before asking the wallet to sign)', () => {
  it('finds nothing wrong with honest requirements', async () => {
    expect(checkRequirements(await serverRequirements(), BUYER, 84532, 'NVDAc')).toEqual([]);
  });

  // The stock picker (12 Dec 2026): the quote must be for the stock picked, and its quote id must carry that stock.
  it.each([
    ['NVDAc', true],
    ['AAPLc', true],
    ['METAc', true],
    ['GOOGLc', true],
    ['AMZNc', true],
    ['TSLAc', true],
    ['MSFTc', true],
    ['SPXCc', false],
    ['SNDKc', true],
    ['MSTRc', true],
  ])('%s: honest requirements for it pass is %s', async (stock, listed) => {
    if (!listed) {
      await expect(serverRequirements(stock as 'NVDAc')).rejects.toThrow(/unknown stock symbol/);
      return;
    }
    const req = await serverRequirements(stock as 'NVDAc');
    expect(req.extra.stock).toBe(stock);
    expect(checkRequirements(req, BUYER, 84532, stock as 'NVDAc')).toEqual([]);
  });

  it('flags a quote for another stock than the one picked', async () => {
    expect(checkRequirements(await serverRequirements('AAPLc'), BUYER, 84532, 'MSTRc')).toEqual([
      'the quote is for AAPLc, not for MSTRc, the stock picked',
    ]);
  });

  it.each([
    ['carries another stock', quoteIdFor('METAc')],
    ['carries no stock', `0x${'11'.repeat(32)}` as const],
  ])('flags a quote id that %s', async (_name, quoteId) => {
    const req = await serverRequirements('NVDAc');
    req.extra.quote.quoteId = quoteId;
    expect(checkRequirements(req, BUYER, 84532, 'NVDAc')).toContain('the quote id does not carry the stock NVDAc');
  });

  it('flags a stock the page does not know, without trusting the server for it', async () => {
    const req = await serverRequirements('NVDAc');
    req.extra.stock = 'SPXCc';
    expect(checkRequirements(req, BUYER, 84532, 'NVDAc')).toContain(
      'the quote is for SPXCc, not for NVDAc, the stock picked',
    );
  });

  it.each([
    [
      'another wallet account',
      (r: Awaited<ReturnType<typeof serverRequirements>>) => r,
      '0x00000000000000000000000000000000000000cc',
      84532,
      /account/,
    ],
    ['the wallet on another chain', (r: Awaited<ReturnType<typeof serverRequirements>>) => r, BUYER, 1, /chain/],
    [
      'a payee other than the escrow',
      (r: Awaited<ReturnType<typeof serverRequirements>>) => {
        r.extra.authorization.typedData.message.to = '0x00000000000000000000000000000000000000dd';
        return r;
      },
      BUYER,
      84532,
      /escrow/,
    ],
    [
      'an amount other than the quoted one',
      (r: Awaited<ReturnType<typeof serverRequirements>>) => {
        r.extra.authorization.typedData.message.value = '999000000';
        return r;
      },
      BUYER,
      84532,
      /amount/,
    ],
    [
      'a nonce that is not the call id',
      (r: Awaited<ReturnType<typeof serverRequirements>>) => {
        r.extra.authorization.typedData.message.nonce = `0x${'00'.repeat(32)}`;
        return r;
      },
      BUYER,
      84532,
      /call id/,
    ],
    [
      'a token other than the asset',
      (r: Awaited<ReturnType<typeof serverRequirements>>) => {
        r.extra.authorization.typedData.domain.verifyingContract = '0x00000000000000000000000000000000000000ee';
        return r;
      },
      BUYER,
      84532,
      /token/,
    ],
  ])('flags %s', async (_name, tamper, account, chainId, problem) => {
    const problems = checkRequirements(tamper(await serverRequirements()), account, chainId, 'NVDAc');
    expect(problems.join(' ')).toMatch(problem);
  });
});

describe('walletTypedData (eth_signTypedData_v4 payload)', () => {
  it('adds the EIP712Domain type the wallet needs, with the domain the token uses', async () => {
    const req = await serverRequirements();
    const payload = JSON.parse(walletTypedData(req)) as {
      types: Record<string, { name: string; type: string }[]>;
      domain: { name: string; version: string; chainId: number; verifyingContract: `0x${string}` };
      primaryType: string;
      message: Record<string, string>;
    };
    expect(payload.types.EIP712Domain).toEqual([
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ]);
    expect(payload.primaryType).toBe('ReceiveWithAuthorization');
    expect(payload.message).toEqual(req.extra.authorization.typedData.message);
    // Same domain separator as the server's typed data (and so as the token's DOMAIN_SEPARATOR).
    expect(domainSeparator({ domain: payload.domain })).toBe(
      domainSeparator({ domain: req.extra.authorization.typedData.domain }),
    );
  });
});

describe('paymentHeader', () => {
  it('builds an X-PAYMENT header the server decodes', async () => {
    const req = await serverRequirements();
    const decoded = decodePayment(paymentHeader(req, SIGNATURE));
    expect(decoded.network).toBe('eip155:84532');
    expect(decoded.authorization.nonce).toBe(CALL_ID);
    expect(decoded.signature).toBe(SIGNATURE);
    expect(decoded.quote.buyer).toBe(BUYER);
  });
});

describe('formatUsdc', () => {
  it('shows 6-decimal base units as test USDC', () => {
    expect(formatUsdc('1000000')).toBe('1.00');
    expect(formatUsdc('10000')).toBe('0.01');
    expect(formatUsdc('123456789')).toBe('123.456789');
    expect(formatUsdc('0')).toBe('0.00');
  });
});
