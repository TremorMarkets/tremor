// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Test only. A token that keeps 1% of every transfer, to check that a bond is credited with what arrived.
contract MockFeeToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address from, address to, uint256 a) external returns (bool) { allowance[from][msg.sender] -= a; _move(from, to, a); return true; }
    function _move(address from, address to, uint256 a) internal { balanceOf[from] -= a; balanceOf[to] += a - a / 100; }
}

/// Test only. A token whose transfer and transferFrom move the tokens and return nothing, as some old tokens do.
contract MockQuietToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external { allowance[msg.sender][s] = a; }
    function transfer(address to, uint256 a) external { balanceOf[msg.sender] -= a; balanceOf[to] += a; }
    function transferFrom(address from, address to, uint256 a) external { allowance[from][msg.sender] -= a; balanceOf[from] -= a; balanceOf[to] += a; }
}

/// Test only. A token that tries to call back into the bond while it is being moved.
contract MockReenterToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public bond;
    bool public tried;
    bool public blocked;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function aim(address b) external { bond = b; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        if (bond != address(0) && !tried) {
            tried = true;
            (bool ok, ) = bond.call(abi.encodeWithSignature("unlock()"));
            blocked = !ok;
        }
        balanceOf[msg.sender] -= a; balanceOf[to] += a;
        return true;
    }
    function transferFrom(address from, address to, uint256 a) external returns (bool) { allowance[from][msg.sender] -= a; balanceOf[from] -= a; balanceOf[to] += a; return true; }
}
