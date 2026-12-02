// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IBurnToken {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface ISwapper {
    /// @notice Swap the HYPE sent with the call for `token` and deliver the tokens to msg.sender.
    function swap(address token, uint256 minOut) external payable returns (uint256);
}

interface IGridJackpot {
    function seedJackpot() external payable;
}

/// @title BurnFundV2: where the Grid's fees land. Same as BurnFund, but what is bought goes to a sink, not 0xdEaD.
/// @notice Every amount of HYPE received is split in two at once. A fixed part (burnBps) is set aside to buy one
/// token, which is then sent to the sink (an address given at deployment that no one can move tokens out of). The rest belongs to the payee. The token does not have to
/// exist yet. It is named once, before tokenDeadline, and never changed. If none is named by then, none can be
/// named afterwards, and anyone can send the part set aside to the jackpot of the Grid named in `grid`.
///
/// What this contract enforces:
/// - The split and the deadline are fixed for good.
/// - The payee cannot touch the part set aside, and no function pays it to the owner.
/// - Only the owner or the operator can spend it, only through buyAndBurn, and everything a buy brings in is
///   sent to the sink. HYPE that comes back during a buy returns to the part set aside in full.
/// - A swap route can be used only two days after it was named. That holds for the first route as well.
/// - The operator can buy only at or above a floor price the owner has set.
///
/// What it does not enforce, and rests on the owner: which token is named, which contract does the swap, and
/// which contract is named as the Grid. An owner who names a token, a route or a Grid of its own can move the
/// part set aside to itself, with the two days of notice on a route and none on the Grid. Every one of these
/// choices is public and emits an event, and the token and the Grid cannot be changed once named. So this is a
/// public rule with notice. It is not a lock, and nothing here should be read as "the owner can never take it".
/// Read `token`, `swapper`, `pendingSwapper`, `grid` and `floor`, and read the code of the swap route.
contract BurnFundV2 {
    address public immutable sink;           // where bought tokens are sent for good, set at deployment
    uint256 public constant OPERATOR_MAX = 1 ether;   // the most the operator may spend in one buy
    uint256 public constant SWAPPER_DELAY = 2 days;  // notice before a new swap route can be used
    uint16 internal constant BPS = 10000;

    uint16 public immutable burnBps;         // part of everything received that is set aside to buy and burn
    uint64 public immutable tokenDeadline;   // from here on, with no token named, the part set aside can go back

    address public owner;
    address public pendingOwner;
    address public payee;
    address public operator;         // may call buyAndBurn besides the owner
    address public grid;             // set once. Its jackpot gets the reserve back if no token ever comes
    address public token;            // set once
    address public swapper;
    address public pendingSwapper;
    uint256 public swapperAt;        // when pendingSwapper may be accepted
    uint256 public buyFrom;          // set with the token: the first swap route can be used from here on
    uint256 public floor;            // fewest token units a buy must ask for per whole HYPE. 0: the operator cannot buy

    uint256 public burnReserve;      // HYPE set aside to buy and burn
    uint256 public payeeOwed;        // HYPE the payee can collect
    uint256 public totalSpent;       // HYPE spent on buying the token so far
    uint256 public totalBurned;      // tokens sent to the sink so far

    bool private buying;             // true while a swap is running
    uint256 private lock = 1;

    event Received(address indexed from, uint256 amount, uint256 toBurn);
    event PayeePaid(address indexed to, uint256 amount);
    event Burned(uint256 spent, uint256 burned);
    event Returned(address indexed grid, uint256 amount);
    event TokenSet(address indexed token, address indexed swapper);
    event SwapperProposed(address indexed swapper, uint256 at);
    event SwapperSet(address indexed swapper);
    event Setting(string name, uint256 value);

    error NotOwner();
    error NotAllowed();
    error BadInput();
    error AlreadySet();
    error NotSet();
    error TooEarly();
    error TooLate();
    error NothingToPay();
    error SendFailed();
    error SwapShort();
    error TokenFailed();

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    modifier nonReentrant() { require(lock == 1, "locked"); lock = 2; _; lock = 1; }

    constructor(address payee_, uint16 burnBps_, uint64 tokenDeadline_, address sink_) {
        if (payee_ == address(0) || burnBps_ > BPS || tokenDeadline_ <= block.timestamp) revert BadInput();
        if (sink_ == address(0) || sink_ == address(this) || sink_.code.length == 0) revert BadInput();
        sink = sink_;
        owner = msg.sender;
        payee = payee_;
        burnBps = burnBps_;
        tokenDeadline = tokenDeadline_;
    }

    // ---------------------------------------------------------------- money in

    /// @notice Split whatever arrives. The part set aside is rounded down, so the odd wei goes to the payee.
    /// Takes a plain send with any amount of gas a call forwards, as Grid.payTreasury does.
    /// The one exception: HYPE that arrives while a buy is running was part set aside a moment ago, handed to
    /// the swap route, and is on its way back. All of it returns to the part set aside and none to the payee.
    receive() external payable {
        if (buying) {
            burnReserve += msg.value;
            emit Received(msg.sender, msg.value, msg.value);
            return;
        }
        uint256 toBurn = msg.value * burnBps / BPS;
        burnReserve += toBurn;
        payeeOwed += msg.value - toBurn;
        emit Received(msg.sender, msg.value, toBurn);
    }

    // ---------------------------------------------------------------- money out

    /// @notice Send the payee what it is owed. Anyone can call it.
    function withdraw() external nonReentrant {
        uint256 amount = payeeOwed;
        if (amount == 0) revert NothingToPay();
        payeeOwed = 0;
        address to = payee;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
        emit PayeePaid(to, amount);
    }

    /// @notice Spend up to `amount` of the reserve on the token and send what was bought to the sink.
    /// What was bought is measured by this contract's own token balance. The swapper's answer is not trusted.
    /// minOut must be at least `floor` token units for every whole HYPE of `amount`. The floor is the owner's
    /// guard on the price: whoever calls, a buy that would bring in less reverts. Until the owner has set one
    /// the operator cannot buy at all. Without it the caller alone picks minOut, and a caller who first pushes
    /// the price up, lets the fund buy, then sells into that buy keeps most of what the fund spent.
    function buyAndBurn(uint256 amount, uint256 minOut) external nonReentrant {
        uint256 least = floor;
        if (msg.sender != owner && (msg.sender != operator || least == 0)) revert NotAllowed();
        // The operator's key is a hot key, and the floor is a fixed number that gets looser when the price falls. A big
        // buy under a loose floor can be traded around for a profit, a small one cannot (review of 2 Dec 2026, finding
        // M1: at the pool's depth that day it paid only above about 3.7 HYPE). So the operator is held to OPERATOR_MAX
        // a call. The owner is not.
        if (msg.sender != owner && amount > OPERATOR_MAX) revert BadInput();
        address t = token;
        if (t == address(0)) revert NotSet();
        if (block.timestamp < buyFrom) revert TooEarly();
        if (amount == 0 || amount > burnReserve || minOut == 0 || minOut * 1e18 < amount * least) revert BadInput();
        burnReserve -= amount;
        uint256 rest = burnReserve;
        uint256 before = IBurnToken(t).balanceOf(address(this));
        buying = true;
        ISwapper(swapper).swap{value: amount}(t, minOut);
        buying = false;
        uint256 got = IBurnToken(t).balanceOf(address(this)) - before;
        if (got < minOut) revert SwapShort();
        _burn(t, got);
        // Whatever came back during the swap is in the reserve again (see receive) and was not spent.
        uint256 spent = amount - (burnReserve - rest);
        totalSpent += spent;
        totalBurned += got;
        emit Burned(spent, got);
    }

    /// @notice If no token was named by the deadline, anyone can send the whole reserve to the jackpot of the
    /// contract named in `grid`. A token named before the deadline closes this for good. After the deadline
    /// no token can be named, so from then on this stays open.
    function returnToPlayers() external nonReentrant {
        if (token != address(0)) revert AlreadySet();
        if (block.timestamp < tokenDeadline) revert TooEarly();
        address g = grid;
        if (g == address(0)) revert NotSet();
        uint256 amount = burnReserve;
        if (amount == 0) revert NothingToPay();
        burnReserve = 0;
        IGridJackpot(g).seedJackpot{value: amount}();
        emit Returned(g, amount);
    }

    /// @dev Token transfer that accepts a token returning nothing or true, and reverts on anything else.
    function _burn(address t, uint256 amount) internal {
        (bool ok, bytes memory ret) = t.call(abi.encodeCall(IBurnToken.transfer, (sink, amount)));
        if (!ok || (ret.length != 0 && (ret.length < 32 || abi.decode(ret, (uint256)) != 1))) revert TokenFailed();
    }

    // ---------------------------------------------------------------- owner

    /// @notice Ownership moves in two steps, so a mistyped address cannot take it.
    function proposeOwner(address a) external onlyOwner { pendingOwner = a; emit Setting("pendingOwner", uint160(a)); }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = msg.sender;
        pendingOwner = address(0);
        emit Setting("owner", uint160(msg.sender));
    }

    function setPayee(address a) external onlyOwner {
        if (a == address(0)) revert BadInput();
        payee = a;
        emit Setting("payee", uint160(a));
    }

    /// @notice Name the Grid whose jackpot gets the reserve back if no token ever comes. Once, and it cannot be
    /// changed afterwards. Nothing here can check that the address is the real Grid: it is the owner's word,
    /// public from the moment it is set. Set it at deployment, before any fee arrives.
    function setGrid(address a) external onlyOwner {
        if (a == address(0)) revert BadInput();
        if (grid != address(0)) revert AlreadySet();
        grid = a;
        emit Setting("grid", uint160(a));
    }

    /// @notice A second address allowed to call buyAndBurn, once a floor is set. address(0) removes it.
    function setOperator(address a) external onlyOwner { operator = a; emit Setting("operator", uint160(a)); }

    /// @notice The fewest token units a buy must ask for per whole HYPE (1e18 wei) it may spend. Acts at once.
    /// Keep it close under the market price: the gap between the two is the most a buy can be made to lose.
    /// 0 switches the operator off and leaves the owner free to choose minOut.
    function setFloor(uint256 v) external onlyOwner { floor = v; emit Setting("floor", v); }

    /// @notice Name the token, for good, together with the first swap route. Once, and only before
    /// tokenDeadline: from the deadline on the way back to the players is open and naming a token can no longer
    /// close it. The first route waits SWAPPER_DELAY like every later one, so nothing can be bought, and no
    /// HYPE can leave through it, for two days after it shows on chain.
    function setToken(address token_, address swapper_) external onlyOwner {
        if (token_ == address(0) || swapper_ == address(0)) revert BadInput();
        if (token != address(0)) revert AlreadySet();
        if (block.timestamp >= tokenDeadline) revert TooLate();
        token = token_;
        swapper = swapper_;
        buyFrom = block.timestamp + SWAPPER_DELAY;
        emit TokenSet(token_, swapper_);
    }

    /// @notice Name a new swap route. It can be accepted after SWAPPER_DELAY, not before. This is the only way
    /// to change the route once the token is set. Proposing address(0) cancels.
    function proposeSwapper(address a) external onlyOwner {
        if (token == address(0)) revert NotSet();
        pendingSwapper = a;
        swapperAt = block.timestamp + SWAPPER_DELAY;
        emit SwapperProposed(a, swapperAt);
    }

    function acceptSwapper() external onlyOwner {
        address a = pendingSwapper;
        if (a == address(0)) revert NotSet();
        if (block.timestamp < swapperAt) revert TooEarly();
        swapper = a;
        pendingSwapper = address(0);
        emit SwapperSet(a);
    }
}
