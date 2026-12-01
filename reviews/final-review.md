# Grid (matched stakes) and BurnFund: final independent review

1 Dec 2026. Local hardhat only: no deployment, network, keys or spending. Neither contract was edited. Added: `contracts/test/ReviewFinal.test.js` (21 tests, all pass) and three offline scripts, `qa/sim/review-final-ev.mjs`, `review-final-informed.mjs`, `review-final-abi.mjs`.

## VERDICT

Fit, as a contract, to hold a pot capped at 5 HYPE a round: the matched rule's books balance to the wei, every claim is payable, and I found no way for a player, the fee receiver or the owner to take or lock stakes outside the rule. Not fit to open to strangers until four things around it are settled: the page's claim runs out of gas on busy rounds (F4), the docs page still describes the old rule and says the owner cannot take the burn reserve (F6), the runners are far from equally likely so "nobody can expect to gain" holds only on paper (F1), and with the jackpot off the burn fund's way "back to players" is a dead end (F5).

## FINDINGS

Proof tests are in `ReviewFinal.test.js`. A test named FINDING passes because the attack works as written.

| ID | Severity | What the attacker does | Proof test, result | Smallest fix |
|---|---|---|---|---|
| F1 | medium (the rule's premise) | 1. Reads the public record: under the launch handicap (24 h mean absolute move) CASHCAT was best of 25 in 11.62% of 3,536 recorded minutes, XTEN 11.00%, SOL 0.74%. Even is 4%. 2. Each minute backs the runner that scored best the minute before. 3. Matches the stakes already there. Head to head it wins 59.80%, loses 39.29%: +14.5% of the matched stake a round, the naive side -24.4%. Against a full board it wins 21.6 stakes 12.98% of the time: +1.93 stakes a round. Always CASHCAT: +1.63. Always SOL: -0.83 | "FINDING F1: against a full board the same stake wins 21.6 times itself..." passes: 0.2 wins 4.32, loses 0.2, break even 4.42%. Frequencies: `node qa/sim/review-final-informed.mjs` | None in the contract. The claimed bound holds (see 2c below). Call it a skill game, and build the card's handicap so runners win about equally often, measured before launch |
| F2 | low (grief) | 1. Each round puts 0.001 on every unbacked runner. 2. In 23 rounds of 25 a dust runner wins, takes 0.001 from each real stake, and the rest goes back. Cost 0.0022 HYPE a round plus gas. Two real 1.0 stakes meet in 2 rounds of 25, fee income falls from 0.1 to 0.0104 a round, and every such round has 25 paid runners (feeds F4) | "FINDING F2: 0.001 on each of the 23 unbacked runners..." passes: dust wallet 0.5198 on 0.575, each honest 24.8977 on 25, fees 0.2598 | `setMinStake` acts at once: the grief costs 2.2 minimum stakes a round. Runbook |
| F3 | medium for that player (rule) | 1. A player alone backs 24 runners at 0.2: refund. 2. Any wallet adds 0.001 on one of them. 3. Every round the player's winning runner takes its own 23 others and pays 0.46 fee, 9.6% of the 4.8. It costs the other wallet 0.0001 a round. Any multi runner entry pays a fee on itself this way once a second wallet is in | "FINDING F3: a lone player on 24 runners is refunded, until..." passes: fees 11.04 over 24 rounds, player down 11.0377 on 115.2 | Page: show the fee a multi runner entry pays on itself. Docs line 201, "a stake can only win what other players put in", is no longer true |
| F4 | medium (page) | No attacker needed: 20 unclaimed rounds won by a small stake. The page sends 200,000 + 60,000 a round = 1,400,000 gas. Needed: 1,976,006 backing one runner, 2,622,269 backing 24. The claim reverts and the page says "Nothing was collected". Funds stay claimable in smaller lots | "FINDING F4 (page, not contract)..." passes: ordinary rounds collected, both dust cases FAILED | Page: estimate the gas and add a margin, or 200,000 + 170,000 a round, in lots of 50 |
| F5 | medium (pledged money) | 1. No token by the deadline (deploy default: 100% of fees, 90 days). 2. Anyone calls `returnToPlayers`. 3. The HYPE sits in `Grid.jackpot`; rounds carry a multiple of 0 and nothing pays it. 4. Only the owner releases it | "FINDING F5: with the jackpot off, HYPE that returnToPlayers sends..." passes: 0.8 held through 3 hitting rounds, then 0.84 paid in one hit | See JACKPOT OFF |
| F6 | medium (pledged money) | Owner, no notice, honest route: 1. `setFloor(0)`. 2. Buys the token. 3. `buyAndBurn(5, 1)`. 4. Sells. Keeps 4.95 of the 5 HYPE; the fund burns 47.6 tokens where a fair buy gets 3,333 | "FINDING F6: the floor guards against the operator, not the owner..." passes | Wording now: docs line 421, "It cannot be taken by the owner", is false. If redeployed: a floor for the owner too, lowered only with two days of notice |
| F7 | low | Owner proposes a route once, accepts it 60 days later in one transaction and buys through it | "FINDING F7: a proposed swap route never lapses..." passes | Page shows `pendingSwapper` and `swapperAt`. If redeployed: a 7 day window as in `acceptKeeper` |

Still open from the first review, and I agree: G4a (one wallet fills the pot each round for gas only; remedy `setMaxPot`), B1b and B2 (owner trust). On the disputed G4b and G6 I side with the fixer under equal chances; given F1, being last and closing the round keeps a small value. No fix.

## CHECKED AND SOUND

| Claim | Evidence |
|---|---|
| 2a Pays add up to total less fee, no remainder; every claim is paid, last claimer included | "the pays of a round add up..." (40 boards, wei sized and prime stakes, shuffled claims: balance = unpaid fees + 79 wei dust, at most 6 wei a round); "the last claimer of a square whose pay does not divide..."; builder's books test passing in my run (3,435 steps). Six single change mutants of the rule in a scratch copy: all caught |
| 2b Equal chances: no arrangement of one owner's stakes comes out ahead, before or after the fee | Every board played once per backed runner winning; for every wallet, staked less collected = its own share of the fee, to the dust. Cover the field 51.98 on 57.5 (fee 0: exactly level); mirror the largest 7.765 on 8; minimum on 22 runners 0.4972 on 0.55; one huge stake 10.165 on 10.4; three wallets on one runner 1 wei less than one wallet; join a lone player 1.9 on 2, and 5.8 on 6. Offline, `review-final-ev.mjs`: 40,000 boards in 10 families plus 300 hill climbs, 0 ahead, best result 0 |
| 2c Unequal chances: what an informed stake takes is bounded by its own size | "against one naive stake it wins at most 0.9 of the smaller of the two stakes...": 0.01 wins 0.009, 1 wins 0.9, 3 wins 0.9 and loses 1. Most per round: 21.6 own stakes (F1) |
| 2d Dust on unbacked runners loses | -0.0528 on 0.55 and -0.0552 on 0.575; honest stakes lose less fee than without it (F2 is the harm) |
| 2e A second wallet next to a lone player on ONE runner | "a lone player on ONE runner...": dust makes a fee of 0.0001 a round; 0.25 a round needs 2.5 at even risk. Not worth it. The spread player is F3 |
| 2f Settle cannot be starved of gas | "the dearest settle...": 549,142 with a jackpot hit, 521,097 at launch terms, 657,840 settled 57 minutes late behind 57 newer cards: 44% of the keeper's 1,500,000, 2.2% of a 30,000,000 block. Settle loops over 25 runners and cards only, never players. Claim: at most 2,713,058 for 20 worst rounds (builder's table, seen in my run). Not measured: the Orbit data charge |
| Two day wait and operator limits | "the two day wait cannot be shortened..." |

