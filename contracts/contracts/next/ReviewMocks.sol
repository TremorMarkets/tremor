// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IReviewToken {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// Test only, for the TableBond review. Stands in for a swap route that sells a token it already holds (it cannot
/// mint, because the real $TREMOR code used in the review tests has no mint). It sells `rate` token units per
/// 1e18 wei of HYPE and sends them to the caller with a plain transfer.
contract ReviewSwapper {
    uint256 public rate;

    constructor(uint256 rate_) { rate = rate_; }

    function swap(address token, uint256) external payable returns (uint256 out) {
        out = msg.value * rate / 1e18;
        require(IReviewToken(token).transfer(msg.sender, out), "transfer");
    }
}
