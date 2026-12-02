# Review: TableBond.sol with $TREMOR

Independent review, 2 Dec 2026. Contract: `contracts/contracts/TableBond.sol`. Spec: `design/tables/SPEC.md` sections 1 to 3 and 6.
Tests added: `contracts/test-next/TableBond.review.test.js` (runs TableBond against the real $TREMOR runtime code copied from Elysium), helper `contracts/contracts/next/ReviewMocks.sol`.
Run: `cd contracts && npx hardhat test test-next/TableBond.test.js test-next/TableBond.review.test.js` (17 pass, 1 fails on purpose: C1).

## Verdict

**TableBond: deploy.** I found nothing in the contract itself above low. With the real $TREMOR code it locks, gives notice, withdraws notice and unlocks to the wei, the balance always covers `totalBond + totalNotice`, nobody can touch another holder's bond, notice or clock, and the 7 day notice makes a borrowed-for-a-moment bond impossible. **But the tables plan as written cannot work and one owner action would do permanent damage:** $TREMOR refuses every transfer to `0xdEaD`, and the live BurnFund burns by sending to `0xdEaD`. If `setToken` is called on the live BurnFund with $TREMOR (owner decision 2 in the SPEC), every buy reverts, the token can never be changed, the way back to the players closes for good, and every fee the Grid sends it from then on is stuck there. Without burns there is no weekly price, so the kickback is zero every week. Fix that before the tables go live (C1). Two spec rules also need changing in the ledger and pages, not the contract (M1, M2).

## Findings

### C1. Critical (outside TableBond, breaks SPEC section 2 and 3): the live BurnFund can never burn $TREMOR

- Where: `contracts/contracts/BurnFund.sol` line 39 (`DEAD = 0x...dEaD`), lines 174 to 177 (`_burn` transfers to `DEAD`), lines 219 to 227 (`setToken`, once and for good), line 162 (`returnToPlayers` refuses once a token is named). $TREMOR's verified source: `_checkRecipient` reverts `InvalidRecipient()` when `to == address(0) || to == address(0xdEaD)`, on both `transfer` and `transferFrom`.
- Shown on chain (read only): `eth_call` of `transfer(0x...dEaD, 1)` from a real holder (`0xbee46BCa...7C14`) reverts with `0x9c8d2cd2` (`InvalidRecipient()`); the same call to another address returns true. The live BurnFund `0x7e0f59F1...3C0B` has no token named yet (`token() == 0`, reserve 0.003 HYPE), so nothing is lost yet.
- Scenario: the owner calls `setToken($TREMOR, route)` on the live fund as SPEC decision 2 says. Two days later the operator calls `buyAndBurn`. The swap delivers $TREMOR, `_burn` calls `transfer(0xdEaD, got)`, $TREMOR reverts, the whole buy reverts with `TokenFailed`. It does so every time. The token cannot be renamed and `returnToPlayers` is closed for good, and `burnBps` is 10000 on Elysium, so every fee the Grid pays in from then on sits in `burnReserve` with no exit. The ledger's price (HYPE spent / tokens burned) never exists, so every table's kickback is zero.
- Test: `CRITICAL C1 ... BurnFund can buy and burn $TREMOR` fails today with `TokenFailed` (checked).
- Smallest fix: do not call `setToken` with $TREMOR on the live BurnFund. Deploy a new BurnFund whose sink is an address $TREMOR accepts and nobody controls (for example a verified contract with no functions, or `0x...0001`), then move the Grid to it with `Grid.setTreasury` (Grid line 504 onwards; fees already collected stay with the old treasury). Needs the owner's go. The old fund's 0.003 HYPE goes back to the jackpot through `returnToPlayers` after its deadline (1803921080, 1 Mar 2027) as long as no token is ever named on it. Note that $TREMOR has no burn function, so "burned" will mean "sent to the sink" and `totalSupply` will not fall; the pages should say that.

### M1. Medium (spec and ledger, not the contract): cover is read at the week's close, so it can be bought after the week's fees are known

- Where: SPEC section 3, "The week's sum for a table": covered uses "bond at the week's close". Contract behaviour it relies on: `lock` (line 57) counts at once, `giveNotice` (line 71) stops counting at once.
- Scenario: host A keeps the 1,000,000 minimum all week, so its table earns. By Sunday evening A can read its members' credited fees for the week. One block before the close it locks exactly enough extra (say 99,000,000) to cover all of it, and one block after the close gives notice on the extra. `bondOf` at the close reads 100,000,000, so the whole past week is covered at 500 HYPE of fee. The extra is free a second after the next close. The bond never had to be at risk during the week it covers, the size is chosen with hindsight, and the same tokens can cover different hosts in alternate weeks (lock at close 1 for A, out after close 2, lock at close 3 for B). The 7 day lock still costs something, so this is not free money, but the bond stops meaning what section 6 says it means.
- Test: `spec: M1 ...` passes and shows the sequence (no contract change can make it fail; the rule lives in the ledger).
- Smallest fix: in the ledger, covered uses the LOWEST `bondOf` the host had at any point in the week (replayed from events, see L4), not the value at the close. That also matches "giving notice stops it counting at once".