Protections the first review said must survive, each passing in my full run:

| Protection | Test |
|---|---|
| Entries name their round, refused late | Grid.entry "takes an entry only for the round that is open, and not in its last 5 seconds"; "an entry mined one block late reverts..." |
| Terms fixed by first entry | Grid.entry "fixes a round's terms at its first entry" |
| Keeper change needs a day, revoke at once, proposal lapses | Grid.control "changes the keeper only with a day of notice, and removes one at once"; "the owner cannot make itself keeper for a day..."; ReviewV2 "closed: G7 keeper" |
| Two step ownership | Grid.control "moves ownership in two steps" |
| Settle TooEarly and TooLate | Grid.settle "only the keeper settles, only after the measuring minute, only once"; "the keeper can settle up to the last second before the refund opens, and not after" |
| Public refund after an hour | Grid.settle "lets anyone refund a round the keeper left for an hour, after which it cannot be settled" |
| No void before the measuring minute ends | Grid.settle "lets the keeper void only once the measuring minute is over" |
| Cards two rounds ahead | Grid.control "a new card needs notice, never changes a round that already opened, and replaces a queued one"; ReviewV2 "closed: G8 cards" |
| Lock, writes before sends | Grid.claims "a player contract that calls back into claim and payTreasury..."; "a treasury contract that calls back..." |
| No owner function moves player HYPE | Grid.control "has no token reward left and no way for the owner to take HYPE" |

