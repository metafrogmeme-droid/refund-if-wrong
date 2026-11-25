// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice Drives the escrow with random but valid actions: deposits with signed quotes, seals, reveals, refunds,
/// withdrawals and time jumps. Each action is only sent when the contract should accept it, so with
/// fail_on_revert = true any unexpected revert fails the run.
contract EscrowHandler is Test {
    RefundIfWrongEscrow public immutable ESCROW;
    MockUSDC public immutable USDC;
    address public immutable SELLER;
    uint256 internal immutable SIGNER_PK;
    address internal constant FEED = address(0xFEED);
    bytes32 internal constant SALT = keccak256("invariant-salt");
    uint8 internal constant UP = 1;

    address[3] internal _buyers;
    bytes32[] internal _callIds;
    uint256 internal _quoteNonce;

    mapping(bytes32 callId => uint256 count) public timesSettled;
    uint256 public ghostDeposited;
    uint256 public ghostWithdrawn;
    // How many actions actually ran (not skipped as not-yet-due), to check the runs reach every state.
    uint256 public seals;
    uint256 public reveals;
    uint256 public refunds;

    constructor(RefundIfWrongEscrow escrow, MockUSDC usdc, address seller, uint256 signerPk) {
        ESCROW = escrow;
        USDC = usdc;
        SELLER = seller;
        SIGNER_PK = signerPk;
        _buyers = [makeAddr("buyer-0"), makeAddr("buyer-1"), makeAddr("buyer-2")];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(_buyers[i]);
            usdc.approve(address(escrow), type(uint256).max);
        }
    }

    function deposit(uint256 buyerSeed, uint256 amount, uint256 horizon) external {
        address b = _buyers[buyerSeed % 3];
        RefundIfWrongEscrow.Terms memory t = RefundIfWrongEscrow.Terms({
            amount: uint128(bound(amount, ESCROW.MIN_AMOUNT(), ESCROW.MAX_AMOUNT())),
            horizon: uint32(bound(horizon, ESCROW.MIN_HORIZON(), 2 days)),
            sealWindow: 10 minutes,
            maxGap: 1 hours,
            revealWindow: 1 hours,
            settleWindow: 1 days,
            flatBandBps: 10
        });
        RefundIfWrongEscrow.Quote memory q = RefundIfWrongEscrow.Quote({
            buyer: b, quoteId: bytes32(++_quoteNonce), expiry: uint64(block.timestamp + 1 hours), terms: t
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, ESCROW.quoteDigest(q));
        USDC.mint(b, t.amount);
        vm.prank(b);
        bytes32 callId = ESCROW.deposit(q, abi.encodePacked(r, s, v));
        _callIds.push(callId);
        ghostDeposited += t.amount;
    }

    /// Seals the picked call if it is still sealable, otherwise the most recent deposit (seal windows are short).
    function seal(uint256 index) external {
        if (_callIds.length == 0) return;
        bytes32 callId = _callIds[index % _callIds.length];
        if (!_sealable(callId)) callId = _callIds[_callIds.length - 1];
        if (!_sealable(callId)) return;
        bytes32 c = ESCROW.commitmentOf(block.chainid, address(ESCROW), SELLER, callId, FEED, UP, SALT);
        vm.prank(SELLER);
        ESCROW.seal(callId, c);
        seals += 1;
    }

    /// Reveals the picked call, or else the first call that can still be revealed. If its target has not come yet,
    /// time moves forward into the reveal window (time passing is always a valid step), so runs reach Revealed.
    function reveal(uint256 index, uint256 offset) external {
        uint256 n = _callIds.length;
        if (n == 0) return;
        uint256 start = index % n; // reduce first: index + k could overflow for a fuzzed index
        for (uint256 k = 0; k < n; k++) {
            bytes32 callId = _callIds[(start + k) % n];
            (, uint256 target, uint256 revealBy,) = ESCROW.deadlines(callId);
            if (ESCROW.getEscrow(callId).status != RefundIfWrongEscrow.Status.Sealed) continue;
            if (block.timestamp > revealBy) continue;
            if (block.timestamp < target) vm.warp(bound(offset, target, revealBy));
            ESCROW.reveal(callId, FEED, UP, SALT);
            reveals += 1;
            return;
        }
    }

    function refund(uint256 index) external {
        if (_callIds.length == 0) return;
        if (_refundIfDue(_callIds[index % _callIds.length])) refunds += 1;
    }

    function withdraw(uint256 buyerSeed) external {
        _withdraw(_buyers[buyerSeed % 3]);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 6 hours));
    }

    // ---------------------------------------------------------------------------------------- helpers for the test

    function _sealable(bytes32 callId) internal view returns (bool) {
        (uint256 sealDeadline,,,) = ESCROW.deadlines(callId);
        return ESCROW.getEscrow(callId).status == RefundIfWrongEscrow.Status.Paid && block.timestamp <= sealDeadline;
    }

    function _refundIfDue(bytes32 callId) internal returns (bool) {
        RefundIfWrongEscrow.Status status = ESCROW.getEscrow(callId).status;
        (uint256 sealDeadline,, uint256 revealBy, uint256 settleBy) = ESCROW.deadlines(callId);
        uint256 deadline;
        if (status == RefundIfWrongEscrow.Status.Paid) deadline = sealDeadline;
        else if (status == RefundIfWrongEscrow.Status.Sealed) deadline = revealBy;
        else if (status == RefundIfWrongEscrow.Status.Revealed) deadline = settleBy;
        else return false;
        if (block.timestamp <= deadline) return false;
        ESCROW.refund(callId);
        timesSettled[callId] += 1;
        return true;
    }

    function _withdraw(address account) internal {
        uint256 amount = ESCROW.owed(account);
        if (amount == 0) return;
        vm.prank(account);
        ESCROW.withdraw();
        ghostWithdrawn += amount;
    }

    function refundEverythingDue() external {
        for (uint256 i = 0; i < _callIds.length; i++) {
            _refundIfDue(_callIds[i]);
        }
    }

    function withdrawEveryone() external {
        for (uint256 i = 0; i < 3; i++) {
            _withdraw(_buyers[i]);
        }
    }

    function callCount() external view returns (uint256) {
        return _callIds.length;
    }

    function callIdAt(uint256 i) external view returns (bytes32) {
        return _callIds[i];
    }
}

