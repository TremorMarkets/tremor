# Security

The contracts in this repository hold real money on Elysium. They have had two internal reviews, which are in
`reviews/` with their findings left in, and no outside audit.

## Reporting a problem

If you find a way to take, lock or misdirect funds, or to make the game settle a race wrongly, please report it
privately first:

- Use **Report a vulnerability** under this repository's Security tab, or
- Send a direct message to [@TremorMarkets](https://x.com/TremorMarkets) on X.

Please include the contract or file, what an attacker would do step by step, and what they would gain. A test or a
transaction on a local fork helps a great deal.

What to expect: an answer as soon as the report is read, an honest assessment, and credit in the change log if you
want it. No bug bounty is offered at present.

## In scope

- `contracts/contracts/Grid.sol`, `BurnFund.sol` and `TokenLock.sol`
- The deployed game `0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d` and burn fund
  `0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B` on Elysium (chain 99901)
- The keeper code in `keeper/` and the server functions in `site/api/`

## Already known

The powers of the owner and the keeper are described in the README and on https://tremor.markets/risk. The open
findings from the internal reviews are in `reviews/`, and five tests in `contracts/test/ReviewV2.test.js` fail on
purpose to keep them visible. Reports that restate these are still welcome if they show a new consequence.
