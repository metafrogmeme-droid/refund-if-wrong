// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Chainlink-style AggregatorV3 price feed (the read functions the escrow uses)
/// @author HUMANOID-TRADERS / RUNECLAW
/// @notice The public AggregatorV3 read interface. The escrow reads rounds through it; the MVP's feeds are
/// MockPriceFeed contracts with synthetic demo prices.
interface IAggregatorV3 {
    /// @notice Number of decimals in the answer.
    /// @return The decimals.
    function decimals() external view returns (uint8);

    /// @notice Human-readable description of the feed.
    /// @return The description.
    function description() external view returns (string memory);

    /// @notice Interface version.
    /// @return The version.
    function version() external view returns (uint256);

    /// @notice One historical round.
    /// @param roundId The round to read.
    /// @return roundId_ The round id.
    /// @return answer The price.
    /// @return startedAt When the round started.
    /// @return updatedAt When the answer was last updated.
    /// @return answeredInRound The round in which the answer was computed.
    function getRoundData(uint80 roundId)
        external
        view
        returns (uint80 roundId_, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    /// @notice The latest round.
    /// @return roundId The round id.
    /// @return answer The price.
    /// @return startedAt When the round started.
    /// @return updatedAt When the answer was last updated.
    /// @return answeredInRound The round in which the answer was computed.
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
