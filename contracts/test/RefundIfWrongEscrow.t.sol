// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {RefundIfWrongEscrow} from "../src/RefundIfWrongEscrow.sol";
import {FeeOnTransferToken, MockUSDC, MockUSDC3009, ReentrantToken} from "./mocks/MockUSDC.sol";

contract RefundIfWrongEscrowTest is Test {
    RefundIfWrongEscrow internal escrow;
    MockUSDC internal usdc;

    // Test-only signing keys. They hold nothing on any network.
    uint256 internal constant QUOTE_SIGNER_PK = 0xA11CE;
    uint256 internal constant BUYER_PK = 0xB0B;
    uint256 internal constant STRANGER_PK = 0xBAD;

    address internal seller = makeAddr("seller");
    address internal owner = makeAddr("owner");
    address internal quoteSigner = vm.addr(QUOTE_SIGNER_PK);
    address internal buyer = vm.addr(BUYER_PK);
    address internal stranger = vm.addr(STRANGER_PK);
    address internal feed = makeAddr("feed");
    bytes32 internal constant SALT = keccak256("salt");
    bytes32 internal constant QUOTE = keccak256("quote-1");
    uint256 internal constant T0 = 1_000_000;
    uint256 internal constant START_BALANCE = 1000e6;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    uint8 internal constant UP = 1;
    uint8 internal constant DOWN = 2;

    function setUp() public {
        vm.warp(T0);
        usdc = new MockUSDC();
        escrow = new RefundIfWrongEscrow(usdc, seller, quoteSigner, owner);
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

    function _quote(address buyer_, bytes32 quoteId, RefundIfWrongEscrow.Terms memory t)
        internal
        view
        returns (RefundIfWrongEscrow.Quote memory)
    {
        return RefundIfWrongEscrow.Quote({
            buyer: buyer_, quoteId: quoteId, expiry: uint64(vm.getBlockTimestamp() + 1 hours), terms: t
        });
    }

    function _sign(RefundIfWrongEscrow e, RefundIfWrongEscrow.Quote memory q, uint256 pk)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, e.quoteDigest(q));
        return abi.encodePacked(r, s, v);
    }

    /// @dev Builds and signs a quote. Call before vm.prank: quoteDigest is itself an external call.
    function _signed(address buyer_, bytes32 quoteId, RefundIfWrongEscrow.Terms memory t)
        internal
        view
        returns (RefundIfWrongEscrow.Quote memory q, bytes memory sig)
    {
        q = _quote(buyer_, quoteId, t);
        sig = _sign(escrow, q, QUOTE_SIGNER_PK);
    }

    function _depositAs(address buyer_, bytes32 quoteId, RefundIfWrongEscrow.Terms memory t)
        internal
        returns (bytes32 callId)
    {
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer_, quoteId, t);
        vm.prank(buyer_);
        callId = escrow.deposit(q, sig);
    }

    function _deposit() internal returns (bytes32) {
        return _depositAs(buyer, QUOTE, _terms());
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
        new RefundIfWrongEscrow(IERC20(address(0)), seller, quoteSigner, owner);
        vm.expectRevert(RefundIfWrongEscrow.ZeroAddress.selector);
        new RefundIfWrongEscrow(usdc, address(0), quoteSigner, owner);
        vm.expectRevert(RefundIfWrongEscrow.ZeroAddress.selector);
        new RefundIfWrongEscrow(usdc, seller, address(0), owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new RefundIfWrongEscrow(usdc, seller, quoteSigner, address(0));
    }

    function test_constructor_setsImmutablesAndOwner() public view {
        assertEq(address(escrow.USDC()), address(usdc));
        assertEq(escrow.SELLER(), seller);
        assertEq(escrow.QUOTE_SIGNER(), quoteSigner);
        assertEq(escrow.owner(), owner);
        assertFalse(escrow.paused());
    }

    // ----------------------------------------------------------------------------------------------- deposit

    function test_deposit_holdsFundsAndRecordsCall() public {
        bytes32 expectedId = escrow.callIdOf(block.chainid, address(escrow), buyer, QUOTE);
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.expectEmit(address(escrow));
        emit RefundIfWrongEscrow.Deposited(expectedId, buyer, QUOTE, 1e6);
        vm.prank(buyer);
        bytes32 callId = escrow.deposit(q, sig);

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
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AlreadyExists.selector, callId));
        escrow.deposit(q, sig);
    }

    function test_deposit_callIdBindsTheBuyer() public {
        bytes32 a = _deposit();
        usdc.mint(stranger, 10e6);
        vm.prank(stranger);
        usdc.approve(address(escrow), type(uint256).max);
        bytes32 b = _depositAs(stranger, QUOTE, _terms());
        assertTrue(a != b, "same quote id, different buyer, different call id");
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
                _depositAs(buyer, bytes32(++n), _withField(field, edge));
                // One past it is rejected (below min only where min > 0), even with a valid signature.
                if (side == 1 || edge > 0) {
                    uint256 past = side == 0 ? edge - 1 : edge + 1;
                    (RefundIfWrongEscrow.Quote memory q, bytes memory sig) =
                        _signed(buyer, bytes32(++n), _withField(field, past));
                    vm.prank(buyer);
                    vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.InvalidTerms.selector, names[field]));
                    escrow.deposit(q, sig);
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
        RefundIfWrongEscrow e2 = new RefundIfWrongEscrow(fot, seller, quoteSigner, owner);
        fot.mint(buyer, 10e6);
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e2, q, QUOTE_SIGNER_PK);
        vm.startPrank(buyer);
        fot.approve(address(e2), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AmountMismatch.selector, 1e6, 0.99e6));
        e2.deposit(q, sig);
        vm.stopPrank();
    }

    function test_deposit_withoutAllowanceReverts() public {
        vm.prank(buyer);
        usdc.approve(address(escrow), 0);
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.prank(buyer);
        vm.expectRevert();
        escrow.deposit(q, sig);
    }

    // ----------------------------------------------------------------------------------------------- quotes

    function test_quote_onlyTheQuotedBuyerMayDeposit() public {
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.prank(stranger);
        vm.expectRevert(RefundIfWrongEscrow.NotBuyer.selector);
        escrow.deposit(q, sig);
    }

    function test_quote_mustBeSignedByTheQuoteSigner() public {
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory bySeller = _sign(escrow, q, STRANGER_PK);
        vm.prank(buyer);
        vm.expectRevert(RefundIfWrongEscrow.BadQuoteSignature.selector);
        escrow.deposit(q, bySeller);
    }

    function test_quote_tamperingBreaksTheSignature() public {
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        RefundIfWrongEscrow.Quote memory t;

        t = _copy(q);
        t.terms.amount = q.terms.amount + 1;
        _expectBadQuote(t, sig);
        t = _copy(q);
        t.quoteId = keccak256("other");
        _expectBadQuote(t, sig);
        t = _copy(q);
        t.expiry = q.expiry + 1;
        _expectBadQuote(t, sig);
        t = _copy(q);
        t.terms.flatBandBps = 0;
        _expectBadQuote(t, sig);
    }

    /// @dev Deep copy: memory struct assignment only copies a reference.
    function _copy(RefundIfWrongEscrow.Quote memory q) internal pure returns (RefundIfWrongEscrow.Quote memory) {
        RefundIfWrongEscrow.Terms memory t = RefundIfWrongEscrow.Terms({
            amount: q.terms.amount,
            horizon: q.terms.horizon,
            sealWindow: q.terms.sealWindow,
            maxGap: q.terms.maxGap,
            revealWindow: q.terms.revealWindow,
            settleWindow: q.terms.settleWindow,
            flatBandBps: q.terms.flatBandBps
        });
        return RefundIfWrongEscrow.Quote({buyer: q.buyer, quoteId: q.quoteId, expiry: q.expiry, terms: t});
    }

    function _expectBadQuote(RefundIfWrongEscrow.Quote memory q, bytes memory sig) internal {
        vm.prank(q.buyer);
        vm.expectRevert(RefundIfWrongEscrow.BadQuoteSignature.selector);
        escrow.deposit(q, sig);
    }

    function test_quote_rejectsMalformedAndMalleableSignatures() public {
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        _expectBadQuote(q, hex"1234");
        _expectBadQuote(q, new bytes(65));
        // The same signature with s flipped to the high half: valid for raw ecrecover, rejected by the escrow.
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(QUOTE_SIGNER_PK, escrow.quoteDigest(q));
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;
        assertEq(ecrecover(escrow.quoteDigest(q), flippedV, r, highS), quoteSigner, "raw ecrecover accepts it");
        _expectBadQuote(q, abi.encodePacked(r, highS, flippedV));
    }

    function test_quote_expiryIsInclusive() public {
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.warp(uint256(q.expiry) + 1);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.QuoteExpired.selector, q.expiry));
        escrow.deposit(q, sig);
        vm.warp(q.expiry);
        vm.prank(buyer);
        escrow.deposit(q, sig);
    }

    function test_quote_signedForAnotherEscrowIsRejected() public {
        RefundIfWrongEscrow other = new RefundIfWrongEscrow(usdc, seller, quoteSigner, owner);
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sigForOther = _sign(other, q, QUOTE_SIGNER_PK);
        _expectBadQuote(q, sigForOther);
    }

    function test_quoteDigest_isEip712() public view {
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("RefundIfWrongEscrow"),
                keccak256("1"),
                block.chainid,
                address(escrow)
            )
        );
        RefundIfWrongEscrow.Terms memory t = q.terms;
        bytes32 termsHash = keccak256(
            abi.encode(
                escrow.TERMS_TYPEHASH(),
                t.amount,
                t.horizon,
                t.sealWindow,
                t.maxGap,
                t.revealWindow,
                t.settleWindow,
                t.flatBandBps
            )
        );
        bytes32 structHash = keccak256(abi.encode(escrow.QUOTE_TYPEHASH(), q.buyer, q.quoteId, q.expiry, termsHash));
        assertEq(escrow.quoteDigest(q), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    // ----------------------------------------------------------------------------------------------- EIP-3009

    function _setUp3009() internal returns (MockUSDC3009 token, RefundIfWrongEscrow e3) {
        token = new MockUSDC3009();
        e3 = new RefundIfWrongEscrow(token, seller, quoteSigner, owner);
        token.mint(buyer, START_BALANCE);
    }

    function _authorization(
        MockUSDC3009 token,
        address to,
        uint256 value,
        bytes32 nonce,
        uint256 validAfter,
        uint256 validBefore
    ) internal view returns (RefundIfWrongEscrow.Authorization memory a) {
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                token.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), buyer, to, value, validAfter, validBefore, nonce
                    )
                )
            )
        );
        (a.v, a.r, a.s) = vm.sign(BUYER_PK, digest);
        a.validAfter = validAfter;
        a.validBefore = validBefore;
    }

    function test_depositWithAuthorization_relayedByAnyoneWithoutApproval() public {
        (MockUSDC3009 token, RefundIfWrongEscrow e3) = _setUp3009();
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e3, q, QUOTE_SIGNER_PK);
        bytes32 callId = e3.callIdOf(block.chainid, address(e3), buyer, QUOTE);
        RefundIfWrongEscrow.Authorization memory auth =
            _authorization(token, address(e3), 1e6, callId, block.timestamp - 1, block.timestamp + 1 hours);
        assertEq(token.allowance(buyer, address(e3)), 0, "no approval");

        vm.expectEmit(address(e3));
        emit RefundIfWrongEscrow.Deposited(callId, buyer, QUOTE, 1e6);
        vm.prank(stranger); // a relayer pays the gas
        assertEq(e3.depositWithAuthorization(q, sig, auth), callId);

        assertEq(token.balanceOf(address(e3)), 1e6);
        assertEq(token.balanceOf(buyer), START_BALANCE - 1e6);
        assertTrue(token.authorizationState(buyer, callId), "the call id was used as the nonce");
        assertEq(e3.getEscrow(callId).buyer, buyer);
        assertEq(e3.totalOpen(), 1e6);
    }

    function test_depositWithAuthorization_nonceMustBeTheCallId() public {
        (MockUSDC3009 token, RefundIfWrongEscrow e3) = _setUp3009();
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e3, q, QUOTE_SIGNER_PK);
        RefundIfWrongEscrow.Authorization memory auth = _authorization(
            token, address(e3), 1e6, keccak256("some other nonce"), block.timestamp - 1, block.timestamp + 1 hours
        );
        vm.expectRevert(MockUSDC3009.InvalidAuthorizationSignature.selector);
        e3.depositWithAuthorization(q, sig, auth);
    }

    function test_depositWithAuthorization_amountAndPayeeMustMatch() public {
        (MockUSDC3009 token, RefundIfWrongEscrow e3) = _setUp3009();
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e3, q, QUOTE_SIGNER_PK);
        bytes32 callId = e3.callIdOf(block.chainid, address(e3), buyer, QUOTE);
        RefundIfWrongEscrow.Authorization memory lessValue =
            _authorization(token, address(e3), 0.5e6, callId, block.timestamp - 1, block.timestamp + 1 hours);
        vm.expectRevert(MockUSDC3009.InvalidAuthorizationSignature.selector);
        e3.depositWithAuthorization(q, sig, lessValue);
        RefundIfWrongEscrow.Authorization memory toStranger =
            _authorization(token, stranger, 1e6, callId, block.timestamp - 1, block.timestamp + 1 hours);
        vm.expectRevert(MockUSDC3009.InvalidAuthorizationSignature.selector);
        e3.depositWithAuthorization(q, sig, toStranger);
    }

    function test_depositWithAuthorization_expiredAuthorizationReverts() public {
        (MockUSDC3009 token, RefundIfWrongEscrow e3) = _setUp3009();
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e3, q, QUOTE_SIGNER_PK);
        bytes32 callId = e3.callIdOf(block.chainid, address(e3), buyer, QUOTE);
        RefundIfWrongEscrow.Authorization memory auth =
            _authorization(token, address(e3), 1e6, callId, block.timestamp - 10, block.timestamp);
        vm.expectRevert(MockUSDC3009.AuthorizationExpired.selector);
        e3.depositWithAuthorization(q, sig, auth);
    }

    function test_depositWithAuthorization_replayAndBadQuoteRevert() public {
        (MockUSDC3009 token, RefundIfWrongEscrow e3) = _setUp3009();
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e3, q, QUOTE_SIGNER_PK);
        bytes32 callId = e3.callIdOf(block.chainid, address(e3), buyer, QUOTE);
        RefundIfWrongEscrow.Authorization memory auth =
            _authorization(token, address(e3), 1e6, callId, block.timestamp - 1, block.timestamp + 1 hours);
        e3.depositWithAuthorization(q, sig, auth);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AlreadyExists.selector, callId));
        e3.depositWithAuthorization(q, sig, auth);

        RefundIfWrongEscrow.Quote memory q2 = _quote(buyer, keccak256("quote-2"), _terms());
        bytes memory wrongSig = _sign(e3, q2, STRANGER_PK);
        vm.expectRevert(RefundIfWrongEscrow.BadQuoteSignature.selector);
        e3.depositWithAuthorization(q2, wrongSig, auth);
    }

    // ----------------------------------------------------------------------------------------------- owner and pause

    function test_pause_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        escrow.pause();
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, seller));
        escrow.pause();
        vm.expectEmit(address(escrow));
        emit Pausable.Paused(owner);
        vm.prank(owner);
        escrow.pause();
        assertTrue(escrow.paused());
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        escrow.unpause();
    }

    function test_pause_blocksNewDepositsOnly() public {
        bytes32 paidId = _depositAs(buyer, keccak256("paid"), _terms());
        bytes32 sealedId = _sealed();
        vm.prank(owner);
        escrow.pause();

        // New deposits stop, on both paths.
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, keccak256("new"), _terms());
        vm.prank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.deposit(q, sig);
        RefundIfWrongEscrow.Authorization memory noAuth;
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.depositWithAuthorization(q, sig, noAuth);

        // Everything that protects existing calls keeps working.
        bytes32 c = _commitment(paidId, UP);
        vm.prank(seller);
        escrow.seal(paidId, c);
        (, uint256 target, uint256 revealBy,) = escrow.deadlines(sealedId);
        vm.warp(target);
        escrow.reveal(sealedId, feed, UP, SALT);
        vm.warp(revealBy + 1 days + 1); // past settleBy of sealedId and revealBy of paidId
        escrow.refund(sealedId);
        escrow.refund(paidId);
        vm.prank(buyer);
        assertEq(escrow.withdraw(), 2e6);
        _assertBooks();

        vm.prank(owner);
        escrow.unpause();
        q = _quote(buyer, keccak256("after"), _terms());
        sig = _sign(escrow, q, QUOTE_SIGNER_PK);
        vm.prank(buyer);
        escrow.deposit(q, sig);
    }

    function test_ownership_isTwoStep() public {
        address next = makeAddr("next owner");
        vm.prank(owner);
        escrow.transferOwnership(next);
        assertEq(escrow.owner(), owner, "unchanged until accepted");
        assertEq(escrow.pendingOwner(), next);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        escrow.acceptOwnership();
        vm.prank(next);
        escrow.acceptOwnership();
        assertEq(escrow.owner(), next);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        escrow.pause();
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
        vm.prank(owner);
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
        bytes32 c = _commitment(callId, 3);
        vm.prank(seller);
        escrow.seal(callId, c);
        (, uint256 target,,) = escrow.deadlines(callId);
        vm.warp(target);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadOpening.selector, callId));
        escrow.reveal(callId, feed, 3, SALT);
        bytes32 zeroId = _depositAs(buyer, keccak256("zero-direction"), _terms());
        bytes32 c0 = _commitment(zeroId, 0);
        vm.prank(seller);
        escrow.seal(zeroId, c0);
        vm.warp(block.timestamp + 30 minutes);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.BadOpening.selector, zeroId));
        escrow.reveal(zeroId, feed, 0, SALT);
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
        callId = _depositAs(buyer, quoteId, _terms());
        bytes32 c = _commitment(callId, UP);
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
        (RefundIfWrongEscrow.Quote memory q, bytes memory sig) = _signed(buyer, QUOTE, _terms());
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(RefundIfWrongEscrow.AlreadyExists.selector, callId));
        escrow.deposit(q, sig);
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
        vm.prank(owner);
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
        RefundIfWrongEscrow e2 = new RefundIfWrongEscrow(token, seller, quoteSigner, owner);
        token.mint(buyer, 10e6);
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        bytes memory sig = _sign(e2, q, QUOTE_SIGNER_PK);
        vm.startPrank(buyer);
        token.approve(address(e2), type(uint256).max);
        bytes32 callId = e2.deposit(q, sig);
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
        bytes32 callId = _depositAs(buyer, QUOTE, t);
        stage = uint8(bound(stage, 0, 2));
        if (stage >= 1) {
            bytes32 c = _commitment(callId, UP);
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

    function testFuzz_quoteSignedByAnyOtherKeyIsRejected(uint256 pk) public {
        pk = bound(pk, 1, SECP256K1_N - 1);
        vm.assume(pk != QUOTE_SIGNER_PK);
        RefundIfWrongEscrow.Quote memory q = _quote(buyer, QUOTE, _terms());
        _expectBadQuote(q, _sign(escrow, q, pk));
    }
}