## JACKPOT OFF

| Question | Answer, with its test |
|---|---|
| Does the order pass the guard? | `setJackpot(odds, 0)` then `setFee(1000, 0)` passes. The other order reverts `BadInput`. "the order setJackpot(odds, 0) then setFee(1000, 0) passes the guard..." |
| Does anything pay from the jackpot? | No. Settle adds 0, and a hit needs a round multiple above 0. Three hitting candles paid nothing and the whole 0.3 fee reached the fund (same test) |
| What adds to it? | Three paths, not one: `seedJackpot`; `setTreasury` when the outgoing treasury cannot be paid (not reachable while the BurnFund is the treasury); a round first entered between deployment and the two switch off calls, which keeps its 20% share. "the two other ways HYPE reaches the jackpot..." |
| HYPE sent by `returnToPlayers` | Stuck until the owner calls `setFee` with a share above 0 and then `setJackpot` with a multiple above 0. If the owner never does: forever. Once on, a hit goes to one winning runner's backers, and the guard keeps the expected hit at or below what the same round pays in, so on average the returned HYPE is never paid down (F5) |
| Least bad handling, no code | 1. Name the token before the deadline: that closes `returnToPlayers` for good. Set `TOKEN_DAYS` with room. 2. If no token is coming, switch the jackpot on before the deadline (`setFee(1000, 2000)` then `setJackpot(1000, 200)`) and announce it. 3. Write "goes into the jackpot", never "back to players". 4. After deploy, check `jackpot()` is 0 |

## BURN FUND

| Path | Who | Limits |
|---|---|---|
| `receive` | anyone | Split fixed at deploy. During a buy all of it returns to the reserve |
| `withdraw` | anyone | Pays the payee's part only. Locked against re-entry |
| `buyAndBurn` | owner; operator only while floor > 0 | Token named; not before `buyFrom` (two days after `setToken`); amount within the reserve; `minOut` x 1e18 >= amount x floor; counted by the fund's own token balance; everything bought goes to 0xdead |
| `returnToPlayers` | anyone | No token, deadline passed, Grid named. Sends the whole reserve to `seedJackpot` |
| Forced HYPE, planted tokens | anyone | Not counted, no way out, cannot fake a buy (earlier tests, passing) |

