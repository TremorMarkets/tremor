# Review: BurnSink, BurnFundV2, V4BuyRoute and the switch-over plan

Independent review, 2 Dec 2026. Files: `contracts/contracts/next/BurnSink.sol`, `contracts/contracts/next/BurnFundV2.sol`, `contracts/contracts/next/V4BuyRoute.sol`, `design/tables/burn-v2.md`, and the parts of `contracts/contracts/Grid.sol` the plan uses.
Tests added: `contracts/test-next/BurnV2.review.test.js`, helper `contracts/contracts/next/BurnV2ReviewMocks.sol` (a recording stand-in for the router). No existing file was changed.
Run: `cd contracts && npx hardhat test test-next/BurnV2.review.test.js` (4 pass, fork part skipped) and `cd contracts && FORK=1 npx hardhat test test-next/BurnV2.review.test.js` (11 pass, 1 fails on purpose: M1). Last fork run at block 15166553. The author's tests also pass for me: `test-next/BurnV2.test.js` 40 of 40, `test-next/BurnV2.fork.test.js` 7 of 7 at block 15167511.
Chain reads were `eth_call`, `eth_getCode` and `eth_getStorageAt` only, at about block 15160600. Nothing was sent to a real chain and no key was used.

## Verdict

**Deploy after fixes.** The three contracts do what they say. BurnFundV2 differs from the live BurnFund only in the sink (checked with a plain diff), the sink's compiled code is four opcodes that revert, and the route's hand-built router input is right byte for byte in both currency orders and is checked by the router itself and again by the fund. I found nothing critical or high. One medium: the operator can spend any amount in one call, and a buy above about 3.7 HYPE at today's pool depth can be sandwiched for a profit of most of the gap between the floor and the market (shown on the fork: a 10 HYPE operator buy with the floor 3% under loses 0.30 HYPE and the sandwicher keeps 0.19). Fix that with a per-call cap for the operator, or do not name an operator until there is one. Also change the plan's order so the route burns once on the real chain before the Grid's fees are pointed at the new fund, and correct two claims in burn-v2.md (the launchpad's `paused()` does not stop buys, and "back to the players" lands in a jackpot that is switched off).

## Findings

### M1. Medium: an operator buy has no size limit, so a large operator buy can be sandwiched for profit

