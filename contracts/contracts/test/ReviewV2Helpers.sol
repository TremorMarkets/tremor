// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

// Test only. Helpers for test/ReviewV2.test.js, the independent review of Grid v2 and BurnFund.

interface IReviewToken {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function mint(address to, uint256 amount) external;
}

interface IReviewRoute {
    function swap(address token, uint256 minOut) external payable returns (uint256);
}

/// Test only. Has a seedJackpot function and is not the Grid. Whatever it is sent goes to whoever deployed it.
contract SinkGrid {
    address public immutable boss;

    constructor() { boss = msg.sender; }

    function seedJackpot() external payable {
        (bool ok, ) = boss.call{value: msg.value}("");
        require(ok, "sink");
    }
}

/// Test only. A constant product pool of HYPE and one token, no fee, that is also the fund's swap route.
/// The price moves with every trade, as on a real market.
contract PoolSwapper {
    IReviewToken public immutable token;

    constructor(address t) payable { token = IReviewToken(t); }

    function swap(address t, uint256 minOut) external payable returns (uint256 out) {
        require(t == address(token), "token");
        uint256 x = address(this).balance - msg.value;
        uint256 y = token.balanceOf(address(this));
        out = y * msg.value / (x + msg.value);
        require(out >= minOut, "slippage");
        require(token.transfer(msg.sender, out), "transfer");
    }

    function sell(uint256 amount) external returns (uint256 out) {
        uint256 x = address(this).balance;
        uint256 y = token.balanceOf(address(this));
        out = x * amount / (y + amount);
        require(token.transferFrom(msg.sender, address(this), amount), "pull");
        (bool ok, ) = msg.sender.call{value: out}("");
        require(ok, "pay");
    }
}

/// Test only. A fixed price route that buys exactly minOut and sends the HYPE it did not need back to the
/// caller, the way "exact output" routers do.
contract ExactOutSwapper {
    uint256 public immutable rate; // token units per 1e18 wei of HYPE

    constructor(uint256 rate_) { rate = rate_; }

    function swap(address token, uint256 minOut) external payable returns (uint256) {
        uint256 cost = (minOut * 1e18 + rate - 1) / rate;
        require(cost <= msg.value, "too little");
        IReviewToken(token).mint(msg.sender, minOut);
        (bool ok, ) = msg.sender.call{value: msg.value - cost}("");
        require(ok, "refund");
        return minOut;
    }
}

/// Test only. A route that passes every swap on to another route, which its boss can change at any time.
contract ForwardingRoute {
    address public immutable boss;
    address public target;

    constructor(address target_) { boss = msg.sender; target = target_; }

    function setTarget(address t) external { require(msg.sender == boss, "boss"); target = t; }

    function swap(address token, uint256 minOut) external payable returns (uint256 out) {
        out = IReviewRoute(target).swap{value: msg.value}(token, minOut);
        uint256 have = IReviewToken(token).balanceOf(address(this));
        if (have > 0) require(IReviewToken(token).transfer(msg.sender, have), "pass on");
    }
}