contract RefundIfWrongEscrowInvariantTest is StdInvariant, Test {
    uint256 internal constant SIGNER_PK = 0xA11CE; // test-only key
    RefundIfWrongEscrow internal escrow;
    MockUSDC internal usdc;
    EscrowHandler internal handler;
    address internal seller = makeAddr("seller");

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockUSDC();
        escrow = new RefundIfWrongEscrow(usdc, seller, vm.addr(SIGNER_PK), makeAddr("owner"));
        handler = new EscrowHandler(escrow, usdc, seller, SIGNER_PK);

        bytes4[] memory selectors = new bytes4[](6);
        selectors[0] = EscrowHandler.deposit.selector;
        selectors[1] = EscrowHandler.seal.selector;
        selectors[2] = EscrowHandler.reveal.selector;
        selectors[3] = EscrowHandler.refund.selector;
        selectors[4] = EscrowHandler.withdraw.selector;
        selectors[5] = EscrowHandler.warp.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// The escrow's token balance always covers exactly the open calls plus the credited balances.
    function invariant_balanceEqualsOpenPlusOwed() public view {
        assertEq(usdc.balanceOf(address(escrow)), escrow.totalOpen() + escrow.totalOwed());
    }

    /// No test USDC appears or disappears: deposited = open + owed + withdrawn.
    function invariant_conservation() public view {
        assertEq(handler.ghostDeposited(), escrow.totalOpen() + escrow.totalOwed() + handler.ghostWithdrawn());
    }

    /// Without settlement (M3), no path can credit the seller (threat model T1).
    function invariant_sellerIsNeverCredited() public view {
        assertEq(escrow.owed(seller), 0);
    }

    /// totalOpen is exactly the sum of unsettled calls, and no call is ever settled twice.
    function invariant_openMatchesUnsettledCalls() public view {
        uint256 open;
        uint256 n = handler.callCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 callId = handler.callIdAt(i);
            RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
            if (e.status != RefundIfWrongEscrow.Status.Settled) open += e.terms.amount;
            assertLe(handler.timesSettled(callId), 1, "settled at most once");
        }
        assertEq(open, escrow.totalOpen());
    }

    /// After each run: past every deadline, every deposit ends in exactly one terminal state and all funds go back.
    function afterInvariant() public {
        vm.warp(block.timestamp + 40 days);
        handler.refundEverythingDue();
        uint256 n = handler.callCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 callId = handler.callIdAt(i);
            RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(callId);
            assertEq(uint8(e.status), uint8(RefundIfWrongEscrow.Status.Settled), "every call ends settled");
            assertEq(uint8(e.settlement), uint8(RefundIfWrongEscrow.Settlement.Refunded), "refunded (no M3 yet)");
            assertEq(handler.timesSettled(callId) <= 1, true, "exactly one terminal state");
        }
        assertEq(escrow.totalOpen(), 0);
        handler.withdrawEveryone();
        assertEq(escrow.totalOwed(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(handler.ghostWithdrawn(), handler.ghostDeposited(), "every unit returned");
    }
}