### M2. Medium (spec and pages, not the contract): a table needs the bond only for the moment it is opened, and members join it for good

- Where: SPEC section 3, "Who can open a table" (bond checked "at that moment") and "Who is a member" (first join wins, cannot be moved).
- Scenario: wallet A locks 1,000,000, signs "Open a table", gives notice in the next block, and unlocks 7 days later. The table and its join link stay. Every wallet that joins through the link is A's member for good, even though A has no bond. A sends the same 1,000,000 to wallet B and repeats: one bond, a new table (and a reserved name) every 7 days, each collecting members permanently. When A wants paying it locks again and the table starts earning on members captured while it had nothing at stake. Members who joined a table "under notice" can never move to a host who keeps a bond.
- Test: none possible against the contract (the contract does exactly what it should); the fix is in the API.
- Smallest fix: the join endpoint refuses (or the link page says "this table is closed") while the host's `bondOf` is under the setting, and a table whose host has had no bond for N weeks is closed and its members freed. Decide whether names are held by a closed table.

### L1. Low: notice on any amount restarts the wait for a ripe amount

- Where: `TableBond.sol` lines 77 and 78 (`freeAt` set to now + NOTICE for everything under notice).
- Scenario: a holder has 999,999 under notice that became free yesterday and has not unlocked. It gives notice on 1 more token. All 1,000,000 now wait a full week again. Only the holder can do this to itself, and the header says so, but a page button labelled "give notice" will catch people.
- Test: `spec: L1 ...` passes and shows it.
- Smallest fix: on the host's desk, when `secondsLeft == 0` and `noticeOf > 0`, offer "take out" first and warn before giving more notice. In the contract (if you change it anyway) `giveNotice` could revert while a ripe amount is waiting, or unlock it in the same call.

### L2. Low: tokens sent by plain transfer are stuck for good

- Where: whole contract; there is no sweep, by design (header line 14 and 15).
- Scenario: a host sends 1,000,000 $TREMOR to the bond address with a wallet's "send" instead of `lock`. It is not credited to anyone and no function can return it. The invariant then holds as balance >= totals, never ==. A ledger that checks `balanceOf(bond) == totalBond + totalNotice` will alarm once anyone does this.
- Test: `note L2 ...` passes and shows it.
- Smallest fix: none in the contract (a sweep would need an owner). The desk must only ever call `lock`, the page should say "never send tokens to this address", and any solvency check should use >=.

### L3. Low: the constructor accepts any address that has code

- Where: line 50 (`token_.code.length == 0`).
- Scenario: the deploy script is given a wrong address. Since EIP-7702 an ordinary wallet that has delegated has 23 bytes of code (one $TREMOR holder already does: `0xbee46BCa...7C14`), so the check passes and a bond is created on a wallet, not a token. `lock` would then fail on `balanceOf`, so no tokens are at risk, but a useless contract gets published as "the bond".
- Smallest fix: in `keeper/bond-deploy.mjs`, before sending, read `name()`, `symbol()`, `decimals()` and `totalSupply()` from the token address and refuse unless they are "Tremor", "TREMOR", 18 and 1e27; check `NOTICE == 604800`. Optionally `_held()` in the constructor.

### L4. Low: the ledger must define "the week's close" by block, not by second, and replay events in log order

- Where: SPEC section 2 "Week", section 3 "bond at the week's close", "While the host's bond is under the setting ... credited nothing for races in that time".
- What I measured: Elysium produces about 8 blocks a second; 40 consecutive blocks had only 6 distinct timestamps. So several blocks carry the timestamp 23:59:59 and several carry 00:00:00, and a bond change and a race settlement can sit in the same block.
- Scenario: the ledger reads `bondOf` "at Sunday 23:59:59" from whichever block an RPC returns for that second; a host that changed its bond inside that second gets either answer. Or a race settles in the same block as the host's `giveNotice`, and the ledger counts it or not depending on how it was coded.
- Smallest fix: write the rule as "state after the last block whose timestamp is below Monday 00:00:00 UTC", and decide bond status for each race by (block number, log index) against the bond's events. Reconstruct bond history from `Locked`, `NoticeGiven`, `NoticeWithdrawn` and `Unlocked` (each carries enough to rebuild `bondOf` and `noticeOf`; `Unlocked` means notice goes to 0 and bond is unchanged), and cross check with `eth_call` at that block. The public RPC answered calls a day back; I could not confirm it keeps state older than that, so do not depend on historical `eth_call` alone.

### Notes (no action needed)

