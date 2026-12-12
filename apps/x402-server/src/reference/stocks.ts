// The stock picker (12 Dec 2026): the nine stocks a call can be tagged with, each with its token on Base mainnet. The
// symbols are the core's list, in its order (packages/core/src/stock.ts; a test keeps them equal: this folder imports
// nothing from outside). The addresses come from Coinbase's Tokenized Stocks API, the source Base's documentation
// names, read on 12 Dec 2026 and checked on-chain with symbol() and name() (docs/PROVENANCE.md). SPXCc is not listed
// by the API, so it is left out.

type Address = `0x${string}`;

export const BASE_MAINNET_STOCKS: readonly { readonly stock: string; readonly token: Address }[] = Object.freeze([
  { stock: 'NVDAc', token: '0xb20000000000000000000078ee7ce2fE4908108C' },
  { stock: 'AAPLc', token: '0xb200000000000000000000C2e324d24d7eEcd1fb' },
  { stock: 'METAc', token: '0xb2000000000000000000008bC8786B856E61707C' },
  { stock: 'GOOGLc', token: '0xb2000000000000000000002D0BA3164cc74f58B7' },
  { stock: 'AMZNc', token: '0xb200000000000000000000d9192b6B456483C2E8' },
  { stock: 'TSLAc', token: '0xb2000000000000000000001e800a7f5189430cD0' },
  { stock: 'MSFTc', token: '0xB200000000000000000000Ab99cFa739E253872B' },
  { stock: 'SNDKc', token: '0xb200000000000000000000397293Cb8cda9a10c5' },
  { stock: 'MSTRc', token: '0xb2000000000000000000004884b426556b92883d' },
] as const);
