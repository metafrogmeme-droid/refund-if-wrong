// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {MockPriceFeed} from "../src/mocks/MockPriceFeed.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice Drives the escrow with random but valid actions: deposits with signed quotes, synthetic price pushes,
/// seals, reveals, settlements with correct round proofs, refunds, withdrawals and time jumps. Each action is only
/// sent when the contract should accept it, so with fail_on_revert = true any unexpected revert fails the run.
contract EscrowHandler is Test {
    RefundIfWrongEscrow public immutable ESCROW;
    MockUSDC public immutable USDC;
    MockPriceFeed public immutable FEED;
    address public immutable SELLER;
    address public immutable PUSHER;
    uint256 internal immutable SIGNER_PK;
    bytes32 internal constant SALT = keccak256("invariant-salt");

    address[3] internal _buyers;
    bytes32[] internal _callIds;
    uint256 internal _quoteNonce;

    mapping(bytes32 callId => uint256 count) public timesSettled;
    uint256 public ghostDeposited;
    uint256 public ghostWithdrawn;
    uint256 public ghostSellerWithdrawn;
    // How many actions actually ran (not skipped as not-yet-due), to check the runs reach every state.
    uint256 public seals;
    uint256 public reveals;
    uint256 public settles;
    uint256 public refunds;

    constructor(
        RefundIfWrongEscrow escrow,
        MockUSDC usdc,
        MockPriceFeed feed,
        address seller,
        address pusher,
        uint256 signerPk
    ) {
        ESCROW = escrow;
        USDC = usdc;
        FEED = feed;
        SELLER = seller;
        PUSHER = pusher;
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

    /// Synthetic prices between 50 and 150 (8 decimals), inside the feed's bounds.
    function pushPrice(uint256 answer) external {
        _push(answer);
    }

    function _push(uint256 answer) internal {
        vm.prank(PUSHER);
        FEED.push(int256(bound(answer, 50e8, 150e8)));
    }

    /// Seals the picked call if it is still sealable, otherwise the most recent deposit (seal windows are short).
    /// The direction is UP or DOWN by the seed. With `pushNow` the feed also reports a price in the same block, as a
    /// live feed would, so the entry price is usable; without it the entry may stall (VOID).
    function seal(uint256 index, bool up, bool pushNow, uint256 answer) external {
        if (_callIds.length == 0) return;
        bytes32 callId = _callIds[index % _callIds.length];
        if (!_sealable(callId)) callId = _callIds[_callIds.length - 1];
        if (!_sealable(callId)) return;
        bytes32 c = ESCROW.commitmentOf(block.chainid, address(ESCROW), SELLER, callId, address(FEED), _dir(up), SALT);
        vm.prank(SELLER);
        ESCROW.seal(callId, c);
        _direction[callId] = _dir(up);
        seals += 1;
        if (pushNow) _push(answer);
    }

    mapping(bytes32 callId => uint8 direction) internal _direction;

    /// Reveals the picked call, or else the first call that can still be revealed. If its target has not come yet,
    /// time moves forward into the reveal window (time passing is always a valid step), so runs reach Revealed.
    /// With `pushAtTarget` time moves to the target itself and the feed reports a price there first.
    function reveal(uint256 index, uint256 offset, bool pushAtTarget, uint256 answer) external {
        uint256 n = _callIds.length;
        if (n == 0) return;
        uint256 start = index % n; // reduce first: index + k could overflow for a fuzzed index
        for (uint256 k = 0; k < n; k++) {
            bytes32 callId = _callIds[(start + k) % n];
            (, uint256 target, uint256 revealBy,) = ESCROW.deadlines(callId);
            if (ESCROW.getEscrow(callId).status != RefundIfWrongEscrow.Status.Sealed) continue;
            if (block.timestamp > revealBy) continue;
            if (block.timestamp < target) {
                if (pushAtTarget) {
                    vm.warp(target);
                    _push(answer);
                } else {
                    vm.warp(bound(offset, target, revealBy));
                }
            }
            ESCROW.reveal(callId, address(FEED), _direction[callId], SALT);
            reveals += 1;
            return;
        }
    }

    /// Settles the first revealed call whose prices can be proven now (a round at or after each reference time, or
    /// a stall proof once maxGap has passed without one).
    function settle(uint256 index) external {
        uint256 n = _callIds.length;
        if (n == 0) return;
        uint256 start = index % n;
        for (uint256 k = 0; k < n; k++) {
            bytes32 callId = _callIds[(start + k) % n];
            RefundIfWrongEscrow.Escrow memory e = ESCROW.getEscrow(callId);
            (, uint256 target,, uint256 settleBy) = ESCROW.deadlines(callId);
            if (e.status != RefundIfWrongEscrow.Status.Revealed || block.timestamp > settleBy) continue;
            (bool okEntry, RefundIfWrongEscrow.RoundProof memory entry) = _proofFor(e.sealedAt, e.terms.maxGap);
            (bool okExit, RefundIfWrongEscrow.RoundProof memory exit) = _proofFor(target, e.terms.maxGap);
            if (!okEntry || !okExit) continue;
            ESCROW.settle(callId, entry, exit);
            timesSettled[callId] += 1;
            settles += 1;
            return;
        }
    }

    function refund(uint256 index) external {
        if (_callIds.length == 0) return;
        if (_refundIfDue(_callIds[index % _callIds.length])) refunds += 1;
    }

    /// Withdraws for one of the buyers or the seller.
    function withdraw(uint256 seed) external {
        uint256 i = seed % 4;
        _withdraw(i == 3 ? SELLER : _buyers[i]);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 6 hours));
    }

    // ---------------------------------------------------------------------------------------- helpers for the test

    function _dir(bool up) internal pure returns (uint8) {
        return up ? 1 : 2;
    }

    function _sealable(bytes32 callId) internal view returns (bool) {
        (uint256 sealDeadline,,,) = ESCROW.deadlines(callId);
        return ESCROW.getEscrow(callId).status == RefundIfWrongEscrow.Status.Paid && block.timestamp <= sealDeadline;
    }

    function _proofFor(uint256 ref, uint256 maxGap)
        internal
        view
        returns (bool ok, RefundIfWrongEscrow.RoundProof memory proof)
    {
        uint80 latest = FEED.latestRound();
        for (uint80 id = 1; id <= latest; id++) {
            (,,, uint256 updatedAt,) = FEED.getRoundData(id);
            if (updatedAt >= ref) return (true, RefundIfWrongEscrow.RoundProof({roundId: id, stall: false}));
        }
        if (latest > 0 && block.timestamp > ref + maxGap) {
            return (true, RefundIfWrongEscrow.RoundProof({roundId: latest, stall: true}));
        }
        return (false, proof);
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
        if (account == SELLER) ghostSellerWithdrawn += amount;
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
        _withdraw(SELLER);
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
    MockPriceFeed internal feed;
    EscrowHandler internal handler;
    address internal seller = makeAddr("seller");
    address internal pusher = makeAddr("pusher");

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockUSDC();
        feed = new MockPriceFeed(pusher, "STOCK-A / USD");
        vm.prank(pusher);
        feed.push(100e8); // a first round, so stall proofs are possible
        RefundIfWrongEscrow.FeedConfig[] memory feeds = new RefundIfWrongEscrow.FeedConfig[](1);
        feeds[0] = RefundIfWrongEscrow.FeedConfig({feed: address(feed), minAnswer: 1, maxAnswer: 1_000_000e8});
        escrow = new RefundIfWrongEscrow(usdc, seller, vm.addr(SIGNER_PK), makeAddr("owner"), feeds);
        handler = new EscrowHandler(escrow, usdc, feed, seller, pusher, SIGNER_PK);

        bytes4[] memory selectors = new bytes4[](8);
        selectors[0] = EscrowHandler.deposit.selector;
        selectors[1] = EscrowHandler.pushPrice.selector;
        selectors[2] = EscrowHandler.seal.selector;
        selectors[3] = EscrowHandler.reveal.selector;
        selectors[4] = EscrowHandler.settle.selector;
        selectors[5] = EscrowHandler.refund.selector;
        selectors[6] = EscrowHandler.withdraw.selector;
        selectors[7] = EscrowHandler.warp.selector;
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

    /// The seller is credited exactly the amounts of calls scored HIT, and a call pays the seller only on HIT
    /// (threat model T1: no other path pays the seller).
    function invariant_sellerPaidOnlyForHits() public view {
        uint256 hits;
        uint256 n = handler.callCount();
        for (uint256 i = 0; i < n; i++) {
            RefundIfWrongEscrow.Escrow memory e = escrow.getEscrow(handler.callIdAt(i));
            bool paidToSeller = e.settlement == RefundIfWrongEscrow.Settlement.PaidToSeller;
            assertEq(paidToSeller, e.reason == RefundIfWrongEscrow.Reason.Hit, "PaidToSeller iff HIT");
            if (paidToSeller) hits += e.terms.amount;
        }
        assertEq(escrow.owed(seller) + handler.ghostSellerWithdrawn(), hits);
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

    /// After each run: past every deadline, every deposit ends in exactly one terminal state and every unit is
    /// withdrawn by its buyer or, for HIT calls, by the seller.
    function afterInvariant() public {
        vm.warp(block.timestamp + 40 days);
        handler.refundEverythingDue();
        uint256 n = handler.callCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 callId = handler.callIdAt(i);
            assertEq(
                uint8(escrow.getEscrow(callId).status), uint8(RefundIfWrongEscrow.Status.Settled), "every call settled"
            );
            assertEq(handler.timesSettled(callId), 1, "exactly one terminal state");
        }
        assertEq(escrow.totalOpen(), 0);
        handler.withdrawEveryone();
        assertEq(escrow.totalOwed(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(handler.ghostWithdrawn(), handler.ghostDeposited(), "every unit returned or paid out");
    }
}
