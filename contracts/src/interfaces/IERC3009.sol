// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title EIP-3009 receiveWithAuthorization (the part the escrow uses)
/// @author HUMANOID-TRADERS / RUNECLAW
/// @notice Implemented by Circle's FiatToken v2, including test USDC on Base Sepolia. The token only executes the
/// authorization when `to == msg.sender`, so nobody but the escrow can spend a buyer's signed authorization.
interface IERC3009 {
    /// @notice Moves `value` from `from` to `to` (the caller) using `from`'s signed authorization.
    /// @param from The payer who signed the authorization.
    /// @param to The payee; must be the caller.
    /// @param value Amount in token base units.
    /// @param validAfter The authorization is valid only after this time.
    /// @param validBefore The authorization is valid only before this time.
    /// @param nonce Unique per payer; the escrow requires it to equal the call id.
    /// @param v Signature v.
    /// @param r Signature r.
    /// @param s Signature s.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}
