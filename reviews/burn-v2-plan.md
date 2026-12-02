# Burn fund v2: a fund that can actually burn $TREMOR (3 Dec 2026, built and tested on a local fork, nothing deployed)

## What changes and why

The live BurnFund (`0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B`) burns by sending the bought tokens to `0x...dEaD`. The real $TREMOR (`0x5b601A07748cE9868dD46012EbC7F7ecFb640871`) reverts on any transfer to `0x0` or `0xdEaD` (`InvalidRecipient()`). So the live fund could buy $TREMOR but could never burn it: `buyAndBurn` would revert with `TokenFailed`. This is finding C1 in review-bond.md. On the fork the original fund fails exactly that way, and the new one does not.

Three new contracts, all under `contracts/contracts/next/`:

1. `BurnSink`: no functions, no fallback, no receive, no owner, no constructor arguments, no storage. It cannot send anything, so tokens sent to it stay there. $TREMOR accepts it as a recipient.
2. `BurnFundV2`: BurnFund with one change. The burn destination is an immutable `sink` given to the constructor (not zero, has code, not itself) in place of the constant `DEAD`. Every other line, name, event, error and check is the same. `totalBurned` now means "tokens sent to the sink". The `DEAD()` getter is gone and `sink()` is new. The diff is about a dozen lines, most of them comments (listed in full in the build report).
3. `V4BuyRoute`: the fund's swap route (`swap(token, minOut)`). Wraps the HYPE it was sent, buys the one fixed token in the one Uniswap v4 pool through the UniversalRouter, and delivers the tokens to the caller in the same call. No owner, nothing changeable, no way to pull funds. Unspent HYPE goes back to the caller.

The route's one non-constant is a reentrancy lock (`lock`, 1 or 2). Nothing else can change.

## The three addresses that would be deployed

| Contract | Constructor arguments |
|---|---|
| BurnSink | none |
| BurnFundV2 | `payee`, `burnBps`, `tokenDeadline`, `sink` = the BurnSink address. Live fund uses payee `0x8c5964f3609185C73D303d9b3c2889e6Ed20E04d` and burnBps 10000. Pick a new deadline well past the switch-over (the live one is 1803921080, about 1 Mar 2027). The deployer becomes owner. |
| V4BuyRoute | router `0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a`, WHYPE `0xbA876237B0F021A6c6D852d6c26E107997cC5E81`, token `0x5b601A07748cE9868dD46012EbC7F7ecFb640871`, hook `0xe0dEF4221b9840a610D4e7d55812a79A6431a8eC`, fee `8388608` (0x800000), tickSpacing `200` |

## Order of owner actions to switch the live game over

Corrected after the independent review of 2 Dec 2026 (`design/tables/review-burn-v2.md`, verdict: deploy after fixes).
The fixes are in: the operator is held to 1 HYPE a buy (`OPERATOR_MAX`, finding M1), and the order below burns once
for real BEFORE the game's fees are pointed at the new fund (finding L1). Every step is the owner's, and none is run
without his go.

1. Deploy with `keeper/burn-v2-deploy.mjs` (plan only unless `--live --yes`): BurnSink, then BurnFundV2 with that
   sink, then V4BuyRoute. The script checks the token, checks that the sink's code on chain is exactly the compiled
   BurnSink (finding L2), reads back every fixed value, and writes `burn-v2-99901.json`.
2. On BurnFundV2: `setGrid(Grid)`, once.
3. Check by reading only: a `staticCall` of `route.swap` for 0.001 HYPE returns tokens. (Reading the launchpad's
   `paused()` proves nothing: on the fork a paused launchpad still let buys through, finding L3.)
4. On BurnFundV2: `setToken(TREMOR, route)`. The owner console tries a transfer to the fund's own sink as a read first
   and refuses if the token would not accept it. This starts the two day wait.