| Who | Can | Cannot |
|---|---|---|
| Owner | Name any token and first route, once, before the deadline. Change the route with two days of notice that never lapses (F7). Set the floor to anything at once (F6). Name the operator, the payee and, once, the Grid. Never buy at all. So it can move the reserve to itself: through a route of its own (two days), a route with a hidden switch (no notice, B1b), or by trading around its own buy (no notice, F6) | Change the split, the deadline, the token or the Grid once set. Call anything that pays the reserve out directly. Name a token at or after the deadline. Use any route inside two days of naming it |
| Operator | Call `buyAndBurn` at or above the floor: it picks the time and the size and can push a buy down to the floor | Buy with no floor set. Change any setting |
| Swapper, payee or Grid calling back | Nothing: refused at all three doors (earlier tests, passing) | |
| A malicious or dead token | Leave the reserve stuck: once a token is named there is no way back | Fake a buy unless the route also keeps the HYPE |

By reading, not tested: fees arriving from the Grid during a swap go whole to the reserve. Harmless at a 100% split.

## SUITE RESULT

Full length, as found: `153 passing (13m)`, `5 failing`. With my file added: `174 passing (14m)`, `5 failing`. The same five both times, all in ReviewV2.test.js and red on purpose:

| Failing test | Why |
|---|---|
| open: G4a pot limit: one wallet should not be able to close every round to everyone else at no cost | It can: filling the pot alone is refunded, cost 0 |
| disputed: G4b pot limit: a player already in the round should be able to add to it while it is open | A full pot refuses everyone, `PotFull` |
| disputed: G6 pause: the owner should not be able to make its own entry the last one of a round | Pause acts at once: 2 of 2 later entries refused |
| open: B1b owner: changing where the HYPE goes should always take the two days | A forwarding route was re-pointed in one call: 0.9 HYPE left |
| open: B2 owner: with no token named, the part set aside should only ever reach the Grid's jackpot | The owner named its own contract as the Grid: 1 HYPE to the owner |

## INTERFACE MISMATCHES

ABI strings: none. All 35 `ABI` and 6 `BURN_ABI` strings in `site/core.js` match the compiled contracts in name, inputs, outputs, output names and mutability, and every call the page makes is declared (`node qa/sim/review-final-abi.mjs`). What would fail or mislead:

| Where | Mismatch |
|---|---|
| core.js 713, `claim` | Gas allowance too small: F4 |
| core.js 225 and 763 | The fee is read once at page load from `feeBps()`. A round's own terms in `rounds(r)` are never shown, and a change needs a reload |
| core.js 222 to 242, `tote` | `paysWithMine` adds the stake to one runner only. For a multi runner entry it leaves out what the player's own other runners lose and the fee on that (F3) |
| core.js `BURN_ABI` | No `floor`, `buyFrom`, `swapper`, `pendingSwapper`, `swapperAt`, `grid`, `operator`: the page cannot show what the fund's own header tells readers to check. `tokenDeadline` is declared and never called |
| docs.html 198, 199, 355, 356, 664, 799 | Old rule: "up to 25 times their stake", unpaid money "passes to the next best backed runner" |
| docs.html 320, 359 | "20% goes to the jackpot": at launch it is 0 |
| docs.html 421 | "It cannot be taken by the owner": false (F6, B1b) |
| docs.html 653 | `setWinMult` no longer exists. `setFloor`, `floor`, `buyFrom` are missing |
| site/app.js | Holds the v1 ABI (`enter` without a round, old `rounds`). No page loads it. Delete it |

## THE RULE IN THREE SENTENCES

With the jackpot off, as at launch:

1. The winner of a minute is the runner with a stake on it whose market moved furthest between the open and the close of the following minute, as a multiple of its usual move, the lower numbered runner on an exact tie.
2. The winner's backers take from every other runner, their own other runners included, an amount equal to the stake on the winner, or all of that runner's stake if it holds less; the fee (10% at launch, never above 15%) comes out of what they take, they share the rest and their own stakes in proportion to their stakes, and every other runner's backers get back whatever was not taken from it.
3. If only one wallet entered, if no runner with a stake moved at all, or if the round is cancelled (the keeper can cancel any round it has not settled, and anyone can once it has gone an hour unsettled), every stake goes back in full with no fee.

