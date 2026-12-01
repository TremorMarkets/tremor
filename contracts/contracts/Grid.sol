// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title Grid v2: a one minute pool game on 25 Hyperliquid markets.
/// @notice Players put native HYPE on squares during minute r. The keeper then posts the open and close of
/// each market's one minute candle for minute r+1. A square's score is its market's move divided by its handicap.
/// The best scoring square that somebody backed wins. From every other square it takes the smaller of the two
/// squares' stakes, less a fee. What a losing square holds above the winning square's stake was never matched
/// against it and goes back to that square's backers. So no square can lose more to another than the other put
/// up against it, and the most a stake can win is 24 times itself: one stake from each of the other 24 squares.
/// Part of the fee feeds a jackpot. Now and then a round's winners are also paid from it, at most jackpotMult
/// times that round's fee and at most jackpotMult times the stake on the winning square.
/// The terms of a round (fee, jackpot share, odds and multiple) are fixed by its first entry.
/// The owner has no function that moves player HYPE. The keeper is trusted for prices: settle decides who is paid.
contract Grid {
    uint8 public constant TILES = 25;
    uint256 public constant ROUND = 60;
    uint256 public constant REFUND_AFTER = 1 hours;
    uint256 public constant ENTRY_CUTOFF = 5;       // entries close this many seconds before the minute ends
    uint16 public constant MAX_FEE_BPS = 1500;
    uint32 public constant MIN_HANDICAP = 1000;     // 0.1 bp
    uint256 public constant MAX_CARD_AHEAD = 1440;  // a card can be queued at most a day ahead
    uint256 public constant KEEPER_DELAY = 1 days;  // notice before a new keeper can take over
    uint256 public constant KEEPER_WINDOW = 7 days; // after the notice a proposed keeper has this long to accept
    uint256 public constant TREASURY_GAS = 300000;  // least gas setTreasury must have left to pay the old treasury
    /// @notice The most a winning square can take, in multiples of the stake on it: one stake from each of
    /// the other 24 squares. It follows from the rule and is not a setting.
    uint16 public constant winMult = 24;
    uint16 internal constant BPS = 10000;
    address internal constant NO_KEEPER = address(0xdead);

    uint8 internal constant PENDING = 0;
    uint8 internal constant SETTLED = 1;
    uint8 internal constant VOID = 2;

    uint8 internal constant BY_KEEPER = 0;   // why a round was voided
    uint8 internal constant ALL_FLAT = 1;
    uint8 internal constant TIMED_OUT = 2;
    uint8 internal constant LONE_PLAYER = 3;

    struct Round {
        uint128 total;           // all HYPE entered
        uint128 paid;            // HYPE the round pays out in all, own stakes and any jackpot included
        uint128 fee;             // taken from what the winning square takes from the others
        uint128 jackpotPaid;     // paid to the winning square from the jackpot
        uint8 winner;            // the best scoring square that somebody backed
        uint8 top;               // the best scoring square of all 25, backed or not. For display only
        uint8 state;
        uint8 paidTiles;         // how many squares are paid: the winner and every square that gets stake back
        uint16 feeBps;           // the round's terms, copied from the settings by its first entry
        uint16 jackpotShareBps;
        uint32 jackpotOdds;
        uint16 jackpotMult;
        uint16 winMult;          // always 24, see the constant. Kept so the record reads the same as before
        uint32 players;          // distinct addresses that entered
        uint64 winOpen;          // the winning market's candle, times 1e8
        uint64 winClose;
    }

    struct Card {
        uint64 fromRound;
        bytes32[25] coins;     // market names, ASCII, right padded
        uint32[25] handicaps;  // mean absolute one minute move, times 1e8
    }

    /// @notice Start of round 0. Always a whole minute, so round r+1 lines up with one Hyperliquid candle.
    uint256 public immutable genesis;

    address public owner;
    address public pendingOwner;
    address public keeper;
    address public pendingKeeper;
    uint256 public keeperAt;              // when pendingKeeper may accept

    address public treasury;
    uint16 public feeBps = 1000;          // taken from what the winning square takes
    uint16 public jackpotShareBps = 2000; // part of the fee that feeds the jackpot
    uint32 public jackpotOdds = 1000;     // the jackpot pays when a hash of the round's prices is 0 mod this
    uint16 public jackpotMult = 200;      // a hit pays at most this many times the round's fee, and the winning stake. 0 = off
    uint128 public minStake = 0.001 ether;
    uint128 public maxPot = 5 ether;      // most HYPE one round takes in. 0 = no limit
    bool public paused;

    uint128 public jackpot;
    uint128 public treasuryOwed;

    Card[] internal cards;
    mapping(uint256 => Round) public rounds;
    mapping(uint256 => uint128[25]) internal tileTotal;   // HYPE on each square
    mapping(uint256 => uint128[25]) internal tilePay;     // HYPE each square's backers share, set by settle
    mapping(uint256 => mapping(address => uint128[25])) internal stakeOf;
    mapping(uint256 => mapping(address => uint128)) public userTotal;
    mapping(uint256 => mapping(address => bool)) public claimed;
    mapping(address => uint256[]) internal entered;      // rounds a player entered, oldest first

    uint256 private lock = 1;

    event Entered(uint256 indexed round, address indexed player, uint8[] tiles, uint128[] amounts);
    event Settled(uint256 indexed round, uint8 winner, uint8 top, uint128 total, uint128 fee, uint128 toJackpot, uint128 jackpotPaid, uint128[25] pays, uint64[25] opens, uint64[25] closes);
    event Voided(uint256 indexed round, uint8 reason);
    event FlatPrices(uint256 indexed round, uint64[25] opens, uint64[25] closes);
    event Claimed(uint256 indexed round, address indexed player, uint256 hype);
    event CardSet(uint256 indexed index, uint64 fromRound, bytes32[25] coins, uint32[25] handicaps);
    event TreasuryPaid(address indexed to, uint256 amount);
    event JackpotSeeded(address indexed from, uint256 amount);
    event Setting(string name, uint256 value);

    error NotOwner();
    error NotKeeper();
    error Paused();
    error BadInput();
    error TooEarly();
    error TooLate();
    error NotPending();
    error WrongRound();
    error Closed();
    error PotFull();
    error NothingToClaim();
    error SendFailed();

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    modifier onlyKeeper() { if (msg.sender != keeper) revert NotKeeper(); _; }
    modifier nonReentrant() { require(lock == 1, "locked"); lock = 2; _; lock = 1; }

    constructor(address keeper_, address treasury_, bytes32[25] memory coins, uint32[25] memory handicaps) {
        if (keeper_ == address(0) || treasury_ == address(0)) revert BadInput();
        owner = msg.sender;
        keeper = keeper_;
        treasury = treasury_;
        genesis = block.timestamp - (block.timestamp % ROUND);
        _pushCard(0, coins, handicaps);
    }

    // ---------------------------------------------------------------- play

    function currentRound() public view returns (uint256) {
        return (block.timestamp - genesis) / ROUND;
    }

    /// @notice Put HYPE on one or more squares of round `round`, which must be the round open now.
    /// A transaction that arrives late reverts instead of playing a different minute.
    function enter(uint256 round, uint8[] calldata tiles, uint128[] calldata amounts) external payable {
        if (paused) revert Paused();
        uint256 n = tiles.length;
        if (n == 0 || n != amounts.length || n > TILES) revert BadInput();
        uint256 r = currentRound();
        if (round != r) revert WrongRound();
        if ((block.timestamp - genesis) % ROUND >= ROUND - ENTRY_CUTOFF) revert Closed();
        Round storage R = rounds[r];
        if (R.state != PENDING) revert NotPending();
        if (R.total == 0) {
            // The first entry fixes the round's terms. Later changes to the settings apply to later rounds.
            R.feeBps = feeBps;
            R.jackpotShareBps = jackpotShareBps;
            R.jackpotOdds = jackpotOdds;
            R.jackpotMult = jackpotMult;
            R.winMult = winMult; // a constant, written so the round's record shows it
        }
        uint256 sum = _addStakes(r, tiles, amounts);
        if (sum != msg.value || sum > type(uint128).max) revert BadInput();
        // The pot limit is read as it stands now, not fixed by the first entry. It can only refuse new money.
        uint256 cap = maxPot;
        if (cap != 0 && uint256(R.total) + sum > cap) revert PotFull();
        R.total += uint128(sum);
        uint128 before = userTotal[r][msg.sender];
        if (before == 0) {
            R.players += 1;
            entered[msg.sender].push(r);
        }
        userTotal[r][msg.sender] = before + uint128(sum);
        emit Entered(r, msg.sender, tiles, amounts);
    }

    /// @dev Adds the sender's stakes to the squares of round r and returns their sum. The same square may be
    /// listed more than once. The amounts are uint128 and there are at most 25, so the sum cannot overflow.
    function _addStakes(uint256 r, uint8[] calldata tiles, uint128[] calldata amounts) internal returns (uint256 sum) {
        uint128[25] storage mine = stakeOf[r][msg.sender];
        uint128[25] storage all = tileTotal[r];
        uint128 least = minStake;
        for (uint256 i; i < tiles.length; ++i) {
            uint8 t = tiles[i];
            uint128 a = amounts[i];
            if (t >= TILES || a < least) revert BadInput();
            mine[t] += a;
            all[t] += a;
            sum += a;
        }
    }

    /// @notice Collect winnings and refunds for any number of finished rounds.
    function claim(uint256[] calldata rs) external nonReentrant {
        uint256 hype;
        for (uint256 i; i < rs.length; ++i) {
            uint256 r = rs[i];
            if (claimed[r][msg.sender]) continue;
            uint256 h = _owed(r, msg.sender);
            if (h == 0) continue;
            claimed[r][msg.sender] = true;
            hype += h;
            emit Claimed(r, msg.sender, h);
        }
        if (hype == 0) revert NothingToClaim();
        _send(msg.sender, hype);
    }

    /// @notice What a player can still collect from these rounds.
    function owed(address player, uint256[] calldata rs) external view returns (uint256 hype) {
        for (uint256 i; i < rs.length; ++i) {
            if (claimed[rs[i]][player]) continue;
            hype += _owed(rs[i], player);
        }
    }

    /// @notice The same, round by round, so a page can pass claim() only the rounds that pay.
    function owedEach(address player, uint256[] calldata rs) external view returns (uint256[] memory hype) {
        hype = new uint256[](rs.length);
        for (uint256 i; i < rs.length; ++i) {
            if (claimed[rs[i]][player]) continue;
            hype[i] = _owed(rs[i], player);
        }
    }

    /// @dev A settled round pays a player, for every paid square, that square's pay in proportion to the
    /// player's stake on it. A void round pays back everything the player entered. An open round pays nothing.
    function _owed(uint256 r, address player) internal view returns (uint256 hype) {
        Round storage R = rounds[r];
        uint8 state = R.state;
        if (state == VOID) return userTotal[r][player];
        if (state != SETTLED) return 0;
        uint128[25] storage mine = stakeOf[r][player];
        uint128[25] storage pays = tilePay[r];
        uint128[25] storage all = tileTotal[r];
        // The winning square is always paid, and most rounds pay no other, so it is read first.
        uint256 w = R.winner;
        uint256 s = mine[w];
        if (s != 0) hype = s * pays[w] / all[w];
        // The other paid squares, if the round has any. A paid square always has a stake on it, so all[t] is not 0.
        uint256 left = R.paidTiles - 1;
        for (uint256 t; left != 0 && t < TILES; ++t) {
            if (t == w) continue;
            uint256 p = pays[t];
            if (p == 0) continue;
            --left;
            s = mine[t];
            if (s != 0) hype += s * p / all[t];
        }
    }

    function roundCount(address player) external view returns (uint256) { return entered[player].length; }

    /// @notice Rounds a player entered, oldest first, `count` of them from position `start`. Clamps at the end.
    function roundsOf(address player, uint256 start, uint256 count) external view returns (uint256[] memory out) {
        uint256[] storage all = entered[player];
        uint256 n = all.length;
        if (start >= n) return out;
        if (count > n - start) count = n - start;
        out = new uint256[](count);
        for (uint256 i; i < count; ++i) out[i] = all[start + i];
    }

    // ---------------------------------------------------------------- settle

    /// @notice Post the candle of every market for the measuring minute of round r. Prices are times 1e8.
    /// Possible from the end of the measuring minute until the public refund opens an hour later.
    function settle(uint256 r, uint64[25] calldata opens, uint64[25] calldata closes) external onlyKeeper {
        uint256 end = genesis + (r + 2) * ROUND;
        if (block.timestamp < end) revert TooEarly();
        if (block.timestamp >= end + REFUND_AFTER) revert TooLate();
        Round storage R = rounds[r];
        if (R.state != PENDING) revert NotPending();
        if (R.total == 0) revert BadInput();

        (uint256[25] memory score, uint8 top) = _scores(r, opens, closes);
        R.top = top;

        // One player alone has nobody to win from and nobody to lose to: the stake goes back and no fee is taken.
        if (R.players == 1) { _void(r, LONE_PLAYER); return; }

        // The winner is the best scoring square with a stake on it. R.total is not 0, so there is one.
        uint128[25] memory stake = tileTotal[r];
        uint8 winner = _best(score, stake);
        // No backed market moved at all: no result, everyone gets their stake back.
        if (score[winner] == 0) { emit FlatPrices(r, opens, closes); _void(r, ALL_FLAT); return; }

        // What the winner takes from the other squares, and what goes back to them. The fee is a part of what
        // was taken and of nothing else: a stake that goes back to its own square pays no fee.
        (uint128[25] memory pays, uint128 taken) = _match(stake, winner);
        uint128 fee = uint128(uint256(taken) * R.feeBps / BPS);
        uint128 toJackpot = uint128(uint256(fee) * R.jackpotShareBps / BPS);
        treasuryOwed += fee - toJackpot;
        pays[winner] = stake[winner] + taken - fee;

        // The jackpot. This round's share of the fee joins it first. A hit needs more than one player (always so
        // here, a lone player was refunded above), a fee, and the hash of the posted prices to land on 0. It pays
        // the winning square at most jackpotMult times this round's fee, at most jackpotMult times the stake on
        // the winning square, and never more than is there. The fee comes out of what the winning square took,
        // so the winners of a round are also the ones who paid the fee that sizes their hit.
        uint128 pot = jackpot + toJackpot;
        uint128 jackpotPaid;
        if (R.players > 1 && fee > 0 && R.jackpotMult > 0
            && uint256(keccak256(abi.encode(r, opens, closes))) % R.jackpotOdds == 0) {
            jackpotPaid = _upTo(uint256(fee) * R.jackpotMult, pot);
            jackpotPaid = _upTo(uint256(stake[winner]) * R.jackpotMult, jackpotPaid);
            pot -= jackpotPaid;
            pays[winner] += jackpotPaid;
        }
        jackpot = pot;

        uint128[25] storage P = tilePay[r];
        uint128 paid;
        uint8 paidTiles;
        for (uint256 i; i < TILES; ++i) {
            if (pays[i] != 0) { P[i] = pays[i]; paid += pays[i]; ++paidTiles; }
        }
        R.winner = winner;
        R.state = SETTLED;
        R.paidTiles = paidTiles;
        R.paid = paid;
        R.fee = fee;
        R.jackpotPaid = jackpotPaid;
        R.winOpen = opens[winner];
        R.winClose = closes[winner];
        emit Settled(r, winner, top, R.total, fee, toJackpot, jackpotPaid, pays, opens, closes);
    }

    /// @dev Each square's score: the absolute move of its market, as a fraction of the open scaled by 1e26,
    /// divided by the market's handicap. `top` is the best of all 25, the lowest square on a tie.
    function _scores(uint256 r, uint64[25] calldata opens, uint64[25] calldata closes)
        internal view returns (uint256[25] memory score, uint8 top)
    {
        uint32[25] memory caps = cards[cardIndexFor(r)].handicaps;
        uint256 best;
        for (uint8 i; i < TILES; ++i) {
            uint256 o = opens[i];
            uint256 c = closes[i];
            if (o == 0 || c == 0) revert BadInput();
            uint256 s = (c > o ? c - o : o - c) * 1e26 / o / caps[i];
            score[i] = s;
            if (s > best) { best = s; top = i; }
        }
    }

    /// @dev The best scoring square that has a stake on it. The lowest square wins a tie. settle only calls
    /// this for a round with a stake in it, so there always is one.
    function _best(uint256[25] memory score, uint128[25] memory stake) internal pure returns (uint8 at) {
        at = TILES;
        for (uint8 i; i < TILES; ++i) {
            if (stake[i] == 0) continue;
            if (at == TILES || score[i] > score[at]) at = i;
        }
    }

    /// @dev The winning square takes from each other square the smaller of the two squares' stakes. `taken` is
    /// the sum of that, before the fee. What a losing square holds above the winning square's stake goes back
    /// to it: that is its `pays`. The winner's own pay is filled in by settle, once the fee is known.
    ///
    /// Why the smaller of the two. What square A takes from square B when A wins is then exactly what B takes
    /// from A when B wins. The handicaps are there to make every backed square as likely as any other to be
    /// the best one. Under that, each pair of squares is an even bet for the same amount both ways, so before
    /// the fee no stake can expect to gain or lose, whatever else is on the board and whoever enters after it.
    /// A wallet that spreads small stakes over many squares against one large stake wins one small stake from
    /// it whenever one of its squares comes first, and loses one small stake to it from each of those squares
    /// the one time the large stake comes first. That adds up to nothing, and the fee makes it a loss. A rule
    /// that lets a small stake take more than itself from a large one, or that hands a wallet its own losing
    /// stakes back, pays the wallet that enters last. This one does neither: a square's losing stake goes to
    /// the winner or, where the winner's stake is smaller, the unmatched part goes back to the square itself.
    ///
    /// Nothing is left over. Every wei of a losing square is either taken or paid back to it, so the pays of
    /// a round add up to its total less the fee, exactly. There is no division here and so no rounding.
    function _match(uint128[25] memory stake, uint8 winner) internal pure returns (uint128[25] memory pays, uint128 taken) {
        uint128 w = stake[winner];
        for (uint256 i; i < TILES; ++i) {
            if (i == winner) continue;
            uint128 s = stake[i];
            if (s > w) { pays[i] = s - w; taken += w; }
            else taken += s;
        }
    }

    /// @dev The smaller of the two.
    function _upTo(uint256 most, uint128 have) internal pure returns (uint128) {
        return most < have ? uint128(most) : have;
    }

    /// @notice Cancel a round and let everyone take their stake back. Nobody can do it before the measuring
    /// minute is over. The keeper can from then on (a market had no candle, for example). Anyone can once the
    /// round has gone unsettled for an hour.
    function voidRound(uint256 r) external {
        uint256 end = genesis + (r + 2) * ROUND;
        if (block.timestamp < end) revert TooEarly();
        bool byKeeper = msg.sender == keeper;
        if (!byKeeper && block.timestamp < end + REFUND_AFTER) revert TooEarly();
        if (rounds[r].state != PENDING) revert NotPending();
        if (rounds[r].total == 0) revert BadInput();
        _void(r, byKeeper ? BY_KEEPER : TIMED_OUT);
    }

    function _void(uint256 r, uint8 reason) internal {
        rounds[r].state = VOID;
        emit Voided(r, reason);
    }

    // ---------------------------------------------------------------- cards

    /// @notice Set the markets and handicaps from a future round on: at least two rounds ahead, so the card is
    /// on chain for a full minute before anyone can enter under it, and at most a day ahead. A new card replaces
    /// a queued one that starts later than the next round. A card that starts with the next round can no longer
    /// be withdrawn: it was announced for that round and the round is played under it. The new card is then
    /// added after it. So the card a round shows through the whole minute before it opens is the card it gets.
    function setCard(uint64 fromRound, bytes32[25] calldata coins, uint32[25] calldata handicaps) external onlyKeeper {
        uint256 cur = currentRound();
        if (fromRound < cur + 2 || fromRound > cur + MAX_CARD_AHEAD) revert BadInput();
        if (cards[cards.length - 1].fromRound > cur + 1) cards.pop();
        _pushCard(fromRound, coins, handicaps);
    }

    function _pushCard(uint64 fromRound, bytes32[25] memory coins, uint32[25] memory handicaps) internal {
        for (uint256 i; i < TILES; ++i) if (handicaps[i] < MIN_HANDICAP || coins[i] == bytes32(0)) revert BadInput();
        cards.push(Card(fromRound, coins, handicaps));
        emit CardSet(cards.length - 1, fromRound, coins, handicaps);
    }

    function cardCount() external view returns (uint256) { return cards.length; }

    function cardIndexFor(uint256 r) public view returns (uint256 i) {
        i = cards.length - 1;
        while (cards[i].fromRound > r) --i;
    }

    function cardFor(uint256 r) external view returns (uint64 fromRound, bytes32[25] memory coins, uint32[25] memory handicaps) {
        Card storage c = cards[cardIndexFor(r)];
        return (c.fromRound, c.coins, c.handicaps);
    }

    // ---------------------------------------------------------------- views

    function tilesOf(uint256 r) external view returns (uint128[25] memory) { return tileTotal[r]; }

    /// @notice What each square's backers share in a settled round. All zero until the round is settled.
    function paysOf(uint256 r) external view returns (uint128[25] memory) { return tilePay[r]; }

    function stakesOf(uint256 r, address player) external view returns (uint128[25] memory) { return stakeOf[r][player]; }

    // ---------------------------------------------------------------- fees and jackpot

    /// @notice Send the collected fees to the treasury. Anyone can call it.
    function payTreasury() external nonReentrant {
        uint256 amount = treasuryOwed;
        if (amount == 0) revert NothingToClaim();
        treasuryOwed = 0;
        _send(treasury, amount);
        emit TreasuryPaid(treasury, amount);
    }

    /// @notice Anyone can add HYPE to the jackpot.
    function seedJackpot() external payable {
        if (msg.value == 0 || msg.value > type(uint128).max) revert BadInput();
        jackpot += uint128(msg.value);
        emit JackpotSeeded(msg.sender, msg.value);
    }

    function _send(address to, uint256 amount) internal {
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    // ---------------------------------------------------------------- owner and keeper

    /// @notice Ownership moves in two steps, so a mistyped address cannot take it.
    function proposeOwner(address a) external onlyOwner { pendingOwner = a; emit Setting("pendingOwner", uint160(a)); }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = msg.sender;
        pendingOwner = address(0);
        emit Setting("owner", uint160(msg.sender));
    }

    /// @notice Name a new keeper. It can take over after KEEPER_DELAY, not before, and within KEEPER_WINDOW after
    /// that. A proposal that was not taken up in that time has lapsed and must be made again, with a new day of
    /// notice. Proposing address(0) cancels.
    function proposeKeeper(address a) external onlyOwner {
        pendingKeeper = a;
        keeperAt = block.timestamp + KEEPER_DELAY;
        emit Setting("pendingKeeper", uint160(a));
    }

    function acceptKeeper() external {
        if (msg.sender != pendingKeeper) revert NotKeeper();
        if (block.timestamp < keeperAt) revert TooEarly();
        if (block.timestamp > keeperAt + KEEPER_WINDOW) revert TooLate();
        keeper = msg.sender;
        pendingKeeper = address(0);
        emit Setting("keeper", uint160(msg.sender));
    }

    /// @notice Remove the keeper at once. Rounds then go unsettled and are refunded after the hour.
    function revokeKeeper() external onlyOwner { keeper = NO_KEEPER; emit Setting("keeper", uint160(NO_KEEPER)); }

    // ---------------------------------------------------------------- owner settings
    // Fee and jackpot terms apply to rounds not yet entered. minStake, maxPot and paused act on the next entry.
    // None of them moves player HYPE.

    /// @notice Change where fees are paid. Fees collected so far belong to the treasury they were collected
    /// under: they are sent to it now, the same payment anyone can trigger with payTreasury. If it cannot take
    /// them they go to the jackpot, never to the new treasury. So replacing the treasury cannot redirect fees
    /// that are already in, and a treasury that cannot be paid can still be replaced. Fees collected after
    /// the change go to the new treasury: that part is the owner's choice and shows as a Setting event.
    function setTreasury(address a) external onlyOwner nonReentrant {
        if (a == address(0)) revert BadInput();
        address old = treasury;
        uint256 amount = treasuryOwed;
        treasuryOwed = 0;
        treasury = a;
        emit Setting("treasury", uint160(a));
        if (amount != 0) {
            // The payment gets nearly all of the gas left. Asking for plenty here means it cannot be made to
            // fail on purpose by sending this call too little.
            if (gasleft() < TREASURY_GAS) revert BadInput();
            (bool ok, ) = old.call{value: amount}("");
            if (ok) emit TreasuryPaid(old, amount);
            else { jackpot += uint128(amount); emit JackpotSeeded(old, amount); }
        }
    }

    function setPaused(bool p) external onlyOwner { paused = p; emit Setting("paused", p ? 1 : 0); }
    function setMinStake(uint128 v) external onlyOwner { if (v == 0) revert BadInput(); minStake = v; emit Setting("minStake", v); }
    function setMaxPot(uint128 v) external onlyOwner { maxPot = v; emit Setting("maxPot", v); }

    function setFee(uint16 fee, uint16 jackpotShare) external onlyOwner {
        if (fee > MAX_FEE_BPS || jackpotShare > BPS) revert BadInput();
        feeBps = fee;
        jackpotShareBps = jackpotShare;
        _checkJackpotTerms();
        emit Setting("feeBps", fee);
        emit Setting("jackpotShareBps", jackpotShare);
    }

    function setJackpot(uint32 odds, uint16 mult) external onlyOwner {
        jackpotOdds = odds;
        jackpotMult = mult;
        _checkJackpotTerms();
        emit Setting("jackpotOdds", odds);
        emit Setting("jackpotMult", mult);
    }

    /// @dev Each round the jackpot receives the fee times jackpotShareBps / 10000. A hit pays at most the fee
    /// times jackpotMult, and comes one round in jackpotOdds. The rule below keeps fee x jackpotMult / jackpotOdds
    /// no larger than fee x jackpotShareBps / 10000, so what a round can expect from the jackpot is never more
    /// than the same round paid into it. The fee is taken from the winning square's own takings, and the hit
    /// goes to that same square, so this holds for the winners themselves and not only for the round as a
    /// whole. Nobody can farm the jackpot, by playing against themselves or by a small stake in other people's
    /// rounds, not even an owner who gets the treasury's share of the fee back: what is left of the fee, the
    /// jackpot's share, is already as much as the jackpot can be expected to return.
    function _checkJackpotTerms() internal view {
        if (jackpotOdds < 10 || uint256(jackpotMult) * BPS > uint256(jackpotOdds) * jackpotShareBps) revert BadInput();
    }
}
