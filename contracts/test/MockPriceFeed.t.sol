// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockPriceFeed} from "../src/mocks/MockPriceFeed.sol";

contract MockPriceFeedTest is Test {
    MockPriceFeed internal feed;
    address internal pusher = makeAddr("pusher");

    function setUp() public {
        vm.warp(1_000_000);
        feed = new MockPriceFeed(pusher, "STOCK-A / USD");
    }

    function test_constructor_checksPusherAndLabel() public {
        vm.expectRevert(MockPriceFeed.ZeroAddress.selector);
        new MockPriceFeed(address(0), "STOCK-A / USD");
        vm.expectRevert(MockPriceFeed.BadLabel.selector);
        new MockPriceFeed(pusher, "");
        vm.expectRevert(MockPriceFeed.BadLabel.selector);
        new MockPriceFeed(pusher, "123456789012345678901234567890123"); // 33 bytes
    }

    function test_description_alwaysCarriesTheMockLabel() public view {
        assertEq(feed.description(), "MOCK FEED (synthetic, not market data): STOCK-A / USD");
        assertEq(feed.decimals(), 8);
        assertEq(feed.version(), 1);
        assertEq(feed.PUSHER(), pusher);
    }

    function test_push_appendsRoundsStampedWithBlockTime() public {
        vm.expectEmit(address(feed));
        emit MockPriceFeed.RoundPushed(1, 100e8, 1_000_000);
        vm.prank(pusher);
        assertEq(feed.push(100e8), 1);
        vm.warp(1_000_060);
        vm.prank(pusher);
        assertEq(feed.push(101e8), 2);

        (uint80 id, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredIn) = feed.getRoundData(1);
        assertEq(id, 1);
        assertEq(answer, 100e8);
        assertEq(startedAt, 1_000_000);
        assertEq(updatedAt, 1_000_000);
        assertEq(answeredIn, 1);
        (id, answer,, updatedAt,) = feed.latestRoundData();
        assertEq(id, 2);
        assertEq(answer, 101e8);
        assertEq(updatedAt, 1_000_060);
        assertEq(feed.latestRound(), 2);
    }

    function test_push_onlyPusherAndOnlySaneAnswers() public {
        vm.expectRevert(MockPriceFeed.NotPusher.selector);
        feed.push(100e8);
        vm.startPrank(pusher);
        vm.expectRevert(abi.encodeWithSelector(MockPriceFeed.BadAnswer.selector, int256(0)));
        feed.push(0);
        vm.expectRevert(abi.encodeWithSelector(MockPriceFeed.BadAnswer.selector, int256(-1)));
        feed.push(-1);
        int256 tooBig = int256(type(int128).max) + 1;
        vm.expectRevert(abi.encodeWithSelector(MockPriceFeed.BadAnswer.selector, tooBig));
        feed.push(tooBig);
        feed.push(type(int128).max);
        vm.stopPrank();
    }

    function test_reads_revertForMissingRounds() public {
        vm.expectRevert(MockPriceFeed.NoRounds.selector);
        feed.latestRoundData();
        vm.expectRevert(abi.encodeWithSelector(MockPriceFeed.NoSuchRound.selector, uint80(0)));
        feed.getRoundData(0);
        vm.prank(pusher);
        feed.push(100e8);
        vm.expectRevert(abi.encodeWithSelector(MockPriceFeed.NoSuchRound.selector, uint80(2)));
        feed.getRoundData(2);
    }

    function testFuzz_roundsAreAppendOnlyAndTimeOrdered(uint256 a, uint256 b, uint32 gap) public {
        int256 first = int256(bound(a, 1, uint256(int256(type(int128).max))));
        int256 second = int256(bound(b, 1, uint256(int256(type(int128).max))));
        vm.prank(pusher);
        feed.push(first);
        vm.warp(block.timestamp + gap);
        vm.prank(pusher);
        feed.push(second);
        (, int256 a1,, uint256 t1,) = feed.getRoundData(1);
        (, int256 a2,, uint256 t2,) = feed.getRoundData(2);
        assertEq(a1, first, "round 1 unchanged");
        assertEq(a2, second);
        assertLe(t1, t2, "timestamps never go backwards");
    }
}
