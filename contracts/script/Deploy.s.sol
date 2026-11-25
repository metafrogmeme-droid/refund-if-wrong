// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Script, console} from "forge-std/Script.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {MockPriceFeed} from "../src/mocks/MockPriceFeed.sol";

/// @title Deploys the escrow and its labelled mock price feeds
/// @author HUMANOID-TRADERS / RUNECLAW
/// @notice For a human to run, with a local encrypted keystore (docs/DEPLOY.md). It never reads a private key.
/// Base Sepolia (84532) or a local anvil chain (31337) only: any other chain id, mainnet included, stops the script
/// before anything is sent. Testnet demo with test USDC only. Unaudited.
contract Deploy is Script {
    uint256 public constant BASE_SEPOLIA = 84_532;
    uint256 public constant LOCAL = 31_337;
    /// @notice Circle's test USDC on Base Sepolia. On that chain the escrow can use no other token.
    address public constant BASE_SEPOLIA_USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    /// @notice Default bounds for the mock feeds' synthetic answers (8 decimals): 0.01 to 1,000,000.00.
    int256 public constant DEFAULT_MIN_ANSWER = 1e6;
    int256 public constant DEFAULT_MAX_ANSWER = 1e14;

    /// @notice Everything the deployment needs. Addresses only: the seller, quote signer and pusher keys stay with
    /// their owners, and the deployer signs through Foundry's keystore.
    struct Config {
        address usdc;
        address seller;
        address quoteSigner;
        address pusher;
        address owner;
        string[] labels;
        int256 minAnswer;
        int256 maxAnswer;
    }

    error ChainNotAllowed(uint256 chainId);
    error WrongToken(address usdc);
    error NoTokenCode(address usdc);
    error RolesNotSeparate();

    /// @notice Reads the configuration from the environment and deploys.
    /// @return escrow The escrow.
    /// @return feeds The mock feeds, in the order of FEED_LABELS.
    function run() external returns (RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) {
        return deploy(readConfig());
    }

    /// @notice SELLER, QUOTE_SIGNER, PUSHER and OWNER are required. USDC is required on a local chain and ignored on
    /// Base Sepolia. FEED_LABELS (comma-separated, default "STOCK-A / USD"), FEED_MIN_ANSWER and FEED_MAX_ANSWER are
    /// optional.
    /// @return c The configuration.
    function readConfig() public view returns (Config memory c) {
        _checkChain();
        string[] memory defaultLabels = new string[](1);
        defaultLabels[0] = "STOCK-A / USD";
        c.usdc = block.chainid == BASE_SEPOLIA ? BASE_SEPOLIA_USDC : vm.envAddress("USDC");
        c.seller = vm.envAddress("SELLER");
        c.quoteSigner = vm.envAddress("QUOTE_SIGNER");
        c.pusher = vm.envAddress("PUSHER");
        c.owner = vm.envAddress("OWNER");
        c.labels = vm.envOr("FEED_LABELS", ",", defaultLabels);
        c.minAnswer = vm.envOr("FEED_MIN_ANSWER", DEFAULT_MIN_ANSWER);
        c.maxAnswer = vm.envOr("FEED_MAX_ANSWER", DEFAULT_MAX_ANSWER);
    }

    /// @notice Deploys one MockPriceFeed per label (all pushed by `c.pusher`), then the escrow with those feeds.
    /// @param c The configuration.
    /// @return escrow The escrow.
    /// @return feeds The mock feeds, in label order.
    function deploy(Config memory c) public returns (RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) {
        _checkChain();
        if (block.chainid == BASE_SEPOLIA) {
            if (c.usdc != BASE_SEPOLIA_USDC) revert WrongToken(c.usdc);
        }
        if (c.usdc.code.length == 0) revert NoTokenCode(c.usdc);
        // Separate keys (docs/THREAT_MODEL.md T3a, T10): the pusher sets the mock prices, so it must not be the seller.
        if (c.seller == c.quoteSigner || c.seller == c.pusher || c.quoteSigner == c.pusher) revert RolesNotSeparate();

        uint256 n = c.labels.length;
        feeds = new MockPriceFeed[](n);
        RefundIfWrongEscrow.FeedConfig[] memory configs = new RefundIfWrongEscrow.FeedConfig[](n);

        vm.startBroadcast();
        for (uint256 i = 0; i < n;) {
            feeds[i] = new MockPriceFeed(c.pusher, c.labels[i]);
            configs[i] = RefundIfWrongEscrow.FeedConfig({
                feed: address(feeds[i]), minAnswer: c.minAnswer, maxAnswer: c.maxAnswer
            });
            unchecked {
                ++i; // i < n
            }
        }
        // The escrow checks the feed list (1 to 8 entries, sane bounds) and reverts on anything else.
        escrow = new RefundIfWrongEscrow(IERC20(c.usdc), c.seller, c.quoteSigner, c.owner, configs);
        vm.stopBroadcast();

        _log(c, escrow, feeds);
    }

    function _checkChain() private view {
        bool allowed = block.chainid == BASE_SEPOLIA || block.chainid == LOCAL;
        if (!allowed) revert ChainNotAllowed(block.chainid);
    }

    /// @dev Prints what docs/DEPLOY.md asks Patrick to record in deployments/<chain>.json.
    function _log(Config memory c, RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) private view {
        console.log("chainId", block.chainid);
        console.log("escrow", address(escrow));
        console.log("usdc", c.usdc);
        console.log("seller", c.seller);
        console.log("quoteSigner", c.quoteSigner);
        console.log("pusher", c.pusher);
        console.log("owner", c.owner);
        uint256 n = feeds.length;
        for (uint256 i = 0; i < n;) {
            console.log("feed", address(feeds[i]), c.labels[i]);
            unchecked {
                ++i; // i < n
            }
        }
        console.log("deployBlock (lower bound)", block.number);
    }
}
