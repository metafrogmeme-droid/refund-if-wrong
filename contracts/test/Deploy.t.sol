// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {MockPriceFeed} from "../src/mocks/MockPriceFeed.sol";
import {MockUSDC3009} from "./mocks/MockUSDC.sol";

/// @notice The deploy script: allowed chains only, the fixed test USDC on Base Sepolia, separate roles, and the
/// resulting escrow configuration.
contract DeployTest is Test {
    Deploy internal script;
    MockUSDC3009 internal usdc;
    address internal seller = makeAddr("seller");
    address internal quoteSigner = makeAddr("quoteSigner");
    address internal pusher = makeAddr("pusher");
    address internal owner = makeAddr("owner");

    function setUp() public {
        script = new Deploy();
        usdc = new MockUSDC3009();
    }

    function _config() internal view returns (Deploy.Config memory c) {
        string[] memory labels = new string[](2);
        labels[0] = "STOCK-A / USD";
        labels[1] = "STOCK-B / USD";
        c = Deploy.Config({
            usdc: address(usdc),
            seller: seller,
            quoteSigner: quoteSigner,
            pusher: pusher,
            owner: owner,
            labels: labels,
            minAnswer: 1e6,
            maxAnswer: 1e14
        });
    }

    function _assertDeployment(RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds, address token) internal view {
        assertEq(address(escrow.USDC()), token);
        assertEq(escrow.SELLER(), seller);
        assertEq(escrow.QUOTE_SIGNER(), quoteSigner);
        assertEq(escrow.owner(), owner);
        address[] memory listed = escrow.feeds();
        assertEq(listed.length, feeds.length);
        for (uint256 i = 0; i < feeds.length; ++i) {
            assertEq(listed[i], address(feeds[i]));
            assertEq(feeds[i].PUSHER(), pusher);
            (bool ok, int256 minAnswer, int256 maxAnswer) = escrow.feedBounds(address(feeds[i]));
            assertTrue(ok);
            assertEq(minAnswer, 1e6);
            assertEq(maxAnswer, 1e14);
        }
    }

    function test_deploysOnLocalChain() public {
        (RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) = script.deploy(_config());
        assertEq(feeds.length, 2);
        _assertDeployment(escrow, feeds, address(usdc));
        assertEq(feeds[0].description(), "MOCK FEED (synthetic, not market data): STOCK-A / USD");
        assertEq(feeds[1].description(), "MOCK FEED (synthetic, not market data): STOCK-B / USD");
    }

    function test_refusesEveryOtherChain() public {
        uint256[6] memory ids = [uint256(1), 8453, 10, 42_161, 11_155_111, 84_531];
        Deploy.Config memory c = _config();
        for (uint256 i = 0; i < ids.length; ++i) {
            vm.chainId(ids[i]);
            vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, ids[i]));
            script.deploy(c);
            vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, ids[i]));
            script.readConfig();
        }
    }

    function test_baseSepoliaUsesCircleTestUsdcOnly() public {
        vm.chainId(84_532);
        address circle = script.BASE_SEPOLIA_USDC();
        Deploy.Config memory c = _config();
        vm.expectRevert(abi.encodeWithSelector(Deploy.WrongToken.selector, address(usdc)));
        script.deploy(c);

        c.usdc = circle;
        vm.expectRevert(abi.encodeWithSelector(Deploy.NoTokenCode.selector, circle));
        script.deploy(c);

        vm.etch(circle, address(usdc).code); // stand-in code so the escrow can be deployed in this test
        (RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) = script.deploy(c);
        _assertDeployment(escrow, feeds, circle);
    }

    function test_refusesSharedRoles() public {
        Deploy.Config memory c = _config();
        c.pusher = seller;
        vm.expectRevert(Deploy.RolesNotSeparate.selector);
        script.deploy(c);

        c = _config();
        c.quoteSigner = seller;
        vm.expectRevert(Deploy.RolesNotSeparate.selector);
        script.deploy(c);

        c = _config();
        c.pusher = quoteSigner;
        vm.expectRevert(Deploy.RolesNotSeparate.selector);
        script.deploy(c);
    }

    function test_refusesTokenWithoutCode() public {
        Deploy.Config memory c = _config();
        c.usdc = makeAddr("notAToken");
        vm.expectRevert(abi.encodeWithSelector(Deploy.NoTokenCode.selector, c.usdc));
        script.deploy(c);
    }

    // A revert inside the broadcast leaves it open for the rest of the test, so each case is its own test.
    function test_escrowRejectsNoFeeds() public {
        Deploy.Config memory c = _config();
        c.labels = new string[](0);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadFeedConfig.selector, 0));
        script.deploy(c);
    }

    function test_escrowRejectsNineFeeds() public {
        Deploy.Config memory c = _config();
        c.labels = new string[](9);
        for (uint256 i = 0; i < 9; ++i) {
            c.labels[i] = "STOCK-X / USD";
        }
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadFeedConfig.selector, 9));
        script.deploy(c);
    }

    function test_escrowRejectsBadBounds() public {
        Deploy.Config memory c = _config();
        c.minAnswer = 0;
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadFeedConfig.selector, 0));
        script.deploy(c);
    }

    /// @dev The only test that touches the process environment, so no other test can race it.
    function test_runReadsTheEnvironment() public {
        vm.setEnv("USDC", vm.toString(address(usdc)));
        vm.setEnv("SELLER", vm.toString(seller));
        vm.setEnv("QUOTE_SIGNER", vm.toString(quoteSigner));
        vm.setEnv("PUSHER", vm.toString(pusher));
        vm.setEnv("OWNER", vm.toString(owner));
        vm.setEnv("FEED_LABELS", "STOCK-A / USD,STOCK-B / USD");
        vm.setEnv("FEED_MIN_ANSWER", "1000000");
        vm.setEnv("FEED_MAX_ANSWER", "100000000000000");
        (RefundIfWrongEscrow escrow, MockPriceFeed[] memory feeds) = script.run();
        _assertDeployment(escrow, feeds, address(usdc));
        assertEq(feeds[1].description(), "MOCK FEED (synthetic, not market data): STOCK-B / USD");

        // On Base Sepolia the USDC variable is ignored: the script always uses Circle's test USDC.
        vm.chainId(84_532);
        assertEq(script.readConfig().usdc, script.BASE_SEPOLIA_USDC());
    }
}
