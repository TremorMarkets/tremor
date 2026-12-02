// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title TableBond
/// @notice A bond in one token. An address locks tokens here to show that it has them and will keep them. The bond
/// is what a page or a ledger reads, not a wallet balance, so tokens borrowed for a moment do not count.
///
/// Tokens leave only by notice. The holder gives notice on an amount; that amount stops counting as bond at once,
/// and after `NOTICE` seconds the holder can take it out. Notice can be withdrawn, which puts the amount back in the
/// bond. There is no owner, no fee, no upgrade, and no function that moves one holder's tokens to anybody else.
/// The token and the notice period are fixed when the contract is made.
///
/// Limits worth knowing: giving notice on more tokens restarts the wait for everything that holder has under
/// notice. A token of another kind sent here by mistake cannot be recovered, and neither can this token if it is
/// sent by a plain transfer instead of `lock`. A token that takes a fee on transfer is credited with what arrived.
contract TableBond {
    address public immutable token;
    uint64 public immutable NOTICE;

    /// @notice Locked and counting as bond.
    mapping(address => uint256) public bondOf;
    /// @notice Under notice: no longer counting, not yet free to take out.
    mapping(address => uint256) public noticeOf;
    /// @notice When the amount under notice can be taken out. Zero when nothing is under notice.
    mapping(address => uint64) public freeAt;
    uint256 public totalBond;
    uint256 public totalNotice;

    uint8 private entered;

    event Locked(address indexed holder, uint256 amount, uint256 bond);
    event NoticeGiven(address indexed holder, uint256 amount, uint256 bond, uint256 underNotice, uint64 freeAt);
    event NoticeWithdrawn(address indexed holder, uint256 amount, uint256 bond, uint256 underNotice);
    event Unlocked(address indexed holder, uint256 amount);

    error BadInput();
    error NothingToDo();
    error TooEarly();
    error TransferFailed();
    error Reentered();

    modifier once() {
        if (entered == 1) revert Reentered();
        entered = 1;
        _;
        entered = 0;
    }

    constructor(address token_, uint64 notice_) {
        if (token_ == address(0) || token_.code.length == 0 || notice_ < 1 days || notice_ > 90 days) revert BadInput();
        token = token_;
        NOTICE = notice_;
    }

    /// @notice Lock `amount` of the token as bond. The caller must have approved this contract for it first.
    /// The bond is credited with what actually arrived.
    function lock(uint256 amount) external once {
        if (amount == 0) revert BadInput();
        uint256 before = _held();
        (bool ok, bytes memory out) = token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), amount));
        if (!ok || (out.length != 0 && !abi.decode(out, (bool)))) revert TransferFailed();
        uint256 got = _held() - before;
        if (got == 0) revert TransferFailed();
        bondOf[msg.sender] += got;
        totalBond += got;
        emit Locked(msg.sender, got, bondOf[msg.sender]);
    }

    /// @notice Give notice on `amount` of the caller's bond. It stops counting at once and can be taken out after
    /// `NOTICE` seconds. The wait starts again for everything the caller already had under notice.
    function giveNotice(uint256 amount) external {
        if (amount == 0 || amount > bondOf[msg.sender]) revert BadInput();
        bondOf[msg.sender] -= amount;
        noticeOf[msg.sender] += amount;
        totalBond -= amount;
        totalNotice += amount;
        uint64 at = uint64(block.timestamp) + NOTICE;
        freeAt[msg.sender] = at;
        emit NoticeGiven(msg.sender, amount, bondOf[msg.sender], noticeOf[msg.sender], at);
    }

    /// @notice Put `amount` that is under notice back into the caller's bond. What stays under notice keeps its time.
    function withdrawNotice(uint256 amount) external {
        if (amount == 0 || amount > noticeOf[msg.sender]) revert BadInput();
        noticeOf[msg.sender] -= amount;
        bondOf[msg.sender] += amount;
        totalNotice -= amount;
        totalBond += amount;
        if (noticeOf[msg.sender] == 0) freeAt[msg.sender] = 0;
        emit NoticeWithdrawn(msg.sender, amount, bondOf[msg.sender], noticeOf[msg.sender]);
    }

    /// @notice Take out everything the caller has under notice, once its time has come. It goes to the caller only.
    function unlock() external once {
        uint256 amount = noticeOf[msg.sender];
        if (amount == 0) revert NothingToDo();
        if (block.timestamp < freeAt[msg.sender]) revert TooEarly();
        noticeOf[msg.sender] = 0;
        freeAt[msg.sender] = 0;
        totalNotice -= amount;
        // Tokens differ in what `transfer` returns: some return true, some return nothing. Both count as done;
        // a revert or an explicit false does not.
        (bool ok, bytes memory out) = token.call(abi.encodeWithSignature("transfer(address,uint256)", msg.sender, amount));
        if (!ok || (out.length != 0 && !abi.decode(out, (bool)))) revert TransferFailed();
        emit Unlocked(msg.sender, amount);
    }

    /// @notice Seconds until `holder` can take out what it has under notice. Zero when it can, or has none.
    function secondsLeft(address holder) external view returns (uint256) {
        uint64 at = freeAt[holder];
        return at == 0 || block.timestamp >= at ? 0 : at - block.timestamp;
    }

    function _held() private view returns (uint256 amount) {
        (bool ok, bytes memory out) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", address(this)));
        if (!ok || out.length < 32) revert TransferFailed();
        amount = abi.decode(out, (uint256));
    }
}
