// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";

/// @notice Test-only feed whose rounds can be set to anything, to exercise every VOID reason and malformed proof.
contract BadFeed is IAggregatorV3 {
    struct R {
        int256 answer;
        uint256 updatedAt;
        uint80 answeredInRound;
        bool set;
    }

    mapping(uint80 roundId => R round) internal _rounds;
    uint80 public latest;
    /// @dev When non-zero, every read reports this round id instead of the requested one.
    uint80 public reportedIdOverride;

    error NoSuchRound(uint80 roundId);

    function setRound(uint80 roundId, int256 answer, uint256 updatedAt, uint80 answeredInRound) external {
        _rounds[roundId] = R({answer: answer, updatedAt: updatedAt, answeredInRound: answeredInRound, set: true});
        if (roundId > latest) latest = roundId;
    }

    function setReportedIdOverride(uint80 roundId) external {
        reportedIdOverride = roundId;
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function description() external pure returns (string memory) {
        return "test-only feed";
    }

    function version() external pure returns (uint256) {
        return 1;
    }

    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80) {
        return _read(roundId);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return _read(latest);
    }

    function _read(uint80 roundId) internal view returns (uint80, int256, uint256, uint256, uint80) {
        R memory r = _rounds[roundId];
        if (!r.set) revert NoSuchRound(roundId);
        uint80 reported = reportedIdOverride == 0 ? roundId : reportedIdOverride;
        return (reported, r.answer, r.updatedAt, r.updatedAt, r.answeredInRound);
    }
}
