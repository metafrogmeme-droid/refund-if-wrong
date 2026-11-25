// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC3009} from "./interfaces/IERC3009.sol";
import {IAggregatorV3} from "./interfaces/IAggregatorV3.sol";

/// @title Refund-if-Wrong escrow (M3)
/// @author HUMANOID-TRADERS / RUNECLAW
/// @notice Hackathon demo on Base Sepolia with test USDC only. Calls are demo outputs, not investment advice or a
/// recommendation to trade. Not available to US persons. Unaudited.
/// @dev Holds test USDC per call: Paid -> Sealed -> Revealed -> Settled{PaidToSeller | Refunded}.
/// This is the on-chain side of the state machine in packages/core/src/stateMachine.ts and must match it.
/// Every deposit carries a quote signed by the seller's quote key (EIP-712), so deposits start from the seller's
/// geo-gated server. A revealed call is settled by anyone with round proofs from its allowlisted price feed:
/// HIT pays the seller; MISS, FLAT and VOID (bad, stale or missing prices) refund the buyer. Feeds and their price
/// bounds are fixed at deployment. In the MVP they are MockPriceFeed contracts with synthetic demo prices.
/// The owner can only pause and unpause NEW deposits. No function can move escrowed funds except the rules below,
/// and seal, reveal, refund and withdraw keep working while paused.
contract RefundIfWrongEscrow is EIP712, Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Paid,
        Sealed,
        Revealed,
        Settled
    }

    enum Settlement {
        None,
        PaidToSeller,
        Refunded
    }

    /// @dev Same reasons as SettleReason in packages/core. Hit, Miss, Flat and Void are used once M3 adds settlement.
    enum Reason {
        None,
        Hit,
        Miss,
        Flat,
        Void,
        NotSealed,
        NotRevealed,
        NotSettled
    }

    /// @notice Per-call terms, snapshotted at deposit. Times in seconds; amount in 6-decimal test USDC base units.
    struct Terms {
        uint128 amount;
        uint32 horizon;
        uint32 sealWindow;
        uint32 maxGap;
        uint32 revealWindow;
        uint32 settleWindow;
        uint16 flatBandBps;
    }

    /// @notice A quote signed by the seller's quote key. A buyer can use a quote once (the call id includes both).
    // Calldata-only (never stored), and the ABI encodes every field as a full word, so packing would gain nothing.
    // solhint-disable-next-line gas-struct-packing
    struct Quote {
        address buyer;
        bytes32 quoteId;
        uint64 expiry;
        Terms terms;
    }

    /// @notice An EIP-3009 authorization signed by the buyer; its nonce must be the call id.
    struct Authorization {
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    /// @notice Result of scoring a call. Same as Outcome in packages/core.
    enum Outcome {
        None,
        Hit,
        Miss,
        Flat,
        Void
    }

    /// @notice Why a price could not be used. Same as VoidReason in packages/core.
    enum VoidReason {
        None,
        NonPositive,
        Overflow,
        StaleRound,
        FutureTimestamp,
        Stalled,
        OutOfBounds
    }

    /// @notice A price feed to allowlist at deployment, with inclusive sanity bounds for its answers.
    struct FeedConfig {
        address feed;
        int256 minAnswer;
        int256 maxAnswer;
    }

    /// @notice How a settlement proves one price.
    /// @dev `stall == false`: `roundId` is the first round with updatedAt >= the reference time (proven by also
    /// reading round `roundId - 1`). `stall == true`: `roundId` is the latest round and is older than the reference
    /// time while more than maxGap has passed, so the feed stayed silent and the price is VOID.
    struct RoundProof {
        uint80 roundId;
        bool stall;
    }

    /// @notice One round as read from a feed (the AggregatorV3 return values, in order).
    // Memory-only and kept in AggregatorV3's field order for readability; packing would gain nothing.
    // solhint-disable-next-line gas-struct-packing
    struct Round {
        uint80 roundId;
        int256 answer;
        uint256 startedAt;
        uint256 updatedAt;
        uint80 answeredInRound;
    }

    struct FeedBounds {
        bool listed;
        int128 minAnswer;
        int128 maxAnswer;
    }

    // Memory-only; packing would gain nothing.
    // solhint-disable-next-line gas-struct-packing
    struct PriceCheck {
        bool ok;
        VoidReason reason;
        int256 price;
        uint80 roundId;
    }

    struct Escrow {
        address buyer;
        Status status;
        Settlement settlement;
        Reason reason;
        uint8 direction;
        uint64 paidAt;
        uint64 sealedAt;
        uint64 revealedAt;
        uint64 settledAt;
        address feed;
        bytes32 commitment;
        Terms terms;
    }

    /// @notice Direction code for a call that the price goes up (as in Proof of Call).
    uint8 public constant UP = 1;
    /// @notice Direction code for a call that the price goes down.
    uint8 public constant DOWN = 2;

    // Inclusive bounds, identical to TERMS_BOUNDS in packages/core (a test compares them with the core's terms file).
    /// @notice Smallest amount per call: 0.01 test USDC.
    uint256 public constant MIN_AMOUNT = 10_000;
    /// @notice Largest amount per call: 100 test USDC.
    uint256 public constant MAX_AMOUNT = 100_000_000;
    /// @notice Shortest horizon from seal to target.
    uint256 public constant MIN_HORIZON = 5 minutes;
    /// @notice Longest horizon from seal to target.
    uint256 public constant MAX_HORIZON = 30 days;
    /// @notice Shortest time the seller gets to seal after payment.
    uint256 public constant MIN_SEAL_WINDOW = 1 minutes;
    /// @notice Longest time the seller gets to seal after payment.
    uint256 public constant MAX_SEAL_WINDOW = 1 days;
    /// @notice Smallest accepted gap between a reference time and its price round.
    uint256 public constant MIN_MAX_GAP = 1 minutes;
    /// @notice Largest accepted gap between a reference time and its price round.
    uint256 public constant MAX_MAX_GAP = 7 days;
    /// @notice Shortest reveal window after `target + maxGap`.
    uint256 public constant MIN_REVEAL_WINDOW = 1 minutes;
    /// @notice Longest reveal window after `target + maxGap`.
    uint256 public constant MAX_REVEAL_WINDOW = 30 days;
    /// @notice Shortest settle window after `revealBy`.
    uint256 public constant MIN_SETTLE_WINDOW = 1 hours;
    /// @notice Longest settle window after `revealBy`.
    uint256 public constant MAX_SETTLE_WINDOW = 30 days;
    /// @notice Widest flat band in basis points.
    uint256 public constant MAX_FLAT_BAND_BPS = 1000;
    /// @notice Largest price the rules accept, so the scoring arithmetic stays far inside 256 bits.
    int256 public constant INT128_MAX = type(int128).max;
    /// @notice Most feeds that can be allowlisted at deployment.
    uint256 public constant MAX_FEEDS = 8;

    // EIP-712 fixes these type strings exactly; the compiler hashes them at compile time, so their length costs nothing.
    // solhint-disable gas-small-strings
    /// @notice EIP-712 type hash of `Terms`.
    bytes32 public constant TERMS_TYPEHASH = keccak256(
        "Terms(uint128 amount,uint32 horizon,uint32 sealWindow,uint32 maxGap,uint32 revealWindow,uint32 settleWindow,uint16 flatBandBps)"
    );
    /// @notice EIP-712 type hash of `Quote` (with the referenced `Terms` type appended, as EIP-712 requires).
    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "Quote(address buyer,bytes32 quoteId,uint64 expiry,Terms terms)Terms(uint128 amount,uint32 horizon,uint32 sealWindow,uint32 maxGap,uint32 revealWindow,uint32 settleWindow,uint16 flatBandBps)"
    );
    // solhint-enable gas-small-strings

    /// @notice The test USDC token.
    IERC20 public immutable USDC;
    /// @notice The only account that may seal calls; it also signs the calls' commitments as publisher.
    address public immutable SELLER;
    /// @notice The key that signs quotes (the seller's server). Every deposit needs a quote it signed.
    address public immutable QUOTE_SIGNER;

    mapping(bytes32 callId => Escrow escrow) private _escrows;
    mapping(address feed => FeedBounds bounds) private _feedBounds;
    address[] private _feedList;
    /// @notice Credited balances waiting for `withdraw` (pull payments).
    mapping(address account => uint256 amount) public owed;
    /// @notice Sum of amounts held for calls that are not settled yet.
    uint256 public totalOpen;
    /// @notice Sum of credited balances not withdrawn yet.
    uint256 public totalOwed;

    /// @notice A buyer paid into escrow for a new call.
    /// @param callId The new call's id.
    /// @param buyer The paying account; refunds go to it.
    /// @param quoteId The quote the call was bought under.
    /// @param amount Test USDC base units held for the call.
    event Deposited(bytes32 indexed callId, address indexed buyer, bytes32 quoteId, uint256 amount);

    /// @notice The seller sealed the call. Only the commitment is public until reveal.
    /// @param callId The call.
    /// @param commitment Seal format v1 commitment.
    /// @param sealedAt Seal time; the entry price must come from at or after it.
    /// @param target Exit reference time.
    /// @param revealBy Last second at which the call may be revealed.
    event Sealed(bytes32 indexed callId, bytes32 commitment, uint256 sealedAt, uint256 target, uint256 revealBy);

    /// @notice The call was opened.
    /// @param callId The call.
    /// @param feed The price feed the call is about.
    /// @param direction UP (1) or DOWN (2).
    /// @param salt The 32-byte salt that hid the call.
    event Revealed(bytes32 indexed callId, address indexed feed, uint8 direction, bytes32 salt);

    /// @notice The call reached its terminal state and the amount was credited to the payee.
    /// @param callId The call.
    /// @param payee The seller (PaidToSeller) or the buyer (Refunded).
    /// @param amount Test USDC base units credited.
    /// @param settlement PaidToSeller or Refunded.
    /// @param reason Why the call ended this way.
    event Settled(bytes32 indexed callId, address indexed payee, uint256 amount, Settlement settlement, Reason reason);

    /// @notice A credited balance was sent out.
    /// @param account The receiving account.
    /// @param amount Test USDC base units sent.
    event Withdrawn(address indexed account, uint256 amount);

    /// @notice A feed was allowlisted at deployment.
    /// @param feed The feed.
    /// @param minAnswer Smallest accepted answer.
    /// @param maxAnswer Largest accepted answer.
    event FeedListed(address indexed feed, int256 minAnswer, int256 maxAnswer);

    /// @notice A revealed call was scored from proven prices.
    /// @param callId The call.
    /// @param outcome HIT, MISS, FLAT or VOID.
    /// @param entryRound The round used for the entry price.
    /// @param entryPrice The entry price (0 if VOID).
    /// @param entryVoid Why the entry price was unusable, or None.
    /// @param exitRound The round used for the exit price.
    /// @param exitPrice The exit price (0 if VOID).
    /// @param exitVoid Why the exit price was unusable, or None.
    event Scored(
        bytes32 indexed callId,
        Outcome outcome,
        uint80 entryRound,
        int256 entryPrice,
        VoidReason entryVoid,
        uint80 exitRound,
        int256 exitPrice,
        VoidReason exitVoid
    );

    error ZeroAddress();
    error NotFound(bytes32 callId);
    error AlreadyExists(bytes32 callId);
    error AlreadySettled(bytes32 callId);
    error WrongState(bytes32 callId, Status status);
    error InvalidTerms(string field);
    error NotSeller();
    error TooEarly(bytes32 callId, uint256 notBefore);
    error TooLate(bytes32 callId, uint256 deadline);
    error BadOpening(bytes32 callId);
    error AmountMismatch(uint256 expected, uint256 received);
    error NothingToWithdraw();
    error NotBuyer();
    error QuoteExpired(uint256 expiry);
    error BadQuoteSignature();
    error BadFeedConfig(uint256 index);
    error FeedNotAllowed(bytes32 callId, address feed);
    error RoundBeforeReference();
    error NotFirstRound();
    error RoundIdMismatch();
    error StallNotLatest();
    error StallFeedUpdated();
    error StallTooEarly();
    error PriceOutOfRange();

    /// @notice Sets the token, the seller, the quote signer (all immutable) and the owner (pause only).
    /// @param usdc The test USDC token.
    /// @param seller The seller (publisher) account.
    /// @param quoteSigner The key that signs quotes; use a different key from the seller.
    /// @param initialOwner The owner, who can only pause and unpause new deposits.
    /// @param feedConfigs The price feeds calls may use (1 to MAX_FEEDS), each with its answer bounds. Fixed for good.
    // Deliberately not payable: the contract has no way to return ETH, so ETH sent at deployment would be locked.
    // nosemgrep: solidity.performance.non-payable-constructor.non-payable-constructor
    constructor(IERC20 usdc, address seller, address quoteSigner, address initialOwner, FeedConfig[] memory feedConfigs)
        EIP712("RefundIfWrongEscrow", "1")
        Ownable(initialOwner)
    {
        if (address(usdc) == address(0) || seller == address(0) || quoteSigner == address(0)) revert ZeroAddress();
        uint256 n = feedConfigs.length;
        if (n == 0 || n > MAX_FEEDS) revert BadFeedConfig(n);
        USDC = usdc;
        SELLER = seller;
        QUOTE_SIGNER = quoteSigner;
        address[] memory list = new address[](n);
        for (uint256 i = 0; i < n;) {
            FeedConfig memory f = feedConfigs[i];
            // Deployment-time validation of at most MAX_FEEDS entries: a bad entry must stop the deployment.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!_isValidFeedConfig(f)) revert BadFeedConfig(i);
            // Writing the allowlist is the point of this loop; it runs once, at deployment, over at most MAX_FEEDS.
            // nosemgrep: solidity.performance.state-variable-read-in-a-loop.state-variable-read-in-a-loop
            _feedBounds[f.feed] = FeedBounds({
                listed: true, minAnswer: SafeCast.toInt128(f.minAnswer), maxAnswer: SafeCast.toInt128(f.maxAnswer)
            });
            list[i] = f.feed;
            emit FeedListed(f.feed, f.minAnswer, f.maxAnswer);
            unchecked {
                ++i; // i < n <= MAX_FEEDS
            }
        }
        _feedList = list;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Owner: new deposits only
    // ---------------------------------------------------------------------------------------------------------------

    /// @notice Stops new deposits. Seal, reveal, refund and withdraw keep working.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Allows new deposits again.
    function unpause() external onlyOwner {
        _unpause();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Pure helpers, byte-identical to packages/core (checked against the core's known-answer vectors)
    // ---------------------------------------------------------------------------------------------------------------

    /// @notice Seal format v1: keccak256(abi.encode(chainId, contract, publisher, callId, feed, direction, salt)).
    /// @param chainId The chain id written into the commitment.
    /// @param escrow The escrow contract the call is sealed in.
    /// @param publisher The seller.
    /// @param callId The call.
    /// @param feed The price feed (asset).
    /// @param direction UP (1) or DOWN (2).
    /// @param salt 32 random bytes.
    /// @return The commitment.
    function commitmentOf(
        uint256 chainId,
        address escrow,
        address publisher,
        bytes32 callId,
        address feed,
        uint8 direction,
        bytes32 salt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(chainId, escrow, publisher, callId, feed, direction, salt));
    }

    /// @notice callId = keccak256(abi.encode(chainId, escrow, buyer, quoteId)). The buyer is part of the id.
    /// @param chainId The chain id.
    /// @param escrow The escrow contract.
    /// @param buyer The buyer.
    /// @param quoteId The quote id.
    /// @return The call id.
    function callIdOf(uint256 chainId, address escrow, address buyer, bytes32 quoteId) public pure returns (bytes32) {
        return keccak256(abi.encode(chainId, escrow, buyer, quoteId));
    }

    // ---------------------------------------------------------------------------------------------------------------
    // State machine
    // ---------------------------------------------------------------------------------------------------------------

    /// @notice Pays the quoted amount of test USDC into escrow for a new call, after the buyer approved the escrow.
    /// @param quote The quote; the caller must be its buyer.
    /// @param quoteSignature The quote signer's EIP-712 signature over `quote`.
    /// @return callId The new call's id.
    function deposit(Quote calldata quote, bytes calldata quoteSignature)
        external
        nonReentrant
        whenNotPaused
        returns (bytes32 callId)
    {
        if (msg.sender != quote.buyer) revert NotBuyer();
        callId = _open(quote, quoteSignature);
        uint256 balanceBefore = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(msg.sender, address(this), quote.terms.amount); // msg.sender == quote.buyer (checked)
        _checkReceived(balanceBefore, quote.terms.amount);
    }

    /// @notice Pays into escrow with the buyer's EIP-3009 authorization, so the buyer needs no gas and no approval.
    /// Anyone may relay it. The authorization's nonce must be the call id, which binds the payment to this call.
    /// @param quote The quote.
    /// @param quoteSignature The quote signer's EIP-712 signature over `quote`.
    /// @param auth The buyer's `receiveWithAuthorization` signature for `quote.terms.amount` to this escrow.
    /// @return callId The new call's id.
    function depositWithAuthorization(Quote calldata quote, bytes calldata quoteSignature, Authorization calldata auth)
        external
        nonReentrant
        whenNotPaused
        returns (bytes32 callId)
    {
        callId = _open(quote, quoteSignature);
        uint256 balanceBefore = USDC.balanceOf(address(this));
        IERC3009(address(USDC))
            .receiveWithAuthorization(
                quote.buyer,
                address(this),
                quote.terms.amount,
                auth.validAfter,
                auth.validBefore,
                callId,
                auth.v,
                auth.r,
                auth.s
            );
        _checkReceived(balanceBefore, quote.terms.amount);
    }

    /// @notice The seller commits to the call. Only the hash is public until reveal.
    /// @param callId The call.
    /// @param commitment Seal format v1 commitment (see `commitmentOf`).
    function seal(bytes32 callId, bytes32 commitment) external {
        Escrow storage e = _existing(callId);
        if (e.status == Status.Settled) revert AlreadySettled(callId);
        if (e.status != Status.Paid) revert WrongState(callId, e.status);
        if (msg.sender != SELLER) revert NotSeller();
        uint256 deadline = _sealDeadline(e);
        if (block.timestamp > deadline) revert TooLate(callId, deadline);

        e.commitment = commitment;
        e.sealedAt = _now();
        e.status = Status.Sealed;
        emit Sealed(callId, commitment, block.timestamp, _target(e), _revealBy(e));
    }

    /// @notice Opens a sealed call. Anyone holding the opening may reveal, between the target time and `revealBy`.
    /// @param callId The call.
    /// @param feed The price feed (asset).
    /// @param direction UP (1) or DOWN (2).
    /// @param salt The salt used in the commitment.
    function reveal(bytes32 callId, address feed, uint8 direction, bytes32 salt) external {
        Escrow storage e = _existing(callId);
        if (e.status == Status.Settled) revert AlreadySettled(callId);
        if (e.status != Status.Sealed) revert WrongState(callId, e.status);
        uint256 target = _target(e);
        if (block.timestamp < target) revert TooEarly(callId, target);
        uint256 deadline = _revealBy(e);
        if (block.timestamp > deadline) revert TooLate(callId, deadline);
        if (direction == 0 || direction > DOWN) revert BadOpening(callId); // only UP (1) and DOWN (2) are valid
        if (commitmentOf(block.chainid, address(this), SELLER, callId, feed, direction, salt) != e.commitment) {
            revert BadOpening(callId);
        }
        // The seller cannot point a call at a feed it controls: only feeds fixed at deployment count.
        if (!_feedBounds[feed].listed) revert FeedNotAllowed(callId, feed);

        e.feed = feed;
        e.direction = direction;
        e.revealedAt = _now();
        e.status = Status.Revealed;
        emit Revealed(callId, feed, direction, salt);
    }

    /// @notice Refunds the buyer once the deadline for the call's current state has passed. Anyone may call it.
    /// Not sealed by the seal deadline, not revealed by `revealBy`, or not settled by `settleBy`: refund.
    /// @param callId The call.
    function refund(bytes32 callId) external nonReentrant {
        Escrow storage e = _existing(callId);
        Status status = e.status;
        Reason reason;
        uint256 deadline;
        if (status == Status.Paid) {
            deadline = _sealDeadline(e);
            reason = Reason.NotSealed;
        } else if (status == Status.Sealed) {
            deadline = _revealBy(e);
            reason = Reason.NotRevealed;
        } else if (status == Status.Revealed) {
            deadline = _settleBy(e);
            reason = Reason.NotSettled;
        } else {
            revert AlreadySettled(callId);
        }
        // Deadlines are inclusive, exactly as in packages/core: the refund opens one second after the deadline.
        if (block.timestamp <= deadline) revert TooEarly(callId, deadline + 1);
        _settle(callId, e, Settlement.Refunded, reason);
    }

    /// @notice Scores a revealed call from proven feed prices and credits the payee. Anyone may call it, until
    /// `settleBy`. Unusable prices make the call VOID (refund); malformed proofs revert, so nobody can force a VOID.
    /// @param callId The call.
    /// @param entry Proof of the entry price: the first round at or after the seal time (or a stall proof).
    /// @param exit Proof of the exit price: the first round at or after the target time (or a stall proof).
    function settle(bytes32 callId, RoundProof calldata entry, RoundProof calldata exit) external nonReentrant {
        Escrow storage e = _existing(callId);
        if (e.status == Status.Settled) revert AlreadySettled(callId);
        if (e.status != Status.Revealed) revert WrongState(callId, e.status);
        uint256 deadline = _settleBy(e);
        if (block.timestamp > deadline) revert TooLate(callId, deadline);

        PriceCheck memory pe = _provePrice(e.feed, entry, e.sealedAt, e.terms.maxGap);
        PriceCheck memory px = _provePrice(e.feed, exit, _target(e), e.terms.maxGap);
        Outcome outcome = (pe.ok && px.ok) ? score(e.direction, pe.price, px.price, e.terms.flatBandBps) : Outcome.Void;
        (Settlement settlement, Reason reason) = _payout(outcome);
        // The only calls before these events are view reads (STATICCALL) of an allowlisted feed, which cannot
        // change state or reenter; every entry point is nonReentrant.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Scored(callId, outcome, pe.roundId, pe.price, pe.reason, px.roundId, px.price, px.reason);
        _settle(callId, e, settlement, reason);
    }

    /// @notice Sends the caller's credited balance (pull payment).
    /// @return amount Test USDC base units sent.
    function withdraw() external nonReentrant returns (uint256 amount) {
        amount = owed[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        owed[msg.sender] = 0;
        totalOwed -= amount;
        emit Withdrawn(msg.sender, amount);
        USDC.safeTransfer(msg.sender, amount);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------------------------

    /// @notice The allowlisted feeds.
    /// @return The feed addresses, in deployment order.
    function feeds() external view returns (address[] memory) {
        return _feedList;
    }

    /// @notice A feed's allowlist entry.
    /// @param feed The feed.
    /// @return listed Whether calls may use it.
    /// @return minAnswer Smallest accepted answer.
    /// @return maxAnswer Largest accepted answer.
    function feedBounds(address feed) external view returns (bool listed, int256 minAnswer, int256 maxAnswer) {
        FeedBounds memory b = _feedBounds[feed];
        return (b.listed, b.minAnswer, b.maxAnswer);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Rules, identical to packages/core/src/rules.ts (checked against the core's rules vectors)
    // ---------------------------------------------------------------------------------------------------------------

    /// @notice Checks the round proven to be the first at or after `referenceTime`, in the core's order.
    /// @dev Reverts for a round older than its reference time (a malformed proof, never a VOID).
    /// @param r The round.
    /// @param referenceTime The seal time (entry) or target time (exit).
    /// @param maxGap Longest accepted gap between the reference time and the round.
    /// @param nowTime The current time.
    /// @param minAnswer Smallest accepted answer.
    /// @param maxAnswer Largest accepted answer.
    /// @return ok Whether the price is usable.
    /// @return reason Why not, or None.
    /// @return price The price if usable, else 0.
    function checkPrice(
        Round memory r,
        uint256 referenceTime,
        uint256 maxGap,
        uint256 nowTime,
        int256 minAnswer,
        int256 maxAnswer
    ) public pure returns (bool ok, VoidReason reason, int256 price) {
        if (r.updatedAt < referenceTime) revert RoundBeforeReference();
        if (r.answer <= 0) return (false, VoidReason.NonPositive, 0);
        if (r.answer > INT128_MAX) return (false, VoidReason.Overflow, 0);
        if (r.answeredInRound < r.roundId) return (false, VoidReason.StaleRound, 0);
        if (r.updatedAt > nowTime) return (false, VoidReason.FutureTimestamp, 0);
        if (r.updatedAt - referenceTime > maxGap) return (false, VoidReason.Stalled, 0);
        if (r.answer < minAnswer || r.answer > maxAnswer) return (false, VoidReason.OutOfBounds, 0);
        return (true, VoidReason.None, r.answer);
    }

    /// @notice Integer-only scoring: FLAT if |exit - entry| * 10_000 <= entry * flatBandBps, then HIT or MISS.
    /// @param direction UP (1) or DOWN (2).
    /// @param entry Entry price, 1 to INT128_MAX.
    /// @param exit Exit price, 1 to INT128_MAX.
    /// @param flatBandBps Flat band in basis points.
    /// @return The outcome (never VOID).
    function score(uint8 direction, int256 entry, int256 exit, uint256 flatBandBps) public pure returns (Outcome) {
        if (entry <= 0 || exit <= 0 || entry > INT128_MAX || exit > INT128_MAX) revert PriceOutOfRange();
        uint256 en = SafeCast.toUint256(entry);
        uint256 ex = SafeCast.toUint256(exit);
        uint256 diff = ex > en ? ex - en : en - ex;
        if (diff * 10_000 <= en * flatBandBps) return Outcome.Flat;
        return ((direction == UP) == (ex > en)) ? Outcome.Hit : Outcome.Miss;
    }

    /// @notice The EIP-712 digest the quote signer signs for `quote` (domain "RefundIfWrongEscrow", version "1").
    /// @param quote The quote.
    /// @return The digest.
    function quoteDigest(Quote calldata quote) external view returns (bytes32) {
        return _hashTypedDataV4(_hashQuote(quote));
    }

    /// @notice The full record of a call.
    /// @param callId The call.
    /// @return The escrow record.
    function getEscrow(bytes32 callId) external view returns (Escrow memory) {
        return _existing(callId);
    }

    /// @notice The call's deadlines. Target, revealBy and settleBy are 0 until the call is sealed.
    /// @param callId The call.
    /// @return sealDeadline Last second at which the seller may seal.
    /// @return target Exit reference time.
    /// @return revealBy Last second at which the call may be revealed.
    /// @return settleBy Last second at which a revealed call may be settled.
    function deadlines(bytes32 callId)
        external
        view
        returns (uint256 sealDeadline, uint256 target, uint256 revealBy, uint256 settleBy)
    {
        Escrow storage e = _existing(callId);
        sealDeadline = _sealDeadline(e);
        if (e.sealedAt != 0) {
            target = _target(e);
            revealBy = _revealBy(e);
            settleBy = _settleBy(e);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------------------------

    /// @dev Checks the quote and opens the escrow record. The caller then pulls the funds.
    function _open(Quote calldata quote, bytes calldata quoteSignature) private returns (bytes32 callId) {
        _checkQuote(quote, quoteSignature);
        Terms calldata terms = quote.terms;
        callId = callIdOf(block.chainid, address(this), quote.buyer, quote.quoteId);
        Escrow storage e = _escrows[callId];
        if (e.status != Status.None) revert AlreadyExists(callId);
        e.buyer = quote.buyer;
        e.status = Status.Paid;
        e.paidAt = _now();
        e.terms = terms;
        totalOpen = totalOpen + terms.amount;
        // The only call before this event is the ecrecover precompile in _checkQuote (a staticcall that cannot
        // reenter); the token transfer comes after it, and every entry point is nonReentrant.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Deposited(callId, quote.buyer, quote.quoteId, terms.amount);
    }

    /// @dev Terms within bounds, quote not expired (expiry inclusive), and signed by QUOTE_SIGNER (no malleable sigs).
    function _checkQuote(Quote calldata quote, bytes calldata quoteSignature) private view {
        _checkTerms(quote.terms);
        if (block.timestamp > quote.expiry) revert QuoteExpired(quote.expiry);
        (address signer, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(_hashTypedDataV4(_hashQuote(quote)), quoteSignature);
        if (err != ECDSA.RecoverError.NoError || signer != QUOTE_SIGNER) revert BadQuoteSignature();
    }

    function _checkReceived(uint256 balanceBefore, uint256 amount) private view {
        uint256 received = USDC.balanceOf(address(this)) - balanceBefore;
        if (received != amount) revert AmountMismatch(amount, received);
    }

    function _hashQuote(Quote calldata quote) private pure returns (bytes32) {
        return keccak256(abi.encode(QUOTE_TYPEHASH, quote.buyer, quote.quoteId, quote.expiry, _hashTerms(quote.terms)));
    }

    function _hashTerms(Terms calldata t) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                TERMS_TYPEHASH,
                t.amount,
                t.horizon,
                t.sealWindow,
                t.maxGap,
                t.revealWindow,
                t.settleWindow,
                t.flatBandBps
            )
        );
    }

    /// @dev Proves one price from the call's feed. Malformed proofs revert; unusable prices come back as VOID.
    function _provePrice(address feed, RoundProof calldata proof, uint256 referenceTime, uint256 maxGap)
        private
        view
        returns (PriceCheck memory c)
    {
        c.roundId = proof.roundId;
        if (proof.stall) {
            Round memory latest = _latestRound(feed);
            if (latest.roundId != proof.roundId) revert StallNotLatest();
            if (latest.updatedAt >= referenceTime) revert StallFeedUpdated();
            if (block.timestamp <= referenceTime + maxGap) revert StallTooEarly();
            c.reason = VoidReason.Stalled;
            return c;
        }
        Round memory r = _round(feed, proof.roundId);
        if (proof.roundId > 1) {
            if (_round(feed, proof.roundId - 1).updatedAt >= referenceTime) revert NotFirstRound();
        }
        FeedBounds memory b = _feedBounds[feed];
        (c.ok, c.reason, c.price) = checkPrice(r, referenceTime, maxGap, block.timestamp, b.minAnswer, b.maxAnswer);
    }

    function _isValidFeedConfig(FeedConfig memory f) private view returns (bool) {
        return f.feed.code.length > 0 && f.minAnswer >= 1 && f.maxAnswer <= INT128_MAX && f.minAnswer <= f.maxAnswer
            && !_feedBounds[f.feed].listed;
    }

    function _round(address feed, uint80 roundId) private view returns (Round memory r) {
        (r.roundId, r.answer, r.startedAt, r.updatedAt, r.answeredInRound) = IAggregatorV3(feed).getRoundData(roundId);
        if (r.roundId != roundId) revert RoundIdMismatch();
    }

    function _latestRound(address feed) private view returns (Round memory r) {
        (r.roundId, r.answer, r.startedAt, r.updatedAt, r.answeredInRound) = IAggregatorV3(feed).latestRoundData();
    }

    /// @dev HIT pays the seller; MISS, FLAT (open question 9: conservative default) and VOID refund the buyer.
    function _payout(Outcome outcome) private pure returns (Settlement, Reason) {
        if (outcome == Outcome.Hit) return (Settlement.PaidToSeller, Reason.Hit);
        if (outcome == Outcome.Miss) return (Settlement.Refunded, Reason.Miss);
        if (outcome == Outcome.Flat) return (Settlement.Refunded, Reason.Flat);
        return (Settlement.Refunded, Reason.Void);
    }

    function _settle(bytes32 callId, Escrow storage e, Settlement settlement, Reason reason) private {
        uint256 amount = e.terms.amount;
        address payee = settlement == Settlement.PaidToSeller ? SELLER : e.buyer;
        e.status = Status.Settled;
        e.settlement = settlement;
        e.reason = reason;
        e.settledAt = _now();
        totalOpen -= amount;
        owed[payee] += amount;
        totalOwed = totalOwed + amount;
        emit Settled(callId, payee, amount, settlement, reason);
    }

    function _now() private view returns (uint64) {
        return SafeCast.toUint64(block.timestamp);
    }

    function _existing(bytes32 callId) private view returns (Escrow storage e) {
        e = _escrows[callId];
        if (e.status == Status.None) revert NotFound(callId);
    }

    function _sealDeadline(Escrow storage e) private view returns (uint256) {
        return uint256(e.paidAt) + e.terms.sealWindow;
    }

    function _target(Escrow storage e) private view returns (uint256) {
        return uint256(e.sealedAt) + e.terms.horizon;
    }

    function _revealBy(Escrow storage e) private view returns (uint256) {
        return _target(e) + e.terms.maxGap + e.terms.revealWindow;
    }

    function _settleBy(Escrow storage e) private view returns (uint256) {
        return _revealBy(e) + e.terms.settleWindow;
    }

    function _checkTerms(Terms calldata t) private pure {
        if (t.amount < MIN_AMOUNT || t.amount > MAX_AMOUNT) revert InvalidTerms("amount");
        if (t.horizon < MIN_HORIZON || t.horizon > MAX_HORIZON) revert InvalidTerms("horizon");
        if (t.sealWindow < MIN_SEAL_WINDOW || t.sealWindow > MAX_SEAL_WINDOW) revert InvalidTerms("sealWindow");
        if (t.maxGap < MIN_MAX_GAP || t.maxGap > MAX_MAX_GAP) revert InvalidTerms("maxGap");
        if (t.revealWindow < MIN_REVEAL_WINDOW || t.revealWindow > MAX_REVEAL_WINDOW) {
            revert InvalidTerms("revealWindow");
        }
        if (t.settleWindow < MIN_SETTLE_WINDOW || t.settleWindow > MAX_SETTLE_WINDOW) {
            revert InvalidTerms("settleWindow");
        }
        if (t.flatBandBps > MAX_FLAT_BAND_BPS) revert InvalidTerms("flatBandBps");
    }
}
