// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Test only. A plain ERC20 that anyone can mint, so a mock swapper can hand out what it "sold".
contract MockToken {
    string public name = "Mock";
    string public symbol = "MOCK";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; emit Transfer(address(0), to, a); }

    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }

    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }

    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        allowance[from][msg.sender] -= a;
        _move(from, to, a);
        return true;
    }

    function _move(address from, address to, uint256 a) internal {
        balanceOf[from] -= a;
        balanceOf[to] += a;
        emit Transfer(from, to, a);
    }
}

/// Test only. A token whose transfer moves the tokens and returns nothing, as some old tokens do.
contract MockTokenNoReturn {
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }

    function transfer(address to, uint256 a) external {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
    }
}

/// Test only. A token whose transfer moves nothing and returns false instead of reverting.
contract MockTokenFalse {
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }

    function transfer(address, uint256) external pure returns (bool) { return false; }
}

/// Test only. A token whose transfer moves the tokens and then answers with whatever word it was told to:
/// 1 is true, 0 is false, anything else is not a boolean at all.
contract MockTokenOddReturn {
    uint256 public totalSupply;
    uint256 public answer = 2;
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }
    function setAnswer(uint256 a) external { answer = a; }

    function transfer(address to, uint256 a) external returns (uint256) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return answer;
    }
}
