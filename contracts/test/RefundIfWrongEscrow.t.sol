// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {FeeOnTransferToken, MockUSDC, ReentrantToken} from "./mocks/MockUSDC.sol";

contract RefundIfWrongEscrowTest is Test {
    RefundIfWrongEscrow internal escrow;
    MockUSDC internal usdc;

    address internal seller = makeAddr("seller");
    address internal buyer = makeAddr("buyer");
    address internal stranger = makeAddr("stranger");
    address internal feed = makeAddr("feed");
    bytes32 internal constant SALT = keccak256("salt");
    bytes32 internal constant QUOTE = keccak256("quote-1");
    uint256 internal constant T0 = 1_000_000;
    uint256 internal constant START_BALANCE = 1000e6;

    uint8 internal constant UP = 1;
    uint8 internal constant DOWN = 2;

    function setUp() public {
        vm.warp(T0);
        usdc = new MockUSDC();
        escrow = new RefundIfWrongEscrow(usdc, seller);
        usdc.mint(buyer, START_BALANCE);
        vm.prank(buyer);
        usdc.approve(address(escrow), type(uint256).max);
    }

    // ----------------------------------------------------------------------------------------------- helpers

    /// @dev The core's DEFAULT_TERMS (packages/core/src/terms.ts).
    function _terms() internal pure returns (RefundIfWrongEscrow.Terms memory) {
        return RefundIfWrongEscrow.Terms({
            amount: 1e6,
            horizon: 30 minutes,
            sealWindow: 10 minutes,
            maxGap: 1 hours,
            revealWindow: 1 hours,
            settleWindow: 1 days,
            flatBandBps: 10
        });
    }

    function _deposit() internal returns (bytes32 callId) {
        vm.prank(buyer);
        callId = escrow.deposit(QUOTE, _terms());
    }

    function _commitment(bytes32 callId, uint8 direction) internal view returns (bytes32) {
        return escrow.commitmentOf(block.chainid, address(escrow), seller, callId, feed, direction, SALT);
    }

    function _sealed() internal returns (bytes32 callId) {
        callId = _deposit();
        bytes32 c = _commitment(callId, UP); // compute first: vm.prank only covers the next call
        vm.prank(seller);
        escrow.seal(callId, c);
    }

    function _revealed() internal returns (bytes32 callId) {
        callId = _sealed();
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        escrow.reveal(callId, feed, UP, SALT);
    }

    function _assertBooks() internal view {
        assertEq(escrow.totalOpen() + escrow.totalOwed(), usdc.balanceOf(address(escrow)), "books");
    }

    // ----------------------------------------------------------------------------------------------- construction

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(RefundIfWrongEscrow.ZeroAddress.selector);
        new RefundIfWrongEscrow(IERC20(address(0)), seller);
        vm.expectRevert(RefundIfWrongEscrow.ZeroAddress.selector);
        new RefundIfWrongEscrow(usdc, address(0));
    }

    function test_constructor_setsImmutables() public view {
        assertEq(address(escrow.USDC()), address(usdc));
        assertEq(escrow.SELLER(), seller);
    }

    // ----------------------------------------------------------------------------------------------- deposit

    function test_deposit_holdsFundsAndRecordsCall() public {
        bytes32 expectedId = escrow.callIdOf(block.chainid, address(escrow), buyer, QUOTE);
        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Deposited(expectedId, buyer, QUOTE, 1e6);
        bytes32 callId = _deposit();

        assertEq(callId, expectedId);
        assertEq(usdc.balanceOf(address(escrow)), 1e6);
        assertEq(usdc.balanceOf(buyer), START_BALANCE - 1e6);
        assertEq(escrow.totalOpen(), 1e6);
        RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
        assertEq(e.buyer, buyer);
        assertEq(uint8(e.status), uint8(RefundIfWrongEscrow.Status.Paid));
        assertEq(e.paidAt, T0);
        assertEq(e.terms.amount, 1e6);
        assertEq(e.terms.flatBandBps, 10);
        assertEq(e.commitment, bytes32(0));
        _assertBooks();
    }

    function test_deposit_sameQuoteTwiceReverts() public {
        bytes32 callId = _deposit();
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AlreadyExists.selector, callId));
        escrow.deposit(QUOTE, _terms());
    }

    function test_deposit_callIdBindsTheBuyer() public {
        bytes32 a = _deposit();
        usdc.mint(stranger, 10e6);
        vm.startPrank(stranger);
        usdc.approve(address(escrow), type(uint256).max);
        bytes32 b = escrow.deposit(QUOTE, _terms());
        vm.stopPrank();
        assertTrue(a != b, "same quote, different buyer, different call id");
        assertEq(escrow.getEscrow(b).buyer, stranger);
    }

    function test_deposit_acceptsEveryBoundAndRejectsOnePast() public {
        uint256[2][7] memory bounds = [
            [escrow.MIN_AMOUNT(), escrow.MAX_AMOUNT()],
            [escrow.MIN_HORIZON(), escrow.MAX_HORIZON()],
            [escrow.MIN_SEAL_WINDOW(), escrow.MAX_SEAL_WINDOW()],
            [escrow.MIN_MAX_GAP(), escrow.MAX_MAX_GAP()],
            [escrow.MIN_REVEAL_WINDOW(), escrow.MAX_REVEAL_WINDOW()],
            [escrow.MIN_SETTLE_WINDOW(), escrow.MAX_SETTLE_WINDOW()],
            [uint256(0), escrow.MAX_FLAT_BAND_BPS()]
        ];
        string[7] memory names =
            ["amount", "horizon", "sealWindow", "maxGap", "revealWindow", "settleWindow", "flatBandBps"];
        uint256 n;
        for (uint256 field = 0; field < 7; field++) {
            for (uint256 side = 0; side < 2; side++) {
                uint256 edge = bounds[field][side];
                // The bound itself is accepted.
                vm.prank(buyer);
                escrow.deposit(bytes32(++n), _withField(field, edge));
                // One past it is rejected (below min only where min > 0).
                if (side == 1 || edge > 0) {
                    uint256 past = side == 0 ? edge - 1 : edge + 1;
                    vm.prank(buyer);
                    vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.InvalidTerms.selector, names[field]));
                    escrow.deposit(bytes32(++n), _withField(field, past));
                }
            }
        }
    }

    function _withField(uint256 field, uint256 value) internal pure returns (RefundIfWrongEscrow.Terms memory t) {
        t = _terms();
        if (field == 0) t.amount = uint128(value);
        else if (field == 1) t.horizon = uint32(value);
        else if (field == 2) t.sealWindow = uint32(value);
        else if (field == 3) t.maxGap = uint32(value);
        else if (field == 4) t.revealWindow = uint32(value);
        else if (field == 5) t.settleWindow = uint32(value);
        else t.flatBandBps = uint16(value);
    }

    function test_deposit_rejectsFeeOnTransferToken() public {
        FeeOnTransferToken fot = new FeeOnTransferToken();
        RefundIfWrongEscrow e2 = new RefundIfWrongEscrow(fot, seller);
        fot.mint(buyer, 10e6);
        vm.startPrank(buyer);
        fot.approve(address(e2), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AmountMismatch.selector, 1e6, 0.99e6));
        e2.deposit(QUOTE, _terms());
        vm.stopPrank();
    }

    function test_deposit_withoutAllowanceReverts() public {
        vm.prank(buyer);
        usdc.approve(address(escrow), 0);
        vm.prank(buyer);
        vm.expectRevert();
        escrow.deposit(QUOTE, _terms());
    }

    // ----------------------------------------------------------------------------------------------- seal

    function test_seal_recordsCommitmentAndDeadlines() public {
        bytes32 callId = _deposit();
        bytes32 c = _commitment(callId, UP);
        uint256 target = T0 + 30 minutes;
        uint256 revealBy = target + 1 hours + 1 hours;
        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Sealed(callId, c, T0, target, revealBy);
        vm.prank(seller);
        escrow.seal(callId, c);

        RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
        assertEq(uint8(e.status), uint8(RefundIfWrongEscrow.Status.Sealed));
        assertEq(e.commitment, c);
        assertEq(e.sealedAt, T0);
        (uint256 sealDeadline, uint256 t, uint256 rb, uint256 sb) = escrow.deadlines(callId);
        assertEq(sealDeadline, T0 + 10 minutes);
        assertEq(t, target);
        assertEq(rb, revealBy);
        assertEq(sb, revealBy + 1 days);
    }

    function test_seal_onlySeller() public {
        bytes32 callId = _deposit();
        bytes32 c = _commitment(callId, UP);
        vm.prank(stranger);
        vm.expectRevert(RefundIfWrongEscrow.NotSeller.selector);
        escrow.seal(callId, c);
        vm.prank(buyer);
        vm.expectRevert(RefundIfWrongEscrow.NotSeller.selector);
        escrow.seal(callId, c);
    }

    function test_seal_deadlineIsInclusive() public {
        bytes32 callId = _deposit();
        bytes32 c = _commitment(callId, UP);
        uint256 deadline = T0 + 10 minutes;
        vm.warp(deadline + 1);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooLate.selector, callId, deadline));
        escrow.seal(callId, c);
        vm.warp(deadline);
        vm.prank(seller);
        escrow.seal(callId, c);
    }

    function test_seal_rejectsUnknownAndWrongState() public {
        bytes32 unknown = keccak256("nope");
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.NotFound.selector, unknown));
        escrow.seal(unknown, bytes32(0));

        bytes32 callId = _sealed();
        vm.prank(seller);
        vm.expectRevert(
            abi.encodeWithSelector(RefundIfWrongEscrow.WrongState.selector, callId, RefundIfWrongEscrow.Status.Sealed)
        );
        escrow.seal(callId, bytes32(0));
    }

    function test_deadlines_beforeSealOnlySealDeadline() public {
        bytes32 callId = _deposit();
        (uint256 sealDeadline, uint256 target, uint256 revealBy, uint256 settleBy) = escrow.deadlines(callId);
        assertEq(sealDeadline, T0 + 10 minutes);
        assertEq(target, 0);
        assertEq(revealBy, 0);
        assertEq(settleBy, 0);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.NotFound.selector, bytes32(0)));
        escrow.deadlines(bytes32(0));
    }

    // ----------------------------------------------------------------------------------------------- reveal

    function test_reveal_opensTheCallAtTarget() public {
        bytes32 callId = _sealed();
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Revealed(callId, feed, UP, SALT);
        vm.prank(stranger); // anyone holding the opening may reveal
        escrow.reveal(callId, feed, UP, SALT);

        RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
        assertEq(uint8(e.status), uint8(RefundIfWrongEscrow.Status.Revealed));
        assertEq(e.feed, feed);
        assertEq(e.direction, UP);
        assertEq(e.revealedAt, target);
    }

    function test_reveal_window() public {
        bytes32 callId = _sealed();
        (, uint256 target, uint256 revealBy,) = escrow.deadlines(callId);
        vm.warp(target - 1);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooEarly.selector, callId, target));
        escrow.reveal(callId, feed, UP, SALT);
        vm.warp(revealBy + 1);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooLate.selector, callId, revealBy));
        escrow.reveal(callId, feed, UP, SALT);
        vm.warp(revealBy);
        escrow.reveal(callId, feed, UP, SALT);
    }

    function test_reveal_rejectsWrongOpenings() public {
        bytes32 callId = _sealed();
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        bytes memory bad = abi.encodeWithSelector(RefundIfWrongEscrow.BadOpening.selector, callId);
        vm.expectRevert(bad);
        escrow.reveal(callId, feed, DOWN, SALT);
        vm.expectRevert(bad);
        escrow.reveal(callId, feed, UP, keccak256("other salt"));
        vm.expectRevert(bad);
        escrow.reveal(callId, stranger, UP, SALT);
    }

    function test_reveal_rejectsInvalidDirectionEvenIfItMatchesTheCommitment() public {
        bytes32 callId = _deposit();
        bytes32 c = _commitment(callId, 3); // compute first: vm.prank only covers the next call
        vm.prank(seller);
        escrow.seal(callId, c);
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadOpening.selector, callId));
        escrow.reveal(callId, feed, 3, SALT);
    }

    function test_reveal_wrongState() public {
        bytes32 callId = _deposit();
        vm.expectRevert(
            abi.encodeWithSelector(RefundIfWrongEscrow.WrongState.selector, callId, RefundIfWrongEscrow.Status.Paid)
        );
        escrow.reveal(callId, feed, UP, SALT);
        bytes32 revealed = _revealedWithQuote(keccak256("quote-2"));
        vm.expectRevert(
            abi.encodeWithSelector(
                RefundIfWrongEscrow.WrongState.selector, revealed, RefundIfWrongEscrow.Status.Revealed
            )
        );
        escrow.reveal(revealed, feed, UP, SALT);
    }

    function _revealedWithQuote(bytes32 quoteId) internal returns (bytes32 callId) {
        vm.prank(buyer);
        callId = escrow.deposit(quoteId, _terms());
        bytes32 c = _commitment(callId, UP); // compute first: vm.prank only covers the next call
        vm.prank(seller);
        escrow.seal(callId, c);
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        escrow.reveal(callId, feed, UP, SALT);
    }

    // ----------------------------------------------------------------------------------------------- refunds

    function test_refund_notSealed() public {
        bytes32 callId = _deposit();
        uint256 deadline = T0 + 10 minutes;
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooEarly.selector, callId, deadline + 1));
        escrow.refund(callId);
        vm.warp(deadline + 1);
        _expectRefund(callId, RefundIfWrongEscrow.Reason.NotSealed);
    }

    function test_refund_notRevealed() public {
        bytes32 callId = _sealed();
        (,, uint256 revealBy,) = escrow.deadlines(callId);
        vm.warp(revealBy);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooEarly.selector, callId, revealBy + 1));
        escrow.refund(callId);
        vm.warp(revealBy + 1);
        _expectRefund(callId, RefundIfWrongEscrow.Reason.NotRevealed);
    }

    function test_refund_notSettled() public {
        bytes32 callId = _revealed();
        (,,, uint256 settleBy) = escrow.deadlines(callId);
        vm.warp(settleBy);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.TooEarly.selector, callId, settleBy + 1));
        escrow.refund(callId);
        vm.warp(settleBy + 1);
        _expectRefund(callId, RefundIfWrongEscrow.Reason.NotSettled);
    }

    function _expectRefund(bytes32 callId, RefundIfWrongEscrow.Reason reason) internal {
        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Settled(callId, buyer, 1e6, RefundIfWrongEscrow.Settlement.Refunded, reason);
        vm.prank(stranger); // anyone may trigger a due refund
        escrow.refund(callId);

        RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
        assertEq(uint8(e.status), uint8(RefundIfWrongEscrow.Status.Settled));
        assertEq(uint8(e.settlement), uint8(RefundIfWrongEscrow.Settlement.Refunded));
        assertEq(uint8(e.reason), uint8(reason));
        assertEq(e.settledAt, block.timestamp);
        assertEq(escrow.owed(buyer), 1e6);
        assertEq(escrow.owed(seller), 0);
        assertEq(escrow.totalOpen(), 0);
        assertEq(escrow.totalOwed(), 1e6);
        _assertBooks();
    }

    function test_settledCallRejectsEverything() public {
        bytes32 callId = _deposit();
        vm.warp(T0 + 10 minutes + 1);
        escrow.refund(callId);
        bytes memory settled = abi.encodeWithSelector(RefundIfWrongEscrow.AlreadySettled.selector, callId);
        vm.expectRevert(settled);
        escrow.refund(callId);
        vm.prank(seller);
        vm.expectRevert(settled);
        escrow.seal(callId, bytes32(0));
        vm.expectRevert(settled);
        escrow.reveal(callId, feed, UP, SALT);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AlreadyExists.selector, callId));
        escrow.deposit(QUOTE, _terms());
    }

    function test_refund_unknownCall() public {
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.NotFound.selector, bytes32(uint256(7))));
        escrow.refund(bytes32(uint256(7)));
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.NotFound.selector, bytes32(uint256(7))));
        escrow.getEscrow(bytes32(uint256(7)));
    }

    // ----------------------------------------------------------------------------------------------- withdraw

    function test_withdraw_paysTheBuyerBackInFull() public {
        bytes32 callId = _deposit();
        vm.warp(T0 + 10 minutes + 1);
        escrow.refund(callId);

        vm.prank(stranger);
        vm.expectRevert(RefundIfWrongEscrow.NothingToWithdraw.selector);
        escrow.withdraw();

        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Withdrawn(buyer, 1e6);
        vm.prank(buyer);
        assertEq(escrow.withdraw(), 1e6);
        assertEq(usdc.balanceOf(buyer), START_BALANCE);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.owed(buyer), 0);
        assertEq(escrow.totalOwed(), 0);
        _assertBooks();

        vm.prank(buyer);
        vm.expectRevert(RefundIfWrongEscrow.NothingToWithdraw.selector);
        escrow.withdraw();
    }

    function test_withdraw_blocksReentrancy() public {
        ReentrantToken token = new ReentrantToken();
        RefundIfWrongEscrow e2 = new RefundIfWrongEscrow(token, seller);
        token.mint(buyer, 10e6);
        vm.startPrank(buyer);
        token.approve(address(e2), type(uint256).max);
        bytes32 callId = e2.deposit(QUOTE, _terms());
        vm.stopPrank();
        vm.warp(T0 + 10 minutes + 1);
        e2.refund(callId);

        token.arm(address(e2)); // the next transfer out of the escrow calls e2.withdraw() again
        vm.prank(buyer);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        e2.withdraw();
        assertEq(e2.owed(buyer), 1e6, "credit untouched after the failed attempt");
    }

    // ----------------------------------------------------------------------------------------------- fuzz

    function testFuzz_refundReturnsTheExactAmount(uint128 amount, uint8 stage) public {
        amount = uint128(bound(amount, escrow.MIN_AMOUNT(), escrow.MAX_AMOUNT()));
        RefundIfWrongEscrow.Terms memory t = _terms();
        t.amount = amount;
        vm.prank(buyer);
        bytes32 callId = escrow.deposit(QUOTE, t);
        stage = uint8(bound(stage, 0, 2));
        if (stage >= 1) {
            bytes32 c = _commitment(callId, UP); // compute first: vm.prank only covers the next call
            vm.prank(seller);
            escrow.seal(callId, c);
        }
        if (stage == 2) {
            (, uint256 target,,) = escrow.deadlines(callId);
            vm.warp(target);
            escrow.reveal(callId, feed, UP, SALT);
        }
        vm.warp(block.timestamp + 40 days); // past every deadline
        escrow.refund(callId);
        _assertBooks();
        vm.prank(buyer);
        escrow.withdraw();
        assertEq(usdc.balanceOf(buyer), START_BALANCE, "every unit back");
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function testFuzz_onlySellerSeals(address caller) public {
        vm.assume(caller != seller);
        bytes32 callId = _deposit();
        vm.prank(caller);
        vm.expectRevert(RefundIfWrongEscrow.NotSeller.selector);
        escrow.seal(callId, bytes32(0));
    }
}
