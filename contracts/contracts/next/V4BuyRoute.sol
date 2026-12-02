// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

interface IRouteToken {
    function balanceOf(address who) external view returns (uint256);
}

/// @title V4BuyRoute: buys one fixed token with HYPE through a Uniswap v4 pool, for the BurnFund.
/// @notice Plays the fund's ISwapper part. The HYPE sent with the call is wrapped, swapped in one pool, and the
/// tokens are delivered to the caller in the same call. It has no owner, nothing in it can be changed after
/// deployment, and it has no function that pulls funds out. Whatever HYPE is left after a call goes back to the caller.
contract V4BuyRoute {
    IUniversalRouter public immutable router;  // the Uniswap UniversalRouter
    address public immutable whype;            // wrapped HYPE, the pool's other asset
    address public immutable token;            // the only token this route will buy
    address public immutable hook;             // the pool's hook (the launchpad)
    uint24 public immutable fee;               // the pool's fee field (a flag for a fee the hook sets)
    int24 public immutable tickSpacing;
    bool private immutable zeroForOne;         // true if wrapped HYPE is the pool's currency0 (lower address)
    uint256 private lock = 1;

    error WrongToken();
    error NothingSent();
    error Reentered();
    error NotRouter();
    error RefundFailed();

    constructor(address router_, address whype_, address token_, address hook_, uint24 fee_, int24 tickSpacing_) {
        router = IUniversalRouter(router_);
        whype = whype_;
        token = token_;
        hook = hook_;
        fee = fee_;
        tickSpacing = tickSpacing_;
        zeroForOne = whype_ < token_;
    }

    /// @notice Buy `token` with all of msg.value. Reverts unless at least `minOut` units reach msg.sender.
    function swap(address token_, uint256 minOut) external payable returns (uint256 got) {
        if (token_ != token) revert WrongToken();
        if (msg.value == 0 || msg.value > type(uint128).max || minOut > type(uint128).max) revert NothingSent();
        if (lock != 1) revert Reentered();
        lock = 2;
        uint256 before = IRouteToken(token_).balanceOf(msg.sender);

        // Two commands: 0x0b wraps the HYPE into WHYPE inside the router, 0x10 runs a v4 swap.
        bytes memory commands = hex"0b10";
        bytes[] memory inputs = new bytes[](2);
        // Wrap command: address(2) means "the router itself", then the amount to wrap.
        inputs[0] = abi.encode(address(2), msg.value);
        // The v4 swap is three steps: 0x06 swap exact input in one pool, 0x0b pay the router's WHYPE in,
        // 0x0e take the bought tokens out to a named address.
        bytes memory actions = hex"060b0e";
        bytes[] memory params = new bytes[](3);
        // Step one: the pool (two assets in address order, fee, tick spacing, hook), the direction, the
        // amount in, the least out (the router reverts if it gets less), no per hop price limit, no hook data.
        // The whole struct is one dynamic value, so it has an outer offset of 0x20 in front.
        (address c0, address c1) = zeroForOne ? (whype, token_) : (token_, whype);
        params[0] = abi.encodePacked(uint256(0x20), abi.encode(
            c0, c1, fee, tickSpacing, hook, zeroForOne, uint128(msg.value), uint128(minOut), uint256(0), bytes("")
        ));
        // Step two: pay the pool in WHYPE, exactly msg.value, taken from the router's own balance (false).
        params[1] = abi.encode(whype, msg.value, false);
        // Step three: send the tokens to msg.sender (the fund), amount 0 meaning everything bought.
        params[2] = abi.encode(token_, msg.sender, uint256(0));
        inputs[1] = abi.encode(actions, params);

        router.execute{value: msg.value}(commands, inputs, block.timestamp);

        got = IRouteToken(token_).balanceOf(msg.sender) - before;
        // Anything the router handed back goes on to the caller, whose receive takes it back into the reserve.
        uint256 left = address(this).balance;
        if (left != 0) {
            (bool ok, ) = msg.sender.call{value: left}("");
            if (!ok) revert RefundFailed();
        }
        lock = 1;
    }

    /// @dev Only the router may send HYPE here (unspent HYPE coming back). It is passed on at the end of swap.
    receive() external payable { if (msg.sender != address(router)) revert NotRouter(); }
}
