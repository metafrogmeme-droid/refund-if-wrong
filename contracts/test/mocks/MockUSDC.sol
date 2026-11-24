// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only stand-in for test USDC: 6 decimals, anyone can mint. Never deployed.
contract MockUSDC is ERC20 {
    constructor() ERC20("Mock test USDC", "mUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Test-only token that burns 1% of every transfer, to check the escrow's received-amount guard.
contract FeeOnTransferToken is MockUSDC {
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

interface IWithdraw {
    function withdraw() external returns (uint256);
}

/// @notice Test-only token that calls back into the escrow during a transfer, to check the reentrancy guard.
contract ReentrantToken is MockUSDC {
    address public target;

    function arm(address target_) external {
        target = target_;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        address t = target;
        if (t != address(0) && from == t) {
            target = address(0);
            IWithdraw(t).withdraw();
        }
    }
}
