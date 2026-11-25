import { BaseError, ContractFunctionRevertedError } from 'viem';

export type AdapterErrorKind =
  /** The adapter refused the input before sending anything. */
  | 'input'
  /** The adapter is missing what the call needs (e.g. a wallet for a write). */
  | 'config'
  /** The RPC endpoint reports a different chain than configured. */
  | 'chain'
  /** The contract rejected the call (decoded from the simulation, before any transaction is sent). */
  | 'revert'
  /** The transaction was mined but failed. */
  | 'failed';

export class AdapterError extends Error {
  override readonly name = 'AdapterError';
  readonly kind: AdapterErrorKind;
  /** For `revert`: the contract's custom error name (e.g. `TooEarly`) and its arguments. */
  readonly contractError: { name: string; args: readonly unknown[] } | undefined;
  constructor(
    kind: AdapterErrorKind,
    message: string,
    contractError?: { name: string; args: readonly unknown[] },
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.kind = kind;
    this.contractError = contractError;
  }
}

/** Turns a viem contract revert into an `AdapterError` with the decoded custom error. Other errors pass through. */
export function decodeRevert(error: unknown): unknown {
  if (!(error instanceof BaseError)) return error;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError)) return error;
  // An error from another contract (e.g. the token) is not in the escrow's ABI: keep its 4-byte selector.
  const name = reverted.data?.errorName ?? reverted.reason ?? reverted.signature ?? 'unknown';
  const args = reverted.data?.args ?? [];
  return new AdapterError('revert', `the escrow rejected the call: ${name}`, { name, args }, { cause: error });
}