## WHAT PLAYERS TRUST

- **Keeper:** it posts the Hyperliquid prices that decide every round and can cancel any round after seeing the result, so a dishonest keeper with a stake of its own can pick winners and void its losses.
- **Owner:** it can pause entries, change the minimum stake and the pot cap at once, set the fee up to 15% for rounds not yet entered, send future fees anywhere, and replace the keeper after a day of notice, but it has no function that moves stakes.
- **Operator:** the keeper's key at launch, it chooses when and how much the burn fund buys and can push each buy down to the owner's floor price.
- **Swap route:** the owner names the token and the contract that buys it, and through that route, or by trading around its own buys, the owner can take the burn reserve.
- **Sequencer:** Elysium's sequencer orders transactions and stamps block times, so it can delay or drop an entry or a claim and could admit an entry after the result is known.

## WHAT AN OUTSIDE AUDITOR SHOULD LOOK AT FIRST

1. `Grid.settle` 265 to 324, `_match` 370 to 378 and `_owed` 225 to 247: the only new money logic, seen by one independent reviewer.
2. The equal chances premise against the keeper's handicap (`keeper/hl.mjs`, `handicapFrom`): F1.
3. Elysium itself: how block time is stamped against the 5 second cutoff, and the data charge against the fixed gas limits of the keeper and the page.
4. `BurnFund.buyAndBurn` together with the real swap route, which is not in this repo, and `receive` while a buy runs.
5. `setTreasury`'s gas rule and its fall back into the jackpot.

## APPENDIX: THE INTERFACE AS COMPILED

From `contracts/artifacts`, printed by `qa/sim/review-final-abi.mjs`.

