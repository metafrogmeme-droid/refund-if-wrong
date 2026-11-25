// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {MockPriceFeed} from "../src/mocks/MockPriceFeed.sol";

/// @notice Checks the contract against the known-answer files that packages/core generates and tests, so the
/// TypeScript core and the escrow cannot drift apart (seal format, call id, terms bounds, EIP-712 quote digest,
/// scoring and price checks).
contract CoreVectorsTest is Test {
    string internal constant DIR = "../packages/core/test/vectors/";
    RefundIfWrongEscrow internal escrow;

    function setUp() public {
        escrow = new RefundIfWrongEscrow(
            IERC20(address(0xdead)), address(0xbeef), address(0xcafe), address(0xf00d), _feedConfigs()
        );
    }

    function _feedConfigs() internal returns (RefundIfWrongEscrow.FeedConfig[] memory c) {
        c = new RefundIfWrongEscrow.FeedConfig[](1);
        c[0] = RefundIfWrongEscrow.FeedConfig({
            feed: address(new MockPriceFeed(address(0xfeed), "STOCK-A / USD")),
            minAnswer: 1,
            maxAnswer: type(int128).max
        });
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

    /// The escrow's EIP-712 quote digest equals viem's hashTypedData for the same domain and message.
    function test_quoteEip712Vectors() public {
        string memory json = vm.readFile(string.concat(DIR, "quote-eip712-v1.json"));
        vm.chainId(vm.parseUint(vm.parseJsonString(json, ".domain.chainId")));
        address at = vm.parseJsonAddress(json, ".domain.verifyingContract");
        deployCodeTo(
            "RefundIfWrongEscrow.sol:RefundIfWrongEscrow",
            abi.encode(IERC20(address(0xdead)), address(0xbeef), address(0xcafe), address(0xf00d), _feedConfigs()),
            at
        );
        RefundIfWrongEscrow e = RefundIfWrongEscrow(at);
        uint256 checked;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(i), "]")); i++) {
            RefundIfWrongEscrow.Quote memory q = RefundIfWrongEscrow.Quote({
                buyer: vm.parseJsonAddress(json, _at(i, "buyer")),
                quoteId: vm.parseJsonBytes32(json, _at(i, "quoteId")),
                expiry: uint64(_uint(json, _at(i, "expiry"))),
                terms: RefundIfWrongEscrow.Terms({
                    amount: uint128(_uint(json, _at(i, "terms.amount"))),
                    horizon: uint32(_uint(json, _at(i, "terms.horizon"))),
                    sealWindow: uint32(_uint(json, _at(i, "terms.sealWindow"))),
                    maxGap: uint32(_uint(json, _at(i, "terms.maxGap"))),
                    revealWindow: uint32(_uint(json, _at(i, "terms.revealWindow"))),
                    settleWindow: uint32(_uint(json, _at(i, "terms.settleWindow"))),
                    flatBandBps: uint16(_uint(json, _at(i, "terms.flatBandBps")))
                })
            });
            assertEq(
                e.quoteDigest(q), vm.parseJsonBytes32(json, _at(i, "digest")), vm.parseJsonString(json, _at(i, "name"))
            );
            checked++;
        }
        assertEq(checked, 3, "all quote vectors checked");
    }

    function _uint(string memory json, string memory key) internal pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, key));
    }

    function _int(string memory json, string memory key) internal pure returns (int256) {
        return vm.parseInt(vm.parseJsonString(json, key));
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// Every score case computed by packages/core gives the same outcome in the contract.
    function test_rulesScoreVectors() public view {
        string memory json = vm.readFile(string.concat(DIR, "rules-v1.json"));
        uint256 checked;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".score[", vm.toString(i), "]")); i++) {
            string memory at = string.concat(".score[", vm.toString(i), "].");
            RefundIfWrongEscrow.Outcome got = escrow.score(
                uint8(vm.parseJsonUint(json, string.concat(at, "direction"))),
                _int(json, string.concat(at, "entry")),
                _int(json, string.concat(at, "exit")),
                _uint(json, string.concat(at, "flatBandBps"))
            );
            string memory want = vm.parseJsonString(json, string.concat(at, "outcome"));
            RefundIfWrongEscrow.Outcome expected = _eq(want, "HIT")
                ? RefundIfWrongEscrow.Outcome.Hit
                : _eq(want, "MISS") ? RefundIfWrongEscrow.Outcome.Miss : RefundIfWrongEscrow.Outcome.Flat;
            assertEq(uint8(got), uint8(expected), vm.parseJsonString(json, string.concat(at, "name")));
            checked++;
        }
        assertEq(checked, 106, "all score vectors checked");
    }

    /// Every price-check case computed by packages/core gives the same verdict (and VOID reason) in the contract.
    function test_rulesPriceVectors() public view {
        string memory json = vm.readFile(string.concat(DIR, "rules-v1.json"));
        string[7] memory names =
            ["OK", "NonPositive", "Overflow", "StaleRound", "FutureTimestamp", "Stalled", "OutOfBounds"];
        uint256 checked;
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".price[", vm.toString(i), "]")); i++) {
            string memory at = string.concat(".price[", vm.toString(i), "].");
            RefundIfWrongEscrow.Round memory r = RefundIfWrongEscrow.Round({
                roundId: uint80(_uint(json, string.concat(at, "round.roundId"))),
                answer: _int(json, string.concat(at, "round.answer")),
                startedAt: 0,
                updatedAt: _uint(json, string.concat(at, "round.updatedAt")),
                answeredInRound: uint80(_uint(json, string.concat(at, "round.answeredInRound")))
            });
            string memory want = vm.parseJsonString(json, string.concat(at, "expected"));
            string memory name = vm.parseJsonString(json, string.concat(at, "name"));
            try escrow.checkPrice(
                r,
                _uint(json, string.concat(at, "referenceTime")),
                _uint(json, string.concat(at, "maxGap")),
                _uint(json, string.concat(at, "now")),
                _int(json, string.concat(at, "minAnswer")),
                _int(json, string.concat(at, "maxAnswer"))
            ) returns (
                bool ok, RefundIfWrongEscrow.VoidReason reason, int256 price
            ) {
                assertFalse(_eq(want, "ProofError"), string.concat(name, ": expected a revert"));
                assertEq(names[uint8(reason)], want, name);
                assertEq(ok, _eq(want, "OK"), name);
                assertEq(price, _int(json, string.concat(at, "price")), name);
            } catch (bytes memory err) {
                assertTrue(_eq(want, "ProofError"), string.concat(name, ": unexpected revert"));
                assertEq(bytes4(err), RefundIfWrongEscrow.RoundBeforeReference.selector, name);
            }
            checked++;
        }
        assertEq(checked, 19, "all price vectors checked");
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
