// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";

/// @notice Checks the contract against the known-answer files that packages/core generates and tests, so the
/// TypeScript core and the escrow cannot drift apart (seal format, call id, terms bounds).
contract CoreVectorsTest is Test {
    string internal constant DIR = "../packages/core/test/vectors/";
    RefundIfWrongEscrow internal escrow;

    function setUp() public {
        escrow = new RefundIfWrongEscrow(IERC20(address(0xdead)), address(0xbeef));
    }

    function _at(uint256 i, string memory key) internal pure returns (string memory) {
        return string.concat(".vectors[", vm.toString(i), "].", key);
    }

    function test_sealVectors() public view {
        string memory json = vm.readFile(string.concat(DIR, "seal-v1.json"));
        uint256 checked;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(i), "]")); i++) {
            // EVM vectors only: the id32 vector uses 32-byte ids, which only non-EVM adapters need.
            if (bytes(vm.parseJsonString(json, _at(i, "contract"))).length != 42) continue;
            bytes32 got = escrow.commitmentOf(
                vm.parseUint(vm.parseJsonString(json, _at(i, "chainId"))),
                vm.parseJsonAddress(json, _at(i, "contract")),
                vm.parseJsonAddress(json, _at(i, "publisher")),
                vm.parseJsonBytes32(json, _at(i, "callId")),
                vm.parseJsonAddress(json, _at(i, "feed")),
                uint8(vm.parseJsonUint(json, _at(i, "direction"))),
                vm.parseJsonBytes32(json, _at(i, "salt"))
            );
            assertEq(got, vm.parseJsonBytes32(json, _at(i, "commitment")), vm.parseJsonString(json, _at(i, "name")));
            checked++;
        }
        assertEq(checked, 9, "all EVM seal vectors checked");
    }

    function test_callIdVectors() public view {
        string memory json = vm.readFile(string.concat(DIR, "callid-v1.json"));
        uint256 checked;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(i), "]")); i++) {
            bytes32 got = escrow.callIdOf(
                vm.parseUint(vm.parseJsonString(json, _at(i, "chainId"))),
                vm.parseJsonAddress(json, _at(i, "escrow")),
                vm.parseJsonAddress(json, _at(i, "buyer")),
                vm.parseJsonBytes32(json, _at(i, "quoteId"))
            );
            assertEq(got, vm.parseJsonBytes32(json, _at(i, "callId")), vm.parseJsonString(json, _at(i, "name")));
            checked++;
        }
        assertEq(checked, 6, "all call id vectors checked");
    }

    function test_termsBoundsMatchTheCore() public view {
        string memory json = vm.readFile(string.concat(DIR, "terms-v1.json"));
        _bound(json, "amount", escrow.MIN_AMOUNT(), escrow.MAX_AMOUNT());
        _bound(json, "horizon", escrow.MIN_HORIZON(), escrow.MAX_HORIZON());
        _bound(json, "sealWindow", escrow.MIN_SEAL_WINDOW(), escrow.MAX_SEAL_WINDOW());
        _bound(json, "maxGap", escrow.MIN_MAX_GAP(), escrow.MAX_MAX_GAP());
        _bound(json, "revealWindow", escrow.MIN_REVEAL_WINDOW(), escrow.MAX_REVEAL_WINDOW());
        _bound(json, "settleWindow", escrow.MIN_SETTLE_WINDOW(), escrow.MAX_SETTLE_WINDOW());
        _bound(json, "flatBandBps", 0, escrow.MAX_FLAT_BAND_BPS());
    }

    function _bound(string memory json, string memory key, uint256 min, uint256 max) internal pure {
        assertEq(vm.parseJsonUint(json, string.concat(".bounds.", key, ".min")), min, string.concat(key, ".min"));
        assertEq(vm.parseJsonUint(json, string.concat(".bounds.", key, ".max")), max, string.concat(key, ".max"));
    }
}