```
Grid
constructor(address keeper_, address treasury_, bytes32[25] coins, uint32[25] handicaps)
function acceptKeeper()
function acceptOwner()
function cardCount() view returns (uint256)
function cardFor(uint256 r) view returns (uint64 fromRound, bytes32[25] coins, uint32[25] handicaps)
function cardIndexFor(uint256 r) view returns (uint256 i)
function claim(uint256[] rs)
function claimed(uint256, address) view returns (bool)
function currentRound() view returns (uint256)
function enter(uint256 round, uint8[] tiles, uint128[] amounts) payable
function ENTRY_CUTOFF() view returns (uint256)
function feeBps() view returns (uint16)
function genesis() view returns (uint256)
function jackpot() view returns (uint128)
function jackpotMult() view returns (uint16)
function jackpotOdds() view returns (uint32)
function jackpotShareBps() view returns (uint16)
function keeper() view returns (address)
function KEEPER_DELAY() view returns (uint256)
function KEEPER_WINDOW() view returns (uint256)
function keeperAt() view returns (uint256)
function MAX_CARD_AHEAD() view returns (uint256)
function MAX_FEE_BPS() view returns (uint16)
function maxPot() view returns (uint128)
function MIN_HANDICAP() view returns (uint32)
function minStake() view returns (uint128)
function owed(address player, uint256[] rs) view returns (uint256 hype)
function owedEach(address player, uint256[] rs) view returns (uint256[] hype)
function owner() view returns (address)
function paused() view returns (bool)
function paysOf(uint256 r) view returns (uint128[25])
function payTreasury()
function pendingKeeper() view returns (address)
function pendingOwner() view returns (address)
function proposeKeeper(address a)
function proposeOwner(address a)
function REFUND_AFTER() view returns (uint256)
function revokeKeeper()
function ROUND() view returns (uint256)
function roundCount(address player) view returns (uint256)
function rounds(uint256) view returns (uint128 total, uint128 paid, uint128 fee, uint128 jackpotPaid, uint8 winner, uint8 top, uint8 state, uint8 paidTiles, uint16 feeBps, uint16 jackpotShareBps, uint32 jackpotOdds, uint16 jackpotMult, uint16 winMult, uint32 players, uint64 winOpen, uint64 winClose)
function roundsOf(address player, uint256 start, uint256 count) view returns (uint256[] out)
function seedJackpot() payable
function setCard(uint64 fromRound, bytes32[25] coins, uint32[25] handicaps)
function setFee(uint16 fee, uint16 jackpotShare)
function setJackpot(uint32 odds, uint16 mult)
function setMaxPot(uint128 v)
function setMinStake(uint128 v)
function setPaused(bool p)
function settle(uint256 r, uint64[25] opens, uint64[25] closes)
function setTreasury(address a)
function stakesOf(uint256 r, address player) view returns (uint128[25])
function TILES() view returns (uint8)
function tilesOf(uint256 r) view returns (uint128[25])
function treasury() view returns (address)
function TREASURY_GAS() view returns (uint256)
function treasuryOwed() view returns (uint128)
function userTotal(uint256, address) view returns (uint128)
function voidRound(uint256 r)
function winMult() view returns (uint16)
event CardSet(uint256 indexed index, uint64 fromRound, bytes32[25] coins, uint32[25] handicaps)
event Claimed(uint256 indexed round, address indexed player, uint256 hype)
event Entered(uint256 indexed round, address indexed player, uint8[] tiles, uint128[] amounts)
event FlatPrices(uint256 indexed round, uint64[25] opens, uint64[25] closes)
event JackpotSeeded(address indexed from, uint256 amount)
event Setting(string name, uint256 value)
event Settled(uint256 indexed round, uint8 winner, uint8 top, uint128 total, uint128 fee, uint128 toJackpot, uint128 jackpotPaid, uint128[25] pays, uint64[25] opens, uint64[25] closes)
event TreasuryPaid(address indexed to, uint256 amount)
event Voided(uint256 indexed round, uint8 reason)
error BadInput()
error Closed()
error NothingToClaim()
error NotKeeper()
error NotOwner()
error NotPending()
error Paused()
error PotFull()
error SendFailed()
error TooEarly()
error TooLate()
error WrongRound()

BurnFund
constructor(address payee_, uint16 burnBps_, uint64 tokenDeadline_)
receive() external payable
function acceptOwner()
function acceptSwapper()
function burnBps() view returns (uint16)
function burnReserve() view returns (uint256)
function buyAndBurn(uint256 amount, uint256 minOut)
function buyFrom() view returns (uint256)
function DEAD() view returns (address)
function floor() view returns (uint256)
function grid() view returns (address)
function operator() view returns (address)
function owner() view returns (address)
function payee() view returns (address)
function payeeOwed() view returns (uint256)
function pendingOwner() view returns (address)
function pendingSwapper() view returns (address)
function proposeOwner(address a)
function proposeSwapper(address a)
function returnToPlayers()
function setFloor(uint256 v)
function setGrid(address a)
function setOperator(address a)
function setPayee(address a)
function setToken(address token_, address swapper_)
function swapper() view returns (address)
function SWAPPER_DELAY() view returns (uint256)
function swapperAt() view returns (uint256)
function token() view returns (address)
function tokenDeadline() view returns (uint64)
function totalBurned() view returns (uint256)
function totalSpent() view returns (uint256)
function withdraw()
event Burned(uint256 spent, uint256 burned)
event PayeePaid(address indexed to, uint256 amount)
event Received(address indexed from, uint256 amount, uint256 toBurn)
event Returned(address indexed grid, uint256 amount)
event Setting(string name, uint256 value)
event SwapperProposed(address indexed swapper, uint256 at)
event SwapperSet(address indexed swapper)
event TokenSet(address indexed token, address indexed swapper)
error AlreadySet()
error BadInput()
error NotAllowed()
error NothingToPay()
error NotOwner()
error NotSet()
error SendFailed()
error SwapShort()
error TokenFailed()
error TooEarly()
error TooLate()
```
