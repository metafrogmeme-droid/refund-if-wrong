// A tiny JSON-RPC endpoint on a local socket, standing in for a chain's RPC in the startup tests. It answers
// eth_chainId and the two escrow reads the server makes at startup, and nothing else. No chain and no key are involved.
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { escrowAbi } from '@riw/adapter-base';
import type { Hex } from '@riw/core';
import { encodeAbiParameters, toFunctionSelector } from 'viem';

export interface FakeRpc {
  url: string;
  /** The methods asked for so far, in order. */
  methods: string[];
  close(): Promise<void>;
}

interface RpcRequest {
  id: number;
  method: string;
  params?: [{ data?: string }?, ...unknown[]];
}

const selector = (name: 'QUOTE_SIGNER' | 'USDC') => {
  const item = escrowAbi.find((entry) => entry.type === 'function' && entry.name === name);
  if (item?.type !== 'function') throw new Error(`the escrow ABI has no ${name}()`);
  return toFunctionSelector(item);
};

const address = (value: Hex) => encodeAbiParameters([{ type: 'address' }], [value]);

export async function fakeRpc(chainId: number, escrow: { quoteSigner: Hex; usdc: Hex }): Promise<FakeRpc> {
  const methods: string[] = [];
  const answers: Record<string, Hex> = {
    [selector('QUOTE_SIGNER')]: address(escrow.quoteSigner),
    [selector('USDC')]: address(escrow.usdc),
  };

  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      const request = JSON.parse(body) as RpcRequest;
      methods.push(request.method);
      let result: string | undefined;
      if (request.method === 'eth_chainId') result = `0x${chainId.toString(16)}`;
      if (request.method === 'eth_call') result = answers[(request.params?.[0]?.data ?? '').slice(0, 10)];
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          result === undefined
            ? { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'not answered by this fake' } }
            : { jsonrpc: '2.0', id: request.id, result },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    methods,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

/**
 * An RPC endpoint that is up but never answers (R3): it takes each request, records its method and keeps the
 * connection open, the way an overloaded endpoint does. Only the caller's timeout ends a request to it.
 */
export async function silentRpc(): Promise<FakeRpc> {
  const methods: string[] = [];
  const server: Server = createServer((req) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      const request = JSON.parse(body) as RpcRequest | RpcRequest[];
      for (const r of Array.isArray(request) ? request : [request]) methods.push(r.method);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    methods,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // The requests it never answered would keep it open.
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
