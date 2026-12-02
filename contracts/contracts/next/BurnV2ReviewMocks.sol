// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IReviewMint {
    function mint(address to, uint256 amount) external;
}

/// Test only, for the BurnFundV2 / V4BuyRoute review. Stands in for the UniversalRouter. It records exactly what
/// V4BuyRoute sends it, so the test can decode every byte, and it can pretend to deliver tokens (by minting a
/// MockToken to a chosen address) and hand some HYPE back to its caller, which the real router never does.
contract RecordingRouter {
    bytes public commands;
    bytes public input0;
    bytes public input1;
    uint256 public inputCount;
    uint256 public deadline;
    uint256 public value;

    address public token;
    address public payTo;
    uint256 public mintAmount;
    uint256 public refund;

    function setUp(address token_, address payTo_, uint256 mintAmount_, uint256 refund_) external {
        token = token_;
        payTo = payTo_;
        mintAmount = mintAmount_;
        refund = refund_;
    }

    function execute(bytes calldata c, bytes[] calldata inputs, uint256 d) external payable {
        commands = c;
        inputCount = inputs.length;
        input0 = inputs[0];
        input1 = inputs[1];
        deadline = d;
        value = msg.value;
        if (mintAmount != 0) IReviewMint(token).mint(payTo, mintAmount);
        if (refund != 0) {
            (bool ok, ) = msg.sender.call{value: refund}("");
            require(ok, "refund");
        }
    }
}