5. After the two days: send the fund a dust amount of HYPE and make ONE small `buyAndBurn` as the owner (the amount
   needs the owner's go). Check on chain: the sink's $TREMOR balance rose by what the `Burned` event says.
6. Only then: `Grid.setTreasury(newFund)`. In that one transaction the game pays whatever fee it still owes to the OLD
   fund and switches. No fee can be lost or sent to the wrong place.
7. Buying after that: at most 1 HYPE a call, `minOut` = 97% of a V4Quoter quote for that exact amount taken right
   before sending. If it reverts for too little received, quote again and retry: never widen, and never resend an old
   transaction (the route's deadline is the block's own time, so a late transaction keeps its old `minOut`, finding L5).
   If an operator is named: floor at 95% of a current 1 HYPE quote, refreshed when the price moves 3% or more.

What is permanent: the token named in step 4, the sink, the split. What is not: the route (two day delay to change it).

## The HYPE already in the old fund

About 0.003 HYPE. No token will ever be named on the old fund, so after its deadline (about 1 Mar 2027) anyone can
call `returnToPlayers`, which sends it to the game's jackpot. The jackpot is switched off on chain today, so it will
sit there, not lost and not paid out, until the owner switches the jackpot on (finding L4). "Burned" on the new fund
means locked in the sink for good: the token's total supply does not fall, the sink's balance rises.

## What a weekly or daily `buyAndBurn` call needs

- `amount`: at most `burnReserve`. Keep each call to 1 HYPE or less (see the numbers below). Several calls are fine.
- `minOut` from the quoter. Call `V4Quoter.quoteExactInputSingle(((TREMOR, WHYPE, 8388608, 200, hook), false, amountWei, 0x))` with `eth_call` at `0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5`. The first returned value is the TREMOR out, and it already includes the 1% launchpad fee (the hook takes 1% of the HYPE paid in, in WHYPE).
- Slippage bound. Measured on the fork at block 15152069 (price about 0.00213 HYPE per 1000 TREMOR), with the quote and the fill from the same block equal to the last digit:

  | HYPE in | TREMOR out | TREMOR per HYPE | price against the smallest buy |
  |---|---|---|---|
  | 0.001 | 470.4483 | 470,448 | 100.00% |
  | 0.05 | 23,518.99 | 470,380 | 99.98% |
  | 1 | 468,973.03 | 468,973 | 99.68% |
  | 10 (extra) | 4,546,863.66 | 454,686 | 96.64% |

  So size costs about 0.3% at 1 HYPE and about 3.4% at 10. The price also moves between your quote and your transaction because a bot trades the pool every few blocks (the research saw about 1% between two calls a few blocks apart). Suggested rule: buys of 1 HYPE or less, `minOut = 98%` of a quote taken moments before. If a call reverts with `0x8b063d73` (too little received), quote again and retry. Do not widen it beyond 95% without a reason: the minimum is the only protection against someone moving the price first (a sandwich).
- The 1% launchpad fee is not extra: it is already out of the quoted amount. About 1% of what the fund spends goes to the launchpad, 0.65% of it to the protocol and 0.35% to the creator side while the market cap is under 40,000 USD, other splits above.

## What the fork proved

Run on a fork of the real Elysium state (chain 99901, block 15152069), with the real router, pool, hook, quoter and the real $TREMOR code:
- The route alone: 0.001 HYPE delivered 470.5075 TREMOR to the caller, equal to the quote; `minOut` one unit higher reverts with the router's `V4TooLittleReceived` (selector `0x8b063d73`); another token and zero HYPE revert; nothing (HYPE, WHYPE, TREMOR) is left in the route.
- The whole path: BurnFundV2 bought 0.01 HYPE of TREMOR twice and sent it to the sink; the sink's balance rose by exactly the `Burned` amount, `totalSpent` and `totalBurned` match, the fund holds no tokens, the reserve fell by the amount spent. The original BurnFund on the same steps reverts with `TokenFailed`, and its reserve is unchanged.
- Buys of 0.001, 0.05, 1 and 10 HYPE all succeed (table above).
- The sink has no ABI entries, every call with any data reverts, a plain HYPE send reverts, and the real $TREMOR accepts a transfer to it (and still refuses 0xdEaD).
- The real buy transaction `0xf4c5c73a...aaf0f` was decoded and matches burn-route.md in every detail (commands `0x0b10`, actions `0x060b0f`, pool key, zeroForOne false, SETTLE with payer false, TAKE_ALL). The route uses `0x060b0e` (TAKE to a named recipient) instead of TAKE_ALL, and that works.

## Assumptions I could not prove

- The hook source is not verified for me. I saw no size cap up to 10 HYPE, no per-wallet limit and no `tx.origin` check, but a limit above 10 HYPE, or one that depends on time or on the caller's history, is not ruled out.
- The Ascend team (a 3-of-5 Safe) can pause the launchpad. A paused hook makes every buy revert. The fund then keeps its HYPE and nothing is lost, but nothing burns until it is unpaused. The route cannot be pointed at another pool (a new route needs two days of notice).
- A fork reads real state but is a single private chain. It cannot show what a public mempool, a sequencer or MEV bots do to a real transaction. Sandwich exposure on the real chain is unmeasured. The minimum out is the only guard.
- The refund path of the route (HYPE handed back by the router, sent on to the fund) is not exercised on the fork, because the real router uses all the HYPE. It is simple code, and the fund's own refund handling is covered by the existing tests with a mock route.
- The $TREMOR token could later refuse the sink (if it has an owner-set block list I did not see in its code). The code I copied has none, and I did not check for an upgrade path.
- Gas on the real chain: the fork runs the same code, but I did not record gas figures for the final route.
- BurnFundV2 keeps the original trust model: the owner can name another swap route after two days, and the fund's rules say so in its header. The sink and the route being immutable does not change that.

## What an independent reviewer should look at first

1. `V4BuyRoute.swap`: the hand-built router input (the `0x20` offset put in front of the encoded pool struct, `0x060b0e`, the SETTLE `false`, the TAKE recipient) against the UniversalRouter and v4 periphery source, and what happens with a token whose address is above or below WHYPE (the fork only covers the real order, TREMOR below WHYPE).
2. The `receive` that accepts HYPE only from the router, and the refund after the call, against the fund's `buying` flag.
3. `BurnFundV2` against `BurnFund` with a plain diff: it should be only the handful of changed lines (title and comments, the sink field, the constructor check, and the transfer target).
4. `Grid.setTreasury`: what the switch does to fees already owed (step 4).
5. Repeat the fork test at a later block (`FORK=1 FORK_BLOCK=<n> npx hardhat test test-next/BurnV2.fork.test.js`) to see that nothing depends on the block it was written on.
