// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title TokenLock
/// @notice Holds one token for one address until a fixed time. Tokens are locked by sending them to this contract
/// in the ordinary way. Until `unlockAt` nothing can take them out: there is no owner, no upgrade, and no function
/// that moves them early. From `unlockAt` on, anyone can call `release`, and everything held goes to `beneficiary`
/// and nowhere else. The token, the beneficiary and the time are fixed when the contract is made.
///
/// Limits worth knowing: a token of another kind sent here by mistake cannot be recovered. Tokens sent after a
/// release can be released again, to the same beneficiary.
contract TokenLock {
    address public immutable token;
    address public immutable beneficiary;
    uint64 public immutable unlockAt;

    event Released(address indexed to, uint256 amount);

    error BadInput();
    error TooEarly();
    error NothingLocked();
    error TransferFailed();

    constructor(address token_, address beneficiary_, uint64 unlockAt_) {
        if (token_ == address(0) || token_.code.length == 0 || beneficiary_ == address(0) || unlockAt_ <= block.timestamp) revert BadInput();
        token = token_;
        beneficiary = beneficiary_;
        unlockAt = unlockAt_;
    }

    /// @notice How much of the token this contract holds now.
    function locked() public view returns (uint256 amount) {
        (bool ok, bytes memory out) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", address(this)));
        if (!ok || out.length < 32) revert TransferFailed();
        amount = abi.decode(out, (uint256));
    }

    /// @notice Seconds left until the tokens can be released. Zero once they can.
    function secondsLeft() external view returns (uint256) {
        return block.timestamp >= unlockAt ? 0 : unlockAt - block.timestamp;
    }

    /// @notice After `unlockAt`, send everything held to the beneficiary. Anyone can call it.
    function release() external {
        if (block.timestamp < unlockAt) revert TooEarly();
        uint256 amount = locked();
        if (amount == 0) revert NothingLocked();
        // Tokens differ in what `transfer` returns: some return true, some return nothing. Both count as done;
        // a revert or an explicit false does not.
        (bool ok, bytes memory out) = token.call(abi.encodeWithSignature("transfer(address,uint256)", beneficiary, amount));
        if (!ok || (out.length != 0 && !abi.decode(out, (bool)))) revert TransferFailed();
        emit Released(beneficiary, amount);
    }
}
