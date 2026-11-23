import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytes32Word, bytesToHex, concatBytes, idWord, uintWord, type Hex } from './bytes.ts';

export interface CallIdInput {
  chainId: bigint;
  /** The escrow contract. */
  escrow: Hex;
  buyer: Hex;
  /** Unique per quote, chosen by the seller's server. */
  quoteId: Hex;
}

/**
 * callId = keccak256(word(chainId) ‖ word(escrow) ‖ word(buyer) ‖ quoteId)
 *
 * Equal to `keccak256(abi.encode(block.chainid, address(this), buyer, quoteId))` in the escrow contract. Because the
 * buyer is part of the id, nobody can take another buyer's call id first. The same value is the EIP-3009 nonce.
 */
export function deriveCallId(input: CallIdInput): Hex {
  return bytesToHex(
    keccak_256(
      concatBytes(
        uintWord(input.chainId, 'chainId'),
        idWord(input.escrow, 'escrow'),
        idWord(input.buyer, 'buyer'),
        bytes32Word(input.quoteId, 'quoteId'),
      ),
    ),
  );
}
