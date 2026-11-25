// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IAggregatorV3} from "../interfaces/IAggregatorV3.sol";

/// @title Mock price feed (synthetic demo prices, not market data)
/// @author HUMANOID-TRADERS / RUNECLAW
/// @notice MOCK FEED for the Base Sepolia hackathon demo. Its prices are synthetic and are not market data.
/// Testnet or local only. Unaudited.
/// @dev Append-only: only PUSHER can add a round, every round is stamped with block.timestamp (so nothing can be
/// backdated or dated in the future), ids count up from 1, and no round can be changed afterwards. The pusher is a
/// separate key from the seller. A pusher can still choose the prices; that trust is a disclosed demo limitation
/// (docs/THREAT_MODEL.md T3a).
contract MockPriceFeed is IAggregatorV3 {
    struct StoredRound {
        int256 answer;
        uint64 updatedAt;
    }

    // A clear "not market data" label matters more than the few gas a shorter string would save.
    // solhint-disable gas-small-strings
    /// @notice Prefix of every description, so the mock label cannot be dropped.
    string public constant LABEL_PREFIX = "MOCK FEED (synthetic, not market data): ";
    // solhint-enable gas-small-strings
    /// @notice The only account that can add rounds.
    address public immutable PUSHER;
    /// @notice Id of the latest round; 0 before the first push.
    uint80 public latestRound;

    string private _label;
    mapping(uint80 roundId => StoredRound round) private _rounds;

    /// @notice A round was added.
    /// @param roundId The new round's id.
    /// @param answer The synthetic price.
    /// @param updatedAt The block time it was stamped with.
    event RoundPushed(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    error ZeroAddress();
    error BadLabel();
    error NotPusher();
    error BadAnswer(int256 answer);
    error NoSuchRound(uint80 roundId);
    error NoRounds();

    /// @notice Creates an empty mock feed.
    /// @param pusher The account that may add rounds (not the seller).
    /// @param label A neutral label such as "STOCK-A / USD", 1 to 32 bytes.
    // Deliberately not payable: the mock has no way to return ETH, so ETH sent at deployment would be locked.
    // nosemgrep: solidity.performance.non-payable-constructor.non-payable-constructor
    constructor(address pusher, string memory label) {
        if (pusher == address(0)) revert ZeroAddress();
        if (bytes(label).length == 0 || bytes(label).length > 32) revert BadLabel();
        PUSHER = pusher;
        _label = label;
    }

    /// @notice Adds a round with a synthetic price, stamped with the current block time.
    /// @param answer The price, 8 decimals, between 1 and the int128 maximum.
    /// @return roundId The new round's id.
    function push(int256 answer) external returns (uint80 roundId) {
        if (msg.sender != PUSHER) revert NotPusher();
        if (answer <= 0 || answer > type(int128).max) revert BadAnswer(answer);
        roundId = ++latestRound;
        uint64 updatedAt = SafeCast.toUint64(block.timestamp);
        _rounds[roundId] = StoredRound({answer: answer, updatedAt: updatedAt});
        emit RoundPushed(roundId, answer, updatedAt);
    }

    /// @inheritdoc IAggregatorV3
    function decimals() external pure returns (uint8) {
        return 8;
    }

    /// @inheritdoc IAggregatorV3
    function description() external view returns (string memory) {
        return string.concat(LABEL_PREFIX, _label);
    }

    /// @inheritdoc IAggregatorV3
    function version() external pure returns (uint256) {
        return 1;
    }

    /// @inheritdoc IAggregatorV3
    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80) {
        if (roundId == 0 || roundId > latestRound) revert NoSuchRound(roundId);
        return _view(roundId);
    }

    /// @inheritdoc IAggregatorV3
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        if (latestRound == 0) revert NoRounds();
        return _view(latestRound);
    }

    function _view(uint80 roundId) private view returns (uint80, int256, uint256, uint256, uint80) {
        StoredRound storage r = _rounds[roundId];
        return (roundId, r.answer, r.updatedAt, r.updatedAt, roundId);
    }
}