- Where: `BurnFundV2.sol` lines 137 to 143 (`buyAndBurn`: the operator is bound only by `minOut * 1e18 >= amount * floor`, `amount` can be the whole reserve), line 210 (`setOperator`), line 215 (`setFloor`, a fixed number that does not follow the price). Plan: `burn-v2.md` line 32 (step 6 names the keeper as operator with no rule for the floor).
- What the fork shows (block 15166553, attacker pays the hook's 1% both ways, the pool's own LP fee is 0): to make a buy lose a fraction s of its quote, a front-runner has to buy about 185 x s HYPE first (1.86 HYPE for 1%, 5.66 for 3%, 19.9 for 10%). Selling that back costs about 2% of it in hook fees. So a sandwich pays only when the victim buy is bigger than about 3.7 HYPE (roughly 1% of the pool's depth), whatever the slack:

  | Fund buy | minOut under quote | Front-run needed | Best sandwich profit | What the fund lost |
  |---|---|---|---|---|
  | 0.05 HYPE | 1% / 3% / 10% | 1.83 / 5.58 / 19.7 HYPE | none (best -0.004 / -0.011 / -0.039) | 0.00005 / 0.00015 / 0.0005 HYPE |
  | 1 HYPE | 1% / 3% / 10% | 1.84 / 5.59 / 19.7 HYPE | none (best -0.003 / -0.008 / -0.029) | 0.001 / 0.003 / 0.011 HYPE |
  | 10 HYPE | 1% / 3% / 10% | 1.86 / 5.66 / 19.9 HYPE | **0.064 / 0.189 / 0.607 HYPE** | 0.10 / 0.30 / 1.00 HYPE |

  "What the fund lost" is at the attacker's most profitable front-run. A griefer who does not care about profit can still push any buy all the way down to its `minOut` (for a 1 HYPE buy at 10% that cost the griefer 0.29 HYPE on the fork).
- Scenario: the owner sets the floor 3% under the market and makes the keeper the operator. Fees build up for a week to 10 HYPE and the keeper calls `buyAndBurn(10 HYPE, floor x 10)`, or the keeper's key leaks and the thief does so on purpose while sandwiching its own call. A searcher (or the thief) buys 5.66 HYPE first, lets the fund buy, sells back: +0.19 HYPE to them, 0.30 HYPE of value lost by the fund. The thief can repeat until the reserve is gone. The floor also gets looser on its own when $TREMOR's price falls (the floor is tokens per HYPE, so a falling token price makes the same floor further under the market); when the price rises the operator's buys simply revert. The price moved 7% between the author's run and mine, one day apart.
- Test: `FINDING M1: an operator buy of 10 HYPE with the floor only 3% under the market is sandwiched for a profit` fails today (attacker +0.189 HYPE). It passes once the operator's call is refused or cannot be sandwiched for profit. `1 HYPE operator buy with the floor 10% under: no profitable sandwich` passes (attacker -0.29 HYPE).
- Smallest fix: in `buyAndBurn`, after the access check, `if (msg.sender != owner && amount > 1 ether) revert BadInput();` (or an owner-set `maxOperatorBuy`). Operationally: keep the floor at about 95% of a current quote and refresh it whenever the price moves more than about 3%, and until the cap exists, do not call `setOperator` at all and let only the owner buy, at most 1 HYPE per call.

### L1. Low: the plan points the Grid's fees at the new fund before the route has ever burned on the real chain

- Where: `burn-v2.md` lines 27 to 32 (steps 4 then 5 and 6).
- Scenario: everything about the route is proven on a fork only. If something differs on the real chain (gas, a sequencer rule, a hook setting I could not read), the first real buy fails after fees are already flowing in. Nothing is lost (the reserve waits; a new route needs `proposeSwapper` plus two days), but `setToken` has by then closed `returnToPlayers` for good, so that HYPE has no exit except a working route.
- Smallest fix: order the steps as in "The switch-over, step by step" below: deploy, `setGrid`, `setToken`, wait two days, one dust buy by the owner (the owner names the amount), check the sink, and only then `Grid.setTreasury`.

### L2. Low: the fund accepts any address with code as the sink, including a wallet

- Where: `BurnFundV2.sol` line 92 (`sink_.code.length == 0`).
- Scenario: since EIP-7702 a delegated wallet has 23 bytes of code (one $TREMOR holder already has, see review-bond.md L3). If the deploy script is given the wrong address, for example the deployer's own delegated wallet, the check passes, the sink is fixed for good, and every "burned" token sits in a wallet that can send it on. Anyone reading the chain could see it, but it could not be undone.
- Smallest fix: create the sink in the constructor, `sink = address(new BurnSink());`, and drop the argument. Or, in the deploy script, refuse unless `keccak256(getCode(sink))` equals the hash of the BurnSink runtime from the build artifact (`0x600080fdfe` followed by the metadata).

### L3. Low: two claims in burn-v2.md are wrong, and the plan's safety check reads the wrong switch

- Where: `burn-v2.md` line 29 (step 3: check that `paused()` on the launchpad is false) and line 66 ("A paused hook makes every buy revert").
- What I saw on the fork: impersonating the hook's owner Safe, `setPaused(true)` succeeds and a buy through the route still goes through (test `the hook's setPaused(true) does NOT stop buys`). `setQuoteConfig(WHYPE, ...)` with the flag off or a clip of 1 wei also leaves buys working. So `paused()` tells you nothing about whether the fund can buy, and I did not find any switch the Safe can use to stop trading in this pool (see "What I could not verify").
- Smallest fix: replace step 3 with a `staticCall` of `V4BuyRoute.swap(TREMOR, 1)` for 0.001 HYPE from any address, and compare with the V4Quoter quote. Delete the sentence on line 66 or reword it as "unknown".

### L4. Low: "back to the players" lands in a jackpot that is switched off

- Where: `BurnFund.sol` / `BurnFundV2.sol` `returnToPlayers` (V2 lines 163 to 173) calls `Grid.seedJackpot`; `Grid.sol` `setTreasury` line 522 also falls back to the jackpot. Live Grid reads (block ~15160600): `jackpotShareBps = 0`, `jackpotMult = 0`, `jackpotOdds = 1000`, `jackpot = 0`.
- Scenario: after 1803921080 (1 Mar 2027) anyone calls `returnToPlayers` on the old fund and its 0.003 HYPE (plus whatever `setTreasury` sends it) moves into `Grid.jackpot`. With `jackpotMult = 0` the jackpot never pays, so the HYPE is parked, not returned. It is not lost (the owner can turn the jackpot on with `setJackpot`, which `_checkJackpotTerms` only allows with a non-zero `jackpotShareBps`), but burn-v2.md line 36 should not say it goes back to the players.
- Smallest fix: say so in burn-v2.md, and decide before March whether the jackpot will be on.

### L5. Low: the router call has no real deadline

- Where: `V4BuyRoute.sol` line 72 (`deadline = block.timestamp`, always passes), `BurnFundV2.sol` line 137 (no deadline argument).
- Scenario: the keeper signs a buy with `minOut` from a quote, the transaction sits unmined for hours, then lands after $TREMOR's price has fallen. `minOut` is still met, but it is now further under the market than intended, which is what M1 feeds on.
- Smallest fix: the keeper sends with a short validity (fresh nonce, replace or drop after a minute) and re-quotes on every retry. A contract fix would be a `deadline` argument on `buyAndBurn`, which changes the interface; not needed if the keeper does the above.

### N1. Note: tokens or HYPE that reach the fund outside a buy

- `BurnFundV2.sol` lines 146 and 150: only the balance change during a buy is burned. $TREMOR sent to the fund by hand stays there for good (no sweep). HYPE forced in by `selfdestruct` is not booked anywhere (the author's test already shows this).
- Lines 106 to 111 and 154: any HYPE that reaches the fund while `buying` is true is booked as change from the swap. If someone other than the route paid in during a buy, `totalSpent` would be understated, and more than `amount` would make the subtraction underflow and the buy revert. On the fork the only code that runs during a buy is the router, the PoolManager, the hook, WHYPE (proxy and implementation), $TREMOR and two `STATICCALL`s (`0x1717591399ef91d9ae434008d7084ea7cc755af3` from the hook, `0xdcd9f4e8972f619b325b0c3109412dfc4d184734` from the router). No HYPE moves to anyone else, so no stranger can reach the fund mid-buy today.

### N2. Note: WHYPE is an upgradeable proxy

- WHYPE `0xbA87...5E81` keeps an EIP-1967 implementation (`0xf098387f303b6bbfe9da7cb16f70639b76430542`) and admin (`0xdeae688c60778379f98f3e29c7e94d6e3934a30a`, whose `owner()` is `0xce4Ceced412aA9359840C7D52bbD99827a5d42b9`). Whoever controls that admin can change what wrapping does. Exposure per buy is the HYPE in that one call, and the fund's own balance check still refuses a short buy. Another reason for small buys.

### N3. Note: inherited trust, unchanged

- The owner is not bound by the floor and can pass `minOut = 1`; the owner can name a new route after two days; `setToken` closes `returnToPlayers` for good, so if this pool ever became unusable and no other route could be built, the reserve would have no exit. All of this is in the fund's header and is the same in the live fund.
- "Burned" means "locked in the sink": `totalSupply` of $TREMOR does not fall (it has no burn function). Pages should say so.

## The questions, answered

### 1. BurnFundV2 against the live BurnFund

`diff contracts/contracts/BurnFund.sol contracts/contracts/next/BurnFundV2.sol` shows exactly: the title and three comments, `contract BurnFundV2`, `address public constant DEAD` replaced by `address public immutable sink`, the constructor's fourth argument with the check on line 92 and `sink = sink_`, and the transfer target in `_burn` (line 177). Nothing else. No accounting uses the dead address: `DEAD` appeared only in `_burn`. Tokens cannot stay in the fund after a buy (the burn is in the same transaction and a failed transfer reverts the whole buy); only tokens sent in by hand can (N1). Nothing can leave the sink (question 2).

### 2. BurnSink

- Compiled runtime: `0x600080fdfe` + CBOR metadata, that is `PUSH1 0, DUP1, REVERT`, then `INVALID`. Every call, with any data or value, reverts at the first three opcodes. No `CALL`, `DELEGATECALL`, `SELFDESTRUCT` or `SSTORE` exists in it. ABI is empty. Constructor only checks it got no HYPE. Test: `runtime is PUSH1 0, DUP1, REVERT...`.
- $TREMOR code (2,551 bytes, read from chain): selectors are only the ERC20 set plus `DOMAIN_SEPARATOR`, `nonces`, `permit`. No `CALL`, no `DELEGATECALL`, no `SELFDESTRUCT`, no EIP-1967 slots, no owner. Its only `STATICCALL` goes to address 1 (ecrecover). So a transfer out of the sink needs either the sink calling `transfer`/`approve` (it has no code to do that) or a `permit` signed with the sink's private key (a contract address has none; `permit` does not ask the address via ERC-1271). The token has no hooks and no admin, so it can never start refusing the sink either; that settles the author's open question on line 69.
- Deployed with `CREATE` from a wallet and with no `SELFDESTRUCT`, the address cannot be redeployed with other code.

### 3. V4BuyRoute

- Commands `0x0b10`: `WRAP_ETH(recipient = address(2) = the router, amount = msg.value)`, then `V4_SWAP`. Actions `0x060b0e`: `SWAP_EXACT_IN_SINGLE`, `SETTLE(WHYPE, msg.value, payerIsUser = false)`, `TAKE(TREMOR, msg.sender, 0 = all that is owed)`. The swap struct is `(PoolKey, zeroForOne, amountIn, amountOutMinimum, uint256 0, bytes "")` with the `0x20` head in front. My test decodes it with `abi.decode(params, (ExactInputSingleParams))` shaped types and re-encodes it to the same bytes, for both orders.
- Is `amountOutMinimum` enforced by the router: yes. On the fork, `minOut` one unit above the fill reverts with `V4TooLittleReceived(min, actual)` and `min` equals exactly the number we passed, `actual` the fill. So the struct's fields sit where the router reads them. The fund checks its own balance again (line 151), so a router that ignored it would still be caught.
- Where the tokens go: `TAKE` sends them to `msg.sender`, the fund. No path sends them elsewhere: the route never holds them, the recipient is the caller, and a different pool key reverts (`a wrong pool key reverts`). The route's immutables hash to the launchpad's pool id `0x219a...e998` (test).
- Leftovers: exact input means all of `msg.value` is wrapped and settled. If the pool filled less, the PoolManager's delta check at the end of the unlock would revert the whole call. On the fork the route and the router end with no HYPE, WHYPE or $TREMOR of ours, and the router's own balances are unchanged (test). The route's refund path (HYPE handed back by a router) works and lands in the fund's reserve, not as spent: shown with a stand-in router, since the real one never refunds (test).
- Reentrancy: the route has its own lock, the fund has `nonReentrant` on every door, the route's `receive` takes HYPE only from the router, and no third-party code runs during a buy (N1).
- Currency order the other way round: `zeroForOne = whype < token` and the pool key is built in address order, so both orders produce the right key and direction (both tested with the stand-in router). A wrong key reverts with the pool not initialized; it is never silently routed elsewhere, unless someone deliberately creates another pool with that exact wrong key.
- A stranger: calling `swap` directly just buys for themselves with their own HYPE. A plain HYPE send reverts. HYPE forced in by `selfdestruct` goes to the next caller of `swap` (if that is the fund, to its reserve). Tokens sent to the route stay there; they do not affect the fund.

### 4. Fund plus route, and price manipulation

See M1 for the numbers. The fund's `minOut` and the floor are the only guards, and at today's depth they are enough as long as each buy is small: below about 3.7 HYPE per call no sandwich pays (the attacker's two 1% hook fees on the front-run cost more than the victim loses), at any slack I tried up to 10%. For the creator's fee wallet the round trip costs a little less (its share of the fee comes back), so treat about 2.5 HYPE as the edge.

Recommended rule:
- At most **1 HYPE per call**, daily or weekly. If the reserve is bigger, several calls at least a minute apart (two calls landing together are one 2 HYPE target, still under the edge).
- **`minOut` = 97% of a V4Quoter quote for that exact amount, taken right before sending.** On a revert with `0x8b063d73`, quote again and retry; do not widen. 97% leaves room for the bot's roughly 1% drift between quote and inclusion without retry loops; at 1 HYPE a wider slack does not attract a profitable sandwich, so the extra margin only costs something if someone griefs at a loss.
- If an operator is named: floor = 95% of the current tokens per HYPE for a 1 HYPE quote, refreshed by the owner whenever the price moves 3% or more, and only after the per-call cap from M1 is in.
- Re-measure the edge when the pool's depth changes a lot: it scales with depth (about 1% of the pool's HYPE side).

### 5. The hook

- Code: 18,599 bytes, no `DELEGATECALL`, no `SELFDESTRUCT`, no `ORIGIN`, EIP-1967 slots empty: not upgradeable, no `tx.origin`. Owner (slot 0 and `owner()`): the 3-of-5 Safe `0xb6832E47...68b5`, two-step ownership (`transferOwnership`, `acceptOwnership`, `pendingOwner`).
- Address permission bits (`...a8eC`): beforeInitialize, beforeAddLiquidity, beforeSwap, afterSwap, beforeDonate, and both swap return deltas. So it can change what a swap pays and receives. Any such change is still bounded by `minOut` (the router's check includes hook deltas, and the fund checks its balance).
- Fee: `currentFee(poolId)` = 10000 (1%). A 1 HYPE buy sold straight back returns exactly 0.9801: 1% each way, LP fee 0.
- Limits: buys of 11, 12, 20 and 50 HYPE all went through on the fork, and two 10 HYPE buys in the same block both succeeded. `poolMaxClip(poolId)` and the quote config's third field read 11.862 HYPE, but buys above it pass; I could not tell what it clips.
- Owner switches I could find by name: `setPaused` and `setQuoteConfig`. Neither stopped buys in this pool on the fork. Other owner functions under names I could not resolve may exist (see "What I could not verify").
- If the hook ever did stop buys: every `buyAndBurn` reverts as a whole, the reserve stays, nothing is lost, and the only way out is a new route via `proposeSwapper` then `acceptSwapper` after `SWAPPER_DELAY` (2 days, line 40). Fees keep arriving meanwhile; `Grid.setTreasury` can point them elsewhere at once.

### 6. The switch-over, step by step

What `Grid.setTreasury(a)` does (lines 509 to 524): refuses `a = 0`; reads `treasuryOwed`, sets it to 0, sets `treasury = a`, emits `Setting`; then if the amount is non-zero it requires 300,000 gas left (else `BadInput`, nothing changes) and sends the amount to the OLD treasury; if that send fails the amount goes to the Grid's jackpot. It has no notice period and can be undone by calling it again. A `payTreasury` just before it goes to the old fund too, so there is no moment where fees owed can go to the wrong place or be lost; fees settled after it go to the new fund. The live old fund's `receive` cannot fail (it has `burnBps = 10000`, so all of it joins `burnReserve`).

The old fund today: `token = 0`, `grid` = the live Grid, `burnReserve` = balance = 0.003 HYPE, `payeeOwed = 0`, `operator` = the keeper `0x8c5964f3...E04d` with `floor = 0` (so it cannot buy), owner `0x5F0fB5ef...acCa` (same as the Grid's owner). After 1803921080 anyone can call `returnToPlayers` and it moves to the Grid's jackpot, which is switched off (L4). It stays safe only as long as nobody calls `setToken` on the old fund.

Irreversible steps: deploying (fixed constructor values: payee is changeable, `burnBps`, `tokenDeadline` and `sink` are not), `setGrid` (once), `setToken` (once, closes `returnToPlayers` for good). Reversible: `setTreasury`, `setOperator`, `setFloor`, `setPayee`, a new route with two days of notice.

Order I would use, with what to check after each step:
1. Deploy BurnSink, then BurnFundV2 (payee `0x8c5964f3...E04d`, `burnBps` 10000, a deadline well past the switch-over, the sink), then V4BuyRoute. Check: `getCode(sink)` starts `0x600080fdfe` and its hash matches the build; `fund.sink()`, `owner()`, `payee()`, `burnBps()`, `tokenDeadline()`; route `router()`, `whype()`, `token()`, `hook()`, `fee()` = 8388608, `tickSpacing()` = 200, and `keccak256(abi.encode(TREMOR, WHYPE, fee, 200, hook))` = `0x219a88bc...e998`. Verify sources.
2. `fund.setGrid(0x2a4Dc474...3F2d)`. Check `grid()`.
3. `fund.setToken(TREMOR, route)`. Check `token()`, `swapper()`, `buyFrom()` = block time + 172800.
4. Wait two days. Before any HYPE moves, a `staticCall` of `route.swap(TREMOR, 1)` with 0.001 HYPE from any address, compared with the quoter.
5. The owner sends a dust amount he names (for example 0.002 HYPE) to the fund by plain send; the owner calls `buyAndBurn(0.001 HYPE, 97% of a fresh quote)`. Check the `Burned` event, `TREMOR.balanceOf(sink)` rose by exactly `burned`, `TREMOR.balanceOf(fund) = 0`, `totalSpent`, `burnReserve`, and the fund's HYPE balance = `burnReserve + payeeOwed`.
6. `Grid.setTreasury(fund)` with a gas limit of at least 400,000. Check `treasury()` = the fund, `treasuryOwed()` = 0, and in the receipt either no payment (owed was 0), `TreasuryPaid(old, x)` with the old fund's `burnReserve` up by x, or `JackpotSeeded(old, x)`. After the next settled round, `payTreasury` and check the new fund's `burnReserve` rose by it.
7. Only after the M1 cap is in: `setFloor` (95% of a current 1 HYPE quote per HYPE) and `setOperator(keeper)`. Check both reads and that an operator `staticCall` of `buyAndBurn` for 1 HYPE passes and for 2 HYPE is refused.

### 7. Anything else that would say "do not deploy"

No. Nothing I found puts the fees or the burned tokens at risk beyond M1, which only bites if large operator buys are made.

## What I checked and found sound

- The diff between BurnFund and BurnFundV2 is exactly the sink change; the original's 39 tests pass against V2 (author's file, rerun by me), plus the constructor's sink checks.
- BurnSink's runtime: three opcodes that revert, nothing else; empty ABI.
- $TREMOR's runtime: plain ERC20 with ecrecover-only `permit`, no admin, no proxy, no external calls. The sink can never be drained or blocked.
- Every field of the router input, decoded and re-encoded, in both currency orders; `amountOutMinimum` enforced by the router with our exact value; the fund's second check; recipient is the fund; nothing left in route or router; a wrong pool key reverts; the route's immutables match the launchpad's pool id.
- The route's refund path into the fund's reserve, booked as not spent.
- Reentrancy: locks on both contracts; no third-party code in the call path of a real buy (traced on the fork).
- `Grid.setTreasury` and `payTreasury`: no window where owed fees go to the new fund, are lost, or get stuck.
- The old fund: `grid` set to the live Grid, no token, 0.003 HYPE, `returnToPlayers` reachable after its deadline.
- The hook: not upgradeable, no `tx.origin`, 1% each way, no size limit up to 50 HYPE, same-block buys allowed, pause does not stop buys.
- The author's fork test still passes at a later block (15167511): buys of 0.001 to 10 HYPE fill at the quote to the last digit.

## What I could not verify

- The hook's source. I resolved the names of most of its functions from a public signature list; eight selectors have no known name (`0xea72eef4`, `0xf6698cb4`, `0x8ca4ca89`, `0x0b4dffef`, `0x06fda65d`, `0x570c1085`, and the views `0xfd0b3adb`, `0x7c49807b`). One of them could be an owner switch that stops this pool. What `poolMaxClip` (11.862 HYPE) does.
- Whether Elysium has a public mempool, private order flow or a sequencer that orders transactions. The sandwich numbers assume an attacker can place transactions before and after the fund's; if nobody can, the risk is lower, and a leaked operator key is then the main case.
- Who controls WHYPE's proxy admin owner `0xce4Ceced...42b9` and the Safe signers, and whether either has a timelock.
- What `0xdcd9f4e8972f619b325b0c3109412dfc4d184734` (read by the router) and `0x1717591399ef91d9ae434008d7084ea7cc755af3` (read by the hook) are. Both are only read during a buy.
- Behaviour on the real chain as opposed to a fork (gas, block building). Step 5 of the order above is there to find out with dust.
- Source verification of the router, PoolManager and quoter. I relied on their behaviour on the fork, which matches Uniswap's published v4 periphery layout (including the `uint256` per-hop field before `hookData`).
