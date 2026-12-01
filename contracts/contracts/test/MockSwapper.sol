// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IMintable {
    function mint(address to, uint256 amount) external;
}

interface IFundDoors {
    function buyAndBurn(uint256 amount, uint256 minOut) external;
    function withdraw() external;
    function returnToPlayers() external;
}

/// Test only. Stands in for the contract that swaps HYPE for the token. It sells at a fixed rate and mints what
/// it sells straight to the caller. A mode makes it misbehave in one particular way.
contract MockSwapper {
    uint8 public constant HONEST = 0;
    uint8 public constant SHORT = 1;     // delivers one token unit less than minOut and says it delivered minOut
    uint8 public constant NOTHING = 2;   // keeps the HYPE, delivers nothing, says 0
    uint8 public constant REVERTS = 3;
    uint8 public constant REENTERS = 4;  // calls back into the fund, then delivers honestly
    uint8 public constant LIES = 5;      // keeps the HYPE, delivers nothing, says it delivered plenty
    uint8 public constant REFUNDS = 6;   // sends all the HYPE back to the caller and still delivers

    uint256 public rate;   // token units per 1e18 wei of HYPE
    uint8 public mode;
    // What happened to each call back into the fund: 0 not tried, 1 got in, 2 kept out.
    uint8 public triedBuy;
    uint8 public triedWithdraw;
    uint8 public triedReturn;

    constructor(uint256 rate_) { rate = rate_; }

    function setMode(uint8 m) external { mode = m; }
    function setRate(uint256 r) external { rate = r; }

    function swap(address token, uint256 minOut) external payable returns (uint256 out) {
        uint8 m = mode;
        if (m == REVERTS) revert("swap failed");
        out = msg.value * rate / 1e18;
        if (m == NOTHING) return 0;
        if (m == LIES) return out > minOut ? out : minOut;
        if (m == SHORT) { IMintable(token).mint(msg.sender, minOut - 1); return minOut; }
        if (m == REENTERS) {
            try IFundDoors(msg.sender).buyAndBurn(1, 1) { triedBuy = 1; } catch { triedBuy = 2; }
            try IFundDoors(msg.sender).withdraw() { triedWithdraw = 1; } catch { triedWithdraw = 2; }
            try IFundDoors(msg.sender).returnToPlayers() { triedReturn = 1; } catch { triedReturn = 2; }
        }
        if (m == REFUNDS) {
            (bool ok, ) = msg.sender.call{value: msg.value}("");
            require(ok, "refund");
        }
        IMintable(token).mint(msg.sender, out);
    }
}

/// Test only. A payee that tries every door of the fund again while it is being paid.
contract HostilePayee {
    address public fund;
    uint8 public triedBuy;
    uint8 public triedWithdraw;
    uint8 public triedReturn;

    function setFund(address f) external { fund = f; }

    receive() external payable {
        try IFundDoors(fund).buyAndBurn(1, 1) { triedBuy = 1; } catch { triedBuy = 2; }
        try IFundDoors(fund).withdraw() { triedWithdraw = 1; } catch { triedWithdraw = 2; }
        try IFundDoors(fund).returnToPlayers() { triedReturn = 1; } catch { triedReturn = 2; }
    }
}

/// Test only. Stands in for a Grid whose seedJackpot calls back into the fund.
contract HostileGrid {
    uint8 public triedBuy;
    uint8 public triedWithdraw;
    uint8 public triedReturn;
    uint256 public seeded;

    function seedJackpot() external payable {
        seeded += msg.value;
        try IFundDoors(msg.sender).buyAndBurn(1, 1) { triedBuy = 1; } catch { triedBuy = 2; }
        try IFundDoors(msg.sender).withdraw() { triedWithdraw = 1; } catch { triedWithdraw = 2; }
        try IFundDoors(msg.sender).returnToPlayers() { triedReturn = 1; } catch { triedReturn = 2; }
    }
}

/// Test only. An address that cannot be paid.
contract Refuser {
}
