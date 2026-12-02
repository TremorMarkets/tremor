# Tremor

A one minute pool game on 25 Hyperliquid markets, played in HYPE on Elysium (chain 99901).

Every clock minute the 25 markets race. A runner's reading is how far its price moved over the minute, open to
close, divided by its own usual one minute move. Players back runners before the race starts. Of the runners that
somebody backed, the one with the highest reading wins.

Site: https://tremor.markets. Docs: https://tremor.markets/docs. Risks: https://tremor.markets/risk.

## What is deployed

| Contract | Address on Elysium | Source |
|---|---|---|
| Game (`Grid`) | `0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d` | `contracts/contracts/Grid.sol` |
| Burn fund (`BurnFund`), the one the game pays today | `0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B` | `contracts/contracts/BurnFund.sol` |
| Bond for tables (`TableBond`) | `0x7Ae96cC23EbD5a6eC0AaDaeC393380A38945c1dc` | `contracts/contracts/TableBond.sol` |
| Replacement burn fund (`BurnFundV2`) | `0xfc75B490E000121D7e92BbdA75210B6fdf78f76D` | `contracts/contracts/next/BurnFundV2.sol` |
| Its sink (`BurnSink`) | `0x8F71186a9AEB566bFc6dCc5026D3C1a82d09C07f` | `contracts/contracts/next/BurnSink.sol` |
| Its buy route (`V4BuyRoute`) | `0xeB6E3cDE599058DBDBa0759523174630bdB28695` | `contracts/contracts/next/V4BuyRoute.sol` |

All are verified on Kinetiq's Elysium explorer
(https://elysium.kinetiq.xyz/address/0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d). Constructor arguments are in
`deploy-99901.json`, `bond-99901.json` and `burn-v2-99901.json`, which record the deployments as they were made.

The token is $TREMOR, `0x5b601A07748cE9868dD46012EbC7F7ecFb640871`. The first burn fund cannot burn it: the token
refuses a transfer to the dead address that fund burns to. The replacement fund burns to a sink, a contract with no
functions that nothing can be moved out of. The token was named on the replacement on 2 Dec 2026, its first buy can
come from 4 Dec 2026, and nothing has been burned yet. The game's fee is still paid to the first fund and moves to
the replacement only after it has burned once. Burned means locked in the sink: the token's total supply figure does
not fall.

Tables: a host locks $TREMOR in `TableBond` (7 days of notice to take it out, no owner, no upgrade) and is paid a
share of the fees its players generate. The rules are in the Docs, under Tables.

Since deployment (all visible on chain): the owner of both contracts is now a separate wallet from the keeper
(`0x5F0fB5ef98f53Dae10031Ce2A0f77c49e7B2acCa`), and the pool cap of 5 HYPE was removed. Neither contract can
be upgraded. `TokenLock.sol` is a simple time lock for one token and one beneficiary; it is here for review and is
not deployed by this repository.

## How a race pays

Stakes are matched. With `ws` staked on the winner, every other runner loses at most `ws` and gets the rest of its
stake back. The winner's backers share what was taken, less a fee (10% of what they take at launch, never more
than 15%). One wallet alone in a race is refunded in full. The whole fee is paid to the burn fund, which can only
buy one token named once by the owner and send it to a dead address.

## What the owner and the keeper can do

Read `contracts/contracts/Grid.sol` and the Risk page before putting money in. In short:

- The **keeper** posts the Hyperliquid prices that settle each race and the card of usual moves. A dishonest keeper
  could post wrong prices or cancel a race it has seen the result of. Anyone can check a settled race against
  Hyperliquid's own candles; the site does this in the browser.
- The **owner** can pause entries, set a pool cap, change the fee up to 15% for future races, send future fees to
  another address, and replace the keeper after one day of notice. The owner cannot take stakes that are in a race.
- The owner names the burn fund's token and swap route, and through that route could take what the burn fund holds.

## Reviews, and what they did not cover

`reviews/` holds two internal reviews of the contracts, written on 1 Dec 2026, with their findings left in. There
has been **no outside audit**. The final review judged the game fit to hold a pool capped at 5 HYPE a round. The
cap was later removed by the owner, so that judgement does not cover the game as it runs today.

The bond contract and the replacement burn fund each had one internal review on 2 Dec 2026
(`reviews/review-bond.md`, `reviews/review-burn-v2.md`), again with no outside audit. `reviews/burn-v2-plan.md` is
the plan for moving the game's fee to the replacement fund, with what could not be proven.

`contracts/test/ReviewV2.test.js` contains five tests that fail on purpose. Each one states a finding from the
reviews that is still open or disputed. They are kept failing so the list cannot be forgotten.

## Run the tests

```
cd contracts
npm install
npx hardhat test
```

Expect 180 passing and 5 failing (the five described above). The full run takes several minutes.

The bond, the replacement burn fund and the tables ledger have their own folder:

```
npx hardhat test test-next/TableBond.test.js test-next/BurnV2.test.js test-next/Ledger.test.js
FORK=1 npx hardhat test test-next/BurnV2.fork.test.js test-next/BurnV2.review.test.js
```

Expect 65 passing for the first line. The second runs against a local copy of the real chain's state and expects
19 passing. `test-next/TableBond.review.test.js` has one test that fails on purpose: it shows that the first burn
fund cannot burn the token.

## The usual move, and why it changed

The usual move of a market is a weighted average of its one minute moves over the last 24 hours. A minute's
weight halves for every 15 minutes of age. The result is kept between 0.3 and 3 times the plain average of the
day. A new card is posted every five minutes. The code is `handicapRecent` in `keeper/hl.mjs`.

Until 1 Dec 2026 it was the plain 24 hour average, posted hourly. On a replay of 3,479 real minutes, backing the
market that had moved most lately beat a blind pick in 67 races of 100 under the old rule and 59 under the new
one. It is fairer, not level: what a market did in the last few minutes still says something about the next one,
and no figure posted in advance can remove that.

## What is in this repository

| Folder | What |
|---|---|
| `contracts/` | The contracts, their test helpers and tests |
| `keeper/` | The program that posts prices and cards (`keeper.mjs`, `history.mjs`, `hl.mjs`), its supervisor, the owner console (`admin.mjs`) and the deploy scripts |
| `site/` | The site's source, including the small server functions in `site/api/`. The live site may be a few changes ahead of this copy |
| `wallet/` | The source of the wallet sign in window (`site/vendor/tremor-wallet.js` is built from it) |
| `db/` | The shape of the tables database |
| `reviews/` | The internal contract reviews, and the plan for the burn fund switch |

Not here: keys and settings files, logs, and the code of the house wallet. The house wallet is disclosed on the
site, under Docs and Risk.

## Risk

This is a game for real money. You can lose everything you stake. The contracts are new, have had no outside
audit and have no pool cap. Nothing here is advice.