- N1. `once` guards `lock` and `unlock` but not `giveNotice` and `withdrawNotice`. That is fine: those two move no tokens, `lock` measures by balance difference which they cannot change, and `unlock` zeroes state before the transfer. $TREMOR has no callbacks anyway (no external call in its code).
- N2. With a token that charges extra on the sender, rebases down, or can blacklist, the totals could exceed the balance and the last holder out would be stuck. $TREMOR does none of these and has no owner. The bond is safe only with $TREMOR or an equally plain token; the deploy check in L3 makes sure of that.
- N3. `unlock` is allowed at exactly `freeAt` (line 97 uses `<`). Fine, but the page should say "free from" that time, not "after".
- N4. `uint64(block.timestamp) + NOTICE` cannot overflow before the year 584 billion; `secondsLeft` compares and subtracts in uint256. Sound.
- N5. A bond cannot be given to someone else (lock credits only `msg.sender`), so a sponsor cannot fund a host's bond. That matches the spec. $TREMOR supports `permit`; a `lockWithPermit` would save hosts one transaction but is not needed.
- N6. SPEC section 6, "the bond is borrowed for a moment": correct for flash loans (no tokens can leave in the same transaction or within 7 days). A 7 day borrow is still possible; see M1.

## The real token

Established (read only, public RPC and explorer, 2 Dec 2026):

- Address `0x5b601A07748cE9868dD46012EbC7F7ecFb640871` on chain 99901 has 2,551 bytes of code. The explorer has verified source: `src/Token.sol`, solc 0.8.30, `contract Token is ERC20` (solmate ERC20 with EIP-2612 permit). Its only change from solmate: `transfer` and `transferFrom` revert `InvalidRecipient()` when the recipient is `address(0)` or `0xdEaD`.
- Name "Tremor", symbol "TREMOR", 18 decimals, total supply 1,000,000,000e18, minted once in the constructor to `0xe0def422...a8ec` (a contract, the launchpad, now holding 0) at block 15055852 (2 Dec 2026 03:06 UTC). No mint or burn function after that.
- Not a proxy: EIP-1967 implementation, admin and beacon slots are empty; storage slots 0 to 2 are name, symbol and supply as solmate lays them out, and nothing else is set at slots 3 onward except mappings.
- The bytecode matches the source as far as I checked: its function selectors are exactly name, symbol, decimals, totalSupply, balanceOf, allowance, approve, transfer, transferFrom, nonces, permit, DOMAIN_SEPARATOR; it contains the `InvalidRecipient` selector and the `0xdead` constant; an opcode scan finds no CALL, DELEGATECALL, CALLCODE, CREATE or SELFDESTRUCT (the one STATICCALL is ecrecover for permit). So: no fee or tax, no transfer limits or cooldowns, no blacklist, no pause, no rebasing, no hooks or callbacks, no owner, no upgrade.
- Transfers return `true` (checked with `eth_call` from a real holder); TableBond's return-value handling accepts that.
- The review tests run TableBond against this exact runtime code (placed at the same address on the local chain); everything balances to the wei.

Not established:

- I did not recompile the verified source to a byte-for-byte match; the checks above make a hidden difference very unlikely but not impossible.
- Where $TREMOR trades and whether the launchpad's curve or pool takes a fee on buys and sells. That does not touch TableBond, but it does touch the burn price in C1.
- Whether the public RPC keeps historical state for more than about a day (L4).

## What I checked and found sound

- Accounting: `bondOf`, `noticeOf`, `totalBond`, `totalNotice` move together in every function; with $TREMOR the balance equals the totals exactly (more only if someone sends tokens by plain transfer, L2). Fee-on-transfer tokens are credited with what arrived and paid out from the contract's own balance, so they cannot make it insolvent.
- Reentrancy: `lock` and `unlock` share one guard; `unlock` clears state before the transfer; a calling-back token cannot unlock twice (existing test) and $TREMOR cannot call back at all.
- The notice clock: notice stops counting at once; nothing can come out before `freeAt`; more notice restarts the whole clock; `withdrawNotice` keeps the remaining clock, which cannot shorten anyone's wait because the only way back out of bond is new notice. A ripe notice can be put back into bond, but it then needs a full new notice to leave.
- Flash and same-block games: tokens cannot leave in the same transaction or within the notice, and a lock with notice in the same block never shows as bond at the end of that block (tested). Within a single transaction a bond can read high, which matters only to a future on-chain reader such as a purse contract; it must not pay on a value read in the same transaction as the caller's own `lock`.
- Griefing: every write acts on `msg.sender` only; no one can change another holder's bond, notice or clock, and `unlock` pays the caller only.
- Return values: a token that returns nothing, returns true, returns false or reverts is handled correctly in both directions (`balanceOf` failure also reverts).
- Constructor: zero address, no code, notice under 1 day or over 90 days refused (see L3 for what it cannot catch).
- No owner, no fee, no upgrade, no function that moves one holder's tokens to anyone else: confirmed by reading every function.
