// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Test only. A player contract, which can also be made the treasury, that tries the guarded doors of the
/// Grid again whenever it is handed HYPE.
contract GridAttacker {
    address public grid;
    uint256[] public rs;
    bool internal busy;
    uint256 public calls;                      // how many times it was handed HYPE
    mapping(bytes32 => uint8) public result;   // 0 not tried, 1 got in, 2 kept out

    constructor(address g) { grid = g; }

    function setRounds(uint256[] calldata r) external { rs = r; }

    function enter(uint256 round, uint8[] calldata tiles, uint128[] calldata amounts) external payable {
        (bool ok, ) = grid.call{value: msg.value}(abi.encodeWithSignature("enter(uint256,uint8[],uint128[])", round, tiles, amounts));
        require(ok, "enter");
    }

    function claim() external {
        (bool ok, ) = grid.call(abi.encodeWithSignature("claim(uint256[])", rs));
        require(ok, "claim");
    }

    function _try(string memory what, bytes memory data) internal {
        (bool ok, ) = grid.call(data);
        result[keccak256(bytes(what))] = ok ? 1 : 2;
    }

    receive() external payable {
        calls += 1;
        if (busy) return;
        busy = true;
        _try("claim", abi.encodeWithSignature("claim(uint256[])", rs));
        _try("payTreasury", abi.encodeWithSignature("payTreasury()"));
        busy = false;
    }
}

/// Test only. A player contract that cannot be paid.
contract NoReceive {
    address public grid;

    constructor(address g) { grid = g; }

    function enter(uint256 round, uint8[] calldata tiles, uint128[] calldata amounts) external payable {
        (bool ok, ) = grid.call{value: msg.value}(abi.encodeWithSignature("enter(uint256,uint8[],uint128[])", round, tiles, amounts));
        require(ok, "enter");
    }

    function claim(uint256[] calldata r) external returns (bool ok) {
        (ok, ) = grid.call(abi.encodeWithSignature("claim(uint256[])", r));
    }
}
