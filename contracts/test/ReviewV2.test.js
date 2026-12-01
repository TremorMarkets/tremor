// The findings of the independent security review of Grid v2 and BurnFund (design/research/contracts-v2/review.md),
// each kept as a test. The attacks were written by the reviewer. The fixes came after.
//
// Part 1, "findings". Every test name starts with what became of the finding:
//   closed:    the attack is replayed as the reviewer wrote it and no longer works. These pass.
//   disputed:  the reviewer's test is kept as written and still fails. The line it asks for is one the contract
//              should not draw, and the harm it describes is gone. A "counter to" test right after it shows that
//              with exact numbers. The counter tests pass.
//   open:      the finding is right and no change to the contract can close it. The reviewer's test is kept as
//              written and still fails, so nobody reads the finding as fixed. A "what holds instead" test after
//              it pins what the contract does guarantee. Those pass.
//   So this file ends with 5 failing tests on purpose: G4a, B1b, B2 (open) and G4b, G6 (disputed).
// Part 2, "sound": things the reviewer attacked and that held. These pass. S1 and S3 pin the settle rule and were
//   brought in line with the rule as it is now.
//
// Run: npx hardhat test test/ReviewV2.test.js
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, MIN, jackpotHash, sum, prices, candle, withHash, setup } = require("./shared");

const DEAD = "0x000000000000000000000000000000000000dEaD";
const DAY = 86400n;
const T = (n) => ethers.parseEther(String(n)); // token units, 18 decimals
const f = (v) => ethers.formatEther(v);
const bal = (addr) => ethers.provider.getBalance(addr);
const deploy = async (name, ...args) => (await ethers.getContractFactory(name)).deploy(...args);
const say = (s) => console.log("        " + s);

// Used by the tests that are still open or disputed, exactly as the reviewer wrote it. A finding is open while its
// property is broken. In that case the numbers behind it must be exactly the ones worked out in the comments, and
// then the test fails on the property.
async function verdict(holds, message, numbersWhileOpen) {
  if (!holds && numbersWhileOpen) await numbersWhileOpen();
  expect(holds, message).to.equal(true);
}

// A candle in which the squares finish in the order given: the first scores best.
function ranked(order) {
  const moves = {};
  order.forEach((t, k) => { moves[t] = 100 - k; });
  return candle(moves);
}

// One stake on square 3, then a second wallet on the other 24 squares, played 25 times: once for each place
// square 3 can finish in. `between` runs after the second wallet's entry. Returns what each side staked and got.
async function coverPlay(x, first, second, each, firstStake, between) {
  const { grid } = x;
  const others = ALL.filter((t) => t !== 3);
  const out = { late: 0n, lateIn: 0n, real: 0n, realIn: 0n, fees: 0n };
  for (let place = 1; place <= 25; place++) {
    const r = await x.freshRound();
    await x.enter(first, r, [3], [firstStake]);
    await between(r, others, "before");
    await x.enter(second, r, others, others.map(() => each));
    await between(r, others, "after");
    await x.toSettle(r);
    const order = others.slice();
    order.splice(place - 1, 0, 3);
    await x.settle(r, ranked(order));
    out.late += await grid.owed(second.address, [r]); out.lateIn += 24n * each;
    out.real += await grid.owed(first.address, [r]); out.realIn += firstStake;
    out.fees += (await grid.rounds(r)).fee;
  }
  return out;
}

describe("Review v2, part 1: findings", function () {
  this.timeout(600000);

  // ---------------------------------------------------------------- Grid
  describe("Grid", () => {
    it("closed: G1 jackpot: a minimum stake on a square nobody else backed should not collect a jackpot paid for by other players", async () => {
      const x = await setup({ jackpot: true }); // terms as shipped: 1 in 1000, 200 x the round's fee, 20% of the fee
      const { grid, a, b, c, d } = x;
      await grid.connect(c).seedJackpot({ value: E(100) }); // stands for what earlier rounds paid in
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(2.45)]);
      await x.enter(b, r, [1], [E(2.449)]);
      await x.lastSecond(r);
      await x.enter(d, r, [5], [MIN]); // 0.001 HYPE in the last open second, on an empty square
      await x.toSettle(r);
      // An honest candle whose hash happens to hit. Square 5 moved most.
      await x.settle(r, withHash(r, candle({ 5: 60, 0: 30, 1: 10 }), 1000, true));
      const R = await grid.rounds(r);
      const got = await grid.owed(d.address, [r]);
      say("G1: stake " + f(MIN) + " HYPE, collected " + f(got) + " HYPE");
      const stakeOnWinner = (await grid.tilesOf(r))[5];
      expect(R.jackpotPaid <= stakeOnWinner * R.jackpotMult, "a hit pays no more than jackpotMult times the stake on the winning square").to.equal(true);
      // Square 5 takes 0.001 from each of the two other squares. The fee is a tenth of that 0.002, and it is the
      // winner who pays it. The hit is 200 x that fee, 0.04: sized by the winner's own fee, not by anyone else's.
      expect([R.winner, R.fee, R.jackpotPaid]).to.deep.equal([5n, E(0.0002), E(0.04)]);
      expect(got).to.equal(E(0.0428)); // 0.001 back, 0.0018 won, 0.04 from the jackpot
      // The other two have everything back but the 0.001 each that the small stake was matched against.
      expect([await grid.owed(a.address, [r]), await grid.owed(b.address, [r])]).to.deep.equal([E(2.449), E(2.448)]);
      // Before the fix: fee 0.4899 charged on the other two, hit 97.98, collected 98.006.
    });

    it("closed: G1, the limit itself: with a full board against it a hit stops at jackpotMult times the stake on the winning square", async () => {
      const x = await setup({ jackpot: true });
      const { grid, a, b, c, d } = x;
      await grid.connect(c).seedJackpot({ value: E(100) });
      const r = await x.freshRound();
      await x.enter(a, r, ALL.slice(0, 12), ALL.slice(0, 12).map(() => E(0.1)));
      await x.enter(b, r, ALL.slice(12, 24), ALL.slice(12, 24).map(() => E(0.1)));
      await x.enter(d, r, [24], [MIN]);
      await x.toSettle(r);
      await x.settle(r, withHash(r, candle({ 24: 60, 0: 30 }), 1000, true, 23)); // the nudged market is one of the losers
      const R = await grid.rounds(r);
      // Square 24 takes 0.001 from each of 24 squares: 0.024. Fee 0.0024. 200 x the fee would be 0.48.
      // 200 x the winning stake is 0.2, and that is what is paid.
      expect([R.winner, R.fee, R.jackpotPaid]).to.deep.equal([24n, E(0.0024), E(0.2)]);
      expect(R.jackpotPaid).to.equal((await grid.tilesOf(r))[24] * R.jackpotMult);
      expect(await grid.owed(d.address, [r])).to.equal(E(0.2226)); // 0.001 back, 0.0216 won, 0.2 from the jackpot
      expect(await grid.jackpot()).to.equal(E(100) + E(0.00048) - E(0.2));
    });

    it("closed: G2 last look: a wallet that enters in the last open second should not expect to profit from a stake placed earlier", async () => {
      const x = await setup();
      const { a, d } = x;
      // One player puts 2 HYPE on square 3. In the last open second a second wallet puts 0.072 on each of the
      // other 24 squares: 25 x 0.072 = 1.8, which was all that was left of the 2 HYPE after the fee under the old rule.
      // The round is played 25 times, once for each place square 3 can finish in.
      const o = await coverPlay(x, a, d, E(0.072), E(2), async (r, others, when) => { if (when === "before") await x.lastSecond(r); });
      say("G2: late wallet staked " + f(o.lateIn) + ", got " + f(o.late) + " (" + f((o.late - o.lateIn) / 25n) + " a round). First player staked " + f(o.realIn) + ", got " + f(o.real));
      expect(o.late <= o.lateIn, "over the 25 equally likely finishing orders the late wallet does not come out ahead").to.equal(true);
      // Place 1: square 3 wins, takes 0.072 from each of the 24 squares (1.728), pays 0.1728 of fee, is paid 3.5552.
      // Places 2 to 25: the late wallet's best square takes 0.072 from square 3 and 0.072 from each of its own 23
      // other squares (1.728), pays 0.1728 of fee and is paid 0.072 + 1.5552 = 1.6272. Its other squares get
      // nothing. Square 3 has 1.928 back. So each time it wins the late wallet is up 0.072 from the first player
      // and down 0.1728 in fee, and the one time it loses it is down the whole 1.728.
      expect([o.late, o.lateIn]).to.deep.equal([E(39.0528), E(43.2)]);   // down 4.1472
      expect([o.real, o.realIn]).to.deep.equal([E(49.8272), E(50)]);     // down 0.1728: the fee on the one round it won
      expect(o.fees).to.equal(E(4.32));
      expect(o.late + o.real + o.fees).to.equal(o.lateIn + o.realIn);
      // Before the fix: late wallet 79.2072 on 43.2 staked, first player 5.0456 of 50, fees 8.9472.
    });

    it("closed: G3 fee: the fee should be a share of what changed hands, not of a stake that goes back to its own square", async () => {
      const x = await setup();
      const { grid, a, d } = x;
      const r = await x.freshRound();
      await x.enter(a, r, [5], [E(2)]);   // alone, this round would be refunded with no fee
      await x.lastSecond(r);
      await x.enter(d, r, [4], [MIN]);    // 0.001 from a second wallet, for instance the one that receives the fees
      await x.toSettle(r);
      await x.settle(r, candle({ 4: 50, 5: 20 }));
      const R = await grid.rounds(r);
      const pays = await grid.paysOf(r);
      const tiles = await grid.tilesOf(r);
      // What really changed hands: what each square was paid above its own stake.
      let moved = 0n;
      for (const t of ALL) if (pays[t] > tiles[t]) moved += pays[t] - tiles[t];
      const back = await grid.owed(a.address, [r]);
      const toTreasury = await grid.treasuryOwed();
      say("G3: " + f(moved) + " HYPE changed hands, the fee was " + f(R.fee) + " HYPE. The first player gets " + f(back) + " of 2 back");
      expect(R.fee * (10000n - R.feeBps) <= moved * R.feeBps, "the fee is at most feeBps of what was won from others").to.equal(true);
      expect(moved).to.equal(E(0.0009));        // the 0.001 the late square took, less the fee on it
      expect(R.fee).to.equal(E(0.0001));        // a tenth of the 0.001, not of the 2 HYPE
      expect(back).to.equal(E(1.999));
      expect(toTreasury).to.equal(E(0.00008));  // what adding dust to a lone player's round now earns the fee receiver
      // Before the fix: fee 0.2, treasury up 0.16, the first player got 1.775.
    });

    it("open: G4a pot limit: one wallet should not be able to close every round to everyone else at no cost", async () => {
      const x = await setup();
      const { grid, a, b, d } = x;
      const rs = [];
      let staked = 0n, refused = 0;
      for (let k = 0; k < 3; k++) {
        const r = await x.freshRound();
        await x.enter(d, r, [0], [E(5)]); // first transaction of the round fills the pot limit
        staked += E(5);
        for (const who of [a, b]) {
          await expect(x.enter(who, r, [1], [MIN])).to.be.revertedWithCustomError(grid, "PotFull");
          refused++;
        }
        rs.push(r);
      }
      await x.toSettle(rs[2]);
      for (const r of rs) await expect(x.settle(r, prices(1))).to.emit(grid, "Voided").withArgs(r, 3); // alone: refunded, no fee
      const before = await x.balance();
      await grid.connect(d).claim(rs);
      const back = before - (await x.balance());
      expect(back).to.equal(staked);
      expect((await grid.treasuryOwed()) + (await grid.jackpot())).to.equal(0);
      say("G4a: 3 rounds closed, " + refused + " entries refused, cost to the wallet " + f(staked - back) + " HYPE plus gas");
      expect(staked - back > 0n, "closing a round to everyone else costs the wallet something").to.equal(true);
    });

    it("what holds instead of G4a: the owner opens the round again with one call that acts at once, in the same round", async () => {
      const x = await setup();
      const { grid, owner, a, b, d } = x;
      const r = await x.freshRound();
      await x.enter(d, r, [0], [E(5)]);
      await expect(x.enter(a, r, [1], [MIN])).to.be.revertedWithCustomError(grid, "PotFull");
      await grid.connect(owner).setMaxPot(E(50)); // or 0 for no limit at all
      await x.enter(a, r, [1], [E(1)]);            // the same round, the next transaction
      await x.enter(b, r, [0], [E(1)]);
      await x.toSettle(r);
      await x.settle(r, prices(1));
      // Square 1 (1 on it) takes 1 from square 0 (6 on it). Square 0 has 5 back, shared 5 to 1 between d and b.
      expect(await grid.owed(a.address, [r])).to.equal(E(1.9));
      expect(await grid.owed(d.address, [r])).to.equal((E(5) * E(5)) / E(6));
    });

    it("disputed: G4b pot limit: a player already in the round should be able to add to it while it is open", async () => {
      const x = await setup();
      const { grid, a, d } = x;
      const others = ALL.filter((t) => t !== 3);
      const r = await x.freshRound();
      await x.enter(a, r, [3], [E(2)]);
      // Seconds later, with most of the minute still to run, a second wallet covers the other 24 squares and
      // sizes the entry to land the pot exactly on the limit.
      await x.enter(d, r, others, others.map(() => E(0.125)));
      expect((await grid.rounds(r)).total).to.equal(await grid.maxPot());
      let refusedWith = "";
      try { await x.enter(a, r, [4], [MIN]); } catch (err) { refusedWith = String(err.message); }
      say("G4b: the first player's attempt to back a second square: " + (refusedWith.includes("PotFull") ? "refused, PotFull" : "accepted"));
      expect(refusedWith, "the first player can still back other squares").to.equal("");
    });

    it("counter to G4b: the wallet that lands the pot on the limit behind a stake loses by it, and the stake it shut in is down only its own fee", async () => {
      // The reviewer filed G4b as part of G2: shut the first player in, then take the stake. A limit on the pot
      // has to refuse everyone once the pot is full, the first player included, or it is not a limit. What was
      // wrong was what being shut in cost. Played over the 25 finishing orders, with the pot full every time:
      const x = await setup();
      const { grid, a, d } = x;
      let full = 0;
      const o = await coverPlay(x, a, d, E(0.125), E(2), async (r, others, when) => {
        if (when !== "after") return;
        expect((await grid.rounds(r)).total).to.equal(await grid.maxPot());
        await expect(x.enter(a, r, [4], [MIN])).to.be.revertedWithCustomError(grid, "PotFull");
        full++;
      });
      expect(full).to.equal(25);
      // Place 1: square 3 takes 0.125 from each of 24 squares (3), pays 0.3 of fee, is paid 4.7.
      // Places 2 to 25: the second wallet's best square takes 0.125 from square 3 and from each of its own 23
      // others (3), pays 0.3 of fee and is paid 0.125 + 2.7. Square 3 has 1.875 back.
      expect([o.late, o.lateIn]).to.deep.equal([E(67.8), E(75)]);  // down 7.2: 0.3 of fee in each of the 24 rounds it won
      expect([o.real, o.realIn]).to.deep.equal([E(49.7), E(50)]);  // down 0.3: the fee on the one round it won
      expect(o.fees).to.equal(E(7.5));
    });

    it("closed: G5 terms: a round should be played under the settings on show when a player enters it", async () => {
      const x = await setup();
      const { grid, owner, a, d } = x;
      const others = ALL.filter((t) => t !== 3);
      const r = await x.freshRound();
      // The attack, in three transactions at the top of the minute: raise the cap to 10000, enter dust from a second
      // wallet (the first entry fixes the round's terms), put the cap back to 25. The cap is no longer a setting:
      // what a square can take follows from the rule, and no function changes it.
      expect(grid.interface.fragments.some((fr) => fr.type === "function" && fr.name === "setWinMult"), "there is no setWinMult").to.equal(false);
      let raised = true;
      try { await owner.sendTransaction({ to: grid.target, data: "0x" + ethers.id("setWinMult(uint16)").slice(2, 10) + (10000).toString(16).padStart(64, "0") }); } catch (err) { raised = false; }
      expect(raised, "a raw call to the old setter is refused").to.equal(false);
      await x.enter(d, r, others, others.map(() => MIN));
      const shown = await grid.winMult();        // what winMult() answers from here on
      expect(shown).to.equal(24);
      await x.enter(a, r, [3], [E(2)]);
      await x.toSettle(r);
      const order = others.slice();
      order.splice(1, 0, 3); // square 3 finishes second
      await x.settle(r, ranked(order));
      const got = await grid.owed(a.address, [r]);
      const dustGot = await grid.owed(d.address, [r]);
      say("G5: the player was paid " + f(got) + " HYPE, the dust wallet " + f(dustGot) + " on 0.024 staked");
      const roundMult = (await grid.rounds(r)).winMult;
      expect(roundMult === shown, "the round is played under the multiple that winMult() showed the player").to.equal(true);
      // Total 2.024. The best dust square takes 0.001 from each of the other 24 squares, 23 of them its own wallet's:
      // 0.024. Fee 0.0024. It is paid 0.001 + 0.0216. The player has 1.999 back.
      expect(got).to.equal(E(1.999));
      expect(dustGot).to.equal(E(0.0226)); // on 0.024 staked: 0.001 won from the player, 0.0024 paid in fee
      // Before the fix: the round ran at 10000 x while winMult() read 25, the player got 0 and the dust wallet 1.8217.
    });

    it("disputed: G6 pause: the owner should not be able to make its own entry the last one of a round", async () => {
      const x = await setup();
      const { grid, owner, a, b, d } = x;
      const others = ALL.filter((t) => t !== 3);
      const r = await x.freshRound();
      await x.enter(a, r, [3], [E(2)]);
      // Ten seconds in, the owner's second wallet takes the other side (the play of G2) and the owner pauses.
      await x.enter(d, r, others, others.map(() => E(0.072)));
      await grid.connect(owner).setPaused(true);
      let refused = 0;
      for (const who of [a, b]) { try { await x.enter(who, r, [4], [E(1)]); } catch (err) { refused++; } }
      await x.roundAt(r + 1n);
      await grid.connect(owner).setPaused(false); // open again for the next minute
      say("G6: entries refused for the rest of the minute after the owner's own: " + refused + " of 2");
      expect(refused, "a round that is open stays open to everyone until the cutoff").to.equal(0);
    });

    it("counter to G6: the owner can still pause behind its own entry, and over the 25 finishing orders it loses by having entered", async () => {
      // The reviewer's words: "This is G2 with no competition." Pause has to act at once: it is the brake for a day
      // when something is wrong, and a brake that waits for the end of the minute is not one. The same goes for
      // lowering the pot limit and raising the minimum stake. What made the last entry worth having was the settle
      // rule. With that closed, being last is worth nothing:
      const x = await setup();
      const { grid, owner, a, b, d } = x;
      let refused = 0;
      const o = await coverPlay(x, a, d, E(0.072), E(2), async (r, others, when) => {
        if (when !== "after") return;
        await grid.connect(owner).setPaused(true);
        for (const who of [a, b]) { try { await x.enter(who, r, [4], [E(1)]); } catch (err) { refused++; } }
        await grid.connect(owner).setPaused(false); // a pause leaves the round as it stood; unpaused here so the next one can be entered
      });
      expect(refused).to.equal(50); // every entry behind the owner's was refused, in all 25 rounds
      // The same numbers as G2: the owner's wallet is down 4.1472 on 43.2 staked, the player down 0.1728 on 50.
      expect(o.late <= o.lateIn, "the owner's wallet does not come out ahead").to.equal(true);
      expect([o.late, o.lateIn]).to.deep.equal([E(39.0528), E(43.2)]);
      expect([o.real, o.realIn]).to.deep.equal([E(49.8272), E(50)]);
    });

    it("closed: G7 keeper: a proposed keeper should not be able to take over long after the day of notice has passed", async () => {
      const x = await setup();
      const { grid, owner, d } = x;
      await grid.connect(owner).proposeKeeper(d.address);
      await time.increase(30n * DAY); // the proposal is a month old and long forgotten
      let took = true;
      try { await grid.connect(d).acceptKeeper(); } catch (err) { took = false; }
      say("G7: keeper changed in one transaction, 30 days after the proposal: " + took);
      expect(took, "a stale proposal has lapsed").to.equal(false);
      await expect(grid.connect(d).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooLate");
      expect(await grid.keeper()).to.equal(x.keeper.address);
    });

    it("closed: G8 cards: the card a round was announced with for its last minute before opening should be the card it is played under", async () => {
      const x = await setup();
      const { grid, g, keeper, a } = x;
      const name = (bytes) => ethers.decodeBytes32String(bytes);
      const r = await x.freshRound();
      await grid.connect(keeper).setCard(r + 2n, [...COINS].reverse(), CAPS); // announced: from round r+2, square 3 is market M21
      await x.roundAt(r + 1n);
      expect(name((await grid.cardFor(r + 2n)).coins[3])).to.equal("M21");     // what the chain says all through minute r+1
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n - 1n);               // the last second before round r+2 opens
      await grid.connect(keeper).setCard(r + 3n, [...COINS].reverse(), CAPS);  // a retry or a correction replaces the queued card
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n);
      await x.enter(a, r + 2n, [3], [E(1)]);                                   // a pick made on screen as "M21"
      const played = name((await grid.cardFor(r + 2n)).coins[3]);
      say("G8: square 3 of the round was announced as M21 and is played as " + played);
      expect(played, "square 3 is the market it was announced as").to.equal("M21");
    });
  });

  // ---------------------------------------------------------------- BurnFund
  describe("BurnFund", () => {
    let owner, payee, op, a, b, c, fund, deadline;

    beforeEach(async () => {
      [owner, payee, op, a, b, c] = await ethers.getSigners();
      deadline = BigInt(await time.latest()) + 30n * DAY;
      fund = await deploy("BurnFund", payee.address, 5000, deadline);
    });
    const send = (from, value) => from.sendTransaction({ to: fund.target, value });

    it("closed: B1 owner: the part set aside should not leave through a route the owner named a moment ago", async () => {
      await send(a, E(2)); // 1 set aside, 1 for the payee
      const token = await deploy("MockToken");
      const route = await deploy("MockSwapper", 1n); // the owner's own: keeps the HYPE, hands out one token unit per HYPE
      const named = await fund.setToken(token.target, route.target);
      try { await fund.buyAndBurn(E(1), 1); } catch (err) { /* refused, as it should be */ }
      say("B1: reserve after setToken and one buyAndBurn: " + f(await fund.burnReserve()) + " HYPE, the route holds " + f(await bal(route.target)));
      expect(await fund.burnReserve(), "the first route waits two days like every later one").to.equal(E(1));
      // To the second: refused until two days after the route was named.
      const from = await fund.buyFrom();
      expect(from).to.equal(BigInt((await ethers.provider.getBlock(named.blockNumber)).timestamp) + 2n * DAY);
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.setNextBlockTimestamp(from - 1n);
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      expect(await bal(route.target)).to.equal(0);
      // What the fix gives is two days of notice, on chain, from the TokenSet event. It does not make the owner's
      // choice of route safe. Said plainly: after the notice this route, which keeps the HYPE, can be used.
      await time.setNextBlockTimestamp(from);
      await fund.buyAndBurn(E(1), 1);
      expect(await bal(route.target), "after the two days the owner's route is the owner's route: see B1b").to.equal(E(1));
    });

    it("open: B1b owner: changing where the HYPE goes should always take the two days", async () => {
      await send(a, E(2));
      const token = await deploy("MockToken");
      const honest = await deploy("MockSwapper", T(1000));
      const thief = await deploy("MockSwapper", 10n); // keeps the HYPE, hands out ten token units per HYPE
      const route = await deploy("ForwardingRoute", honest.target); // looks like a route, passes swaps on
      await fund.setToken(token.target, route.target);
      await time.increase(3n * DAY);
      await fund.buyAndBurn(E(0.1), T(100)); // works as promised for as long as the owner likes
      await route.setTarget(thief.target);   // one transaction on the route itself: no proposeSwapper, no event from the fund
      await fund.buyAndBurn(E(0.9), 1);
      say("B1b: after the route was re-pointed, " + f(await bal(thief.target)) + " HYPE of reserve went to the new target for " + ((await token.balanceOf(DEAD)) - T(100)) + " token units");
      expect(await bal(thief.target), "no HYPE reaches a target that was not announced two days ahead").to.equal(0);
    });

    it("what holds instead of B1b: a route that hides a switch is the owner's doing alone, the hot key cannot use it under the floor, and the payee's part is out of reach", async () => {
      await send(a, E(2));
      const token = await deploy("MockToken");
      const honest = await deploy("MockSwapper", T(1000));
      const thief = await deploy("MockSwapper", 10n);
      const route = await deploy("ForwardingRoute", honest.target);
      await fund.setToken(token.target, route.target);
      await fund.setOperator(op.address);
      await fund.setFloor(T(900)); // the owner's guard on the price: 900 tokens per HYPE, a tenth under the market
      await time.increase(3n * DAY);
      await route.setTarget(thief.target);
      // The same buy by the operator, or by anyone holding only the hot key: refused, the price is under the floor.
      await expect(fund.connect(op).buyAndBurn(E(0.9), 1)).to.be.revertedWithCustomError(fund, "BadInput");
      // And asking for what the floor demands, the thief's ten token units per HYPE fall short: the whole buy reverts.
      await expect(fund.connect(op).buyAndBurn(E(0.9), T(810))).to.be.revertedWithCustomError(fund, "SwapShort");
      expect([await fund.burnReserve(), await fund.payeeOwed(), await bal(thief.target)]).to.deep.equal([E(1), E(1), 0n]);
      // Only the owner can lower the floor, and the owner chose the route. That is the trust the fund's header names.
    });

    it("open: B2 owner: with no token named, the part set aside should only ever reach the Grid's jackpot", async () => {
      const sink = await deploy("SinkGrid"); // deployed by the owner: has a seedJackpot function, is not the Grid
      await fund.setGrid(sink.target);
      await send(a, E(2));
      await time.increaseTo(deadline);
      const before = await bal(owner.address);
      await fund.connect(c).returnToPlayers(); // anyone calls it
      const gain = (await bal(owner.address)) - before;
      say("B2: returnToPlayers sent " + f(gain) + " HYPE to the owner");
      expect(gain, "the owner receives nothing from returnToPlayers").to.equal(0);
    });

    it("what holds instead of B2: the Grid is named once, in public, and with the real Grid named the whole reserve lands in its jackpot", async () => {
      const keeper = c;
      const grid = await deploy("Grid", keeper.address, fund.target, COINS, CAPS);
      await expect(fund.setGrid(grid.target)).to.emit(fund, "Setting").withArgs("grid", BigInt(grid.target));
      expect(await fund.grid()).to.equal(grid.target);                 // anyone can read it from the first block on
      const sink = await deploy("SinkGrid");
      await expect(fund.setGrid(sink.target)).to.be.revertedWithCustomError(fund, "AlreadySet"); // and it never changes
      await send(a, E(2));
      await time.increaseTo(deadline);
      const before = await bal(owner.address);
      await expect(fund.connect(c).returnToPlayers()).to.changeEtherBalances([fund, grid], [-E(1), E(1)]);
      expect(await grid.jackpot()).to.equal(E(1));
      expect((await bal(owner.address)) - before).to.equal(0);
    });

    it("closed: B3 operator: the key that times the buys should not be able to keep most of a buy for itself", async () => {
      const token = await deploy("MockToken");
      const pool = await (await ethers.getContractFactory("PoolSwapper")).deploy(token.target, { value: E(10) });
      await token.mint(pool.target, T(10000)); // a market of 10 HYPE against 10,000 tokens
      await send(a, E(10));                    // 5 set aside
      await fund.setToken(token.target, pool.target);
      await fund.setOperator(op.address);
      await time.increase(3n * DAY);
      const fair = (T(10000) * 5n) / 15n;      // what 5 HYPE buys on that market: 3,333 tokens, 666 per HYPE
      const before = await bal(op.address);
      // With no floor set the operator cannot buy at all.
      await expect(fund.connect(op).buyAndBurn(E(5), 1)).to.be.revertedWithCustomError(fund, "NotAllowed");
      // The owner's cold key sets the floor a tenth under what this buy fetches on the market: 600 tokens per HYPE.
      await fund.setFloor(T(600));
      // The attack as the reviewer wrote it.
      await pool.connect(op).swap(token.target, 1, { value: E(90) }); // 1. buy first, pushing the price up
      await expect(fund.connect(op).buyAndBurn(E(5), 1)).to.be.revertedWithCustomError(fund, "BadInput"); // 2. minOut 1 is under the floor
      await expect(fund.connect(op).buyAndBurn(E(5), T(3000))).to.be.revertedWith("slippage");            //    and at the floor the pushed price cannot deliver
      const bag = await token.balanceOf(op.address);
      await token.connect(op).approve(pool.target, bag);
      await pool.connect(op).sell(bag);                               // 3. sell: only its own tokens back, at its own price
      const profit = (await bal(op.address)) - before;                // net of gas
      expect(profit <= 0n, "the operator is not ahead").to.equal(true);
      expect(await fund.burnReserve()).to.equal(E(5));                // nothing was spent
      // The market is back where it was. An honest buy by the same key goes through and burns what a fair buy gets.
      await fund.connect(op).buyAndBurn(E(5), T(3300));
      const burned = await token.balanceOf(DEAD);
      say("B3: with the price pushed the buy is refused. The honest buy burned " + f(burned) + " tokens (a fair buy: " + f(fair) + "). The operator's result over the attempt: " + f(profit) + " HYPE");
      expect(burned * 2n >= fair, "the fund gets at least half of what a fair buy would").to.equal(true);
      expect(burned).to.equal(fair);
      // What is left to the hot key is the gap between the floor and the market: a buy can be pushed down to the
      // floor and no further. Here that is 3,000 tokens for the 5 HYPE where a fair buy gets 3,333.
      // Before the fix: the fund spent 5 HYPE, burned 47.6 tokens, and the operator kept 4.95 HYPE.
    });

    it("closed: B3, the gap that is left: pushed exactly to the floor, the fund still gets nine tenths of a fair buy", async () => {
      const token = await deploy("MockToken");
      const pool = await (await ethers.getContractFactory("PoolSwapper")).deploy(token.target, { value: E(10) });
      await token.mint(pool.target, T(10000));
      await send(a, E(10));
      await fund.setToken(token.target, pool.target);
      await fund.setOperator(op.address);
      await fund.setFloor(T(600));
      await time.increase(3n * DAY);
      const fair = (T(10000) * 5n) / 15n;
      await pool.connect(op).swap(token.target, 1, { value: E(0.64) }); // as far as the price can be pushed with the buy still passing
      await fund.connect(op).buyAndBurn(E(5), T(3000));
      const burned = await token.balanceOf(DEAD);
      expect(burned >= T(3000)).to.equal(true);
      expect(burned * 10n >= fair * 9n, "at least nine tenths of a fair buy").to.equal(true);
      // One step further and the buy is refused: nothing below the floor goes through.
      await send(a, E(10));
      await pool.connect(op).swap(token.target, 1, { value: E(5) });
      await expect(fund.connect(op).buyAndBurn(E(5), T(3000))).to.be.revertedWith("slippage");
    });

    it("closed: B4 route: HYPE a route sends back during a buy should go back to the part set aside, not to the payee", async () => {
      const token = await deploy("MockToken");
      const route = await deploy("ExactOutSwapper", T(1000)); // buys exactly minOut, refunds the rest
      await send(a, E(2));
      await fund.setToken(token.target, route.target);
      await fund.setOperator(op.address);
      await fund.setFloor(1); // the lowest floor there is, so that the operator's buys of one token unit are let through
      await time.increase(3n * DAY);
      expect([await fund.burnReserve(), await fund.payeeOwed()]).to.deep.equal([E(1), E(1)]);
      for (let k = 0; k < 10; k++) await fund.connect(op).buyAndBurn(await fund.burnReserve(), 1);
      const reserve = await fund.burnReserve(), owed = await fund.payeeOwed();
      say("B4: after 10 buys of one token unit each: set aside " + f(reserve) + " HYPE, payee " + f(owed) + " HYPE, burned " + (await token.balanceOf(DEAD)) + " token units");
      expect(reserve + owed).to.equal(E(2) - 10n); // the books balance: 10 wei were really spent
      expect(owed, "the payee is owed what it was owed before").to.equal(E(1));
      expect(reserve).to.equal(E(1) - 10n);
      expect(await fund.totalSpent(), "and the fund reports what was really spent").to.equal(10n);
      expect(await bal(fund.target)).to.equal(reserve + owed);
      // Before the fix: 0.999 of the 1 HYPE set aside had moved to the payee.
    });

    it("closed: B5 deadline: once the deadline has passed with no token, naming one should no longer close the way back", async () => {
      await fund.setGrid((await deploy("HostileGrid")).target);
      await send(a, E(2));
      await time.increaseTo(deadline + DAY);
      const token = await deploy("MockToken");
      const swapper = await deploy("MockSwapper", T(1000));
      let named = true;
      try { await fund.setToken(token.target, swapper.target); } catch (err) { named = false; }
      let returned = true;
      try { await fund.connect(c).returnToPlayers(); } catch (err) { returned = false; }
      say("B5: a day after the deadline, setToken went through: " + named + ". returnToPlayers afterwards: " + returned);
      expect(returned, "the part set aside can still go back to the jackpot").to.equal(true);
      expect(named).to.equal(false);
      await expect(fund.setToken(token.target, swapper.target)).to.be.revertedWithCustomError(fund, "TooLate");
      expect(await fund.token()).to.equal(ethers.ZeroAddress);
    });

    it("closed: B6 treasury: fees collected while the fund was the Grid's treasury should reach the fund", async () => {
      const keeper = c;
      const grid = await deploy("Grid", keeper.address, fund.target, COINS, CAPS);
      await grid.setJackpot(4000000000, 200);
      const g = await grid.genesis();
      const r = (await grid.currentRound()) + 1n;
      await time.setNextBlockTimestamp(g + r * 60n);
      await grid.connect(a).enter(r, [0], [E(1)], { value: E(1) });
      await grid.connect(b).enter(r, [1], [E(1)], { value: E(1) });
      await time.increaseTo(g + (r + 2n) * 60n);
      await grid.connect(keeper).settle(r, ...prices(0));
      expect(await grid.treasuryOwed()).to.equal(E(0.08));
      const before = await bal(owner.address);
      const tx = await grid.setTreasury(owner.address); // one call, no notice
      const cost = await (async () => { const rc = await tx.wait(); return rc.gasUsed * rc.gasPrice; })();
      // The fees already collected were sent to the fund by that same call. There is nothing left to redirect.
      await expect(grid.connect(a).payTreasury()).to.be.revertedWithCustomError(grid, "NothingToClaim");
      say("B6: of 0.08 HYPE of fees, the fund set aside " + f(await fund.burnReserve()));
      expect(await fund.burnReserve(), "half of the 0.08 is set aside to buy and burn").to.equal(E(0.04));
      expect(await fund.payeeOwed()).to.equal(E(0.04));
      expect((await bal(owner.address)) - before, "the owner got nothing but the gas bill").to.equal(-cost);
      // Fees of rounds settled after the change go to the new treasury. That is the owner's public choice
      // (a Setting event), and no promise that every later fee reaches the fund can be made while setTreasury exists.
    });
  });
});

describe("Review v2, part 2: attacked and found sound (these pass)", function () {
  this.timeout(900000);

  it("S1 the settle rule, re-derived from the rule square by square over 160 hostile rounds: winner, what is taken, what goes back, fee, jackpot, claims and the books", async () => {
    // Not the builder's model. Each settled round is checked against the rule itself, from what the chain reports:
    // who won, that it took from every other square the smaller of the two stakes, that every other square has
    // the rest of its stake back, that nothing is left over, that claims add up, and that the balance is what is
    // owed plus rounding dust.
    const x = await setup({ jackpot: true });
    const { grid, keeper } = x;
    const players = x.players;
    await grid.setMaxPot(0);
    await grid.setJackpot(10, 2);
    await grid.setMinStake(1);
    let rnd = 9001n;
    const rand = (n) => { rnd = (rnd * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((rnd >> 24n) % BigInt(n)); };
    const pick = (xs) => xs[rand(xs.length)];
    const min = (p, q) => (p < q ? p : q);
    const seen = { settled: 0, alone: 0, flat: 0, deep: 0, deepest: 0, hits: 0, capped: 0, ties: 0, allTaken: 0, maxGas: 0n };
    let dust = 0n;
    let r0 = await x.withCard(ALL.map(() => pick([1000, 10000, 10000, 20000])));

    for (let k = 0; k < 160; k++) {
      if (rand(12) === 0) await grid.connect(pick(players)).seedJackpot({ value: pick([1n, E(0.01), E(3)]) });
      pick([2, 2, 3, 7, 25, 25, 100, 10000]); // the cap used to be drawn here. There is none to set now. The draw is kept so the rounds are the same as in the review
      await grid.setFee(pick([0, 1, 250, 1000, 1000, 1500]), pick([2000, 2000, 5000, 10000]));
      const r = k === 0 ? r0 : await x.freshRound();
      // Stakes: dust next to whales, repeats, everyone on one square, wei sized stakes.
      const n = pick([1, 2, 2, 3, 4, 5, 8]);
      const style = rand(5);
      const who = players.slice(0, n);
      const one = rand(25);
      for (const p of who) {
        let tiles;
        if (style === 0) tiles = [one];
        else if (style === 1) tiles = ALL.filter(() => rand(3) > 0);
        else tiles = Array.from({ length: 1 + rand(6) }, () => rand(25));
        if (!tiles.length) tiles = [rand(25)];
        const amounts = tiles.map(() => {
          const kind = rand(6);
          if (kind === 0) return BigInt(1 + rand(50));                  // a few wei
          if (kind === 1) return E(0.001);                               // the shipped minimum
          if (kind === 2) return E(1 + rand(40));                        // a whale
          return E(1 + rand(3000)) / 1000n + BigInt(rand(104729));       // ordinary, awkward
        });
        await grid.connect(p).enter(r, tiles, amounts, { value: sum(amounts) });
      }
      const R0 = await grid.rounds(r);
      const tiles = [...(await grid.tilesOf(r))];
      const total = sum(tiles);
      expect(R0.total).to.equal(total);
      expect(R0.players).to.equal(BigInt(n));

      // A candle with many equal scores and many flat markets.
      await x.toSettle(r);
      const opens = ALL.map(() => pick([P, P, 5n * 10n ** 9n, 77777777n]));
      let closes = opens.map((o) => { const m = (o * pick([0n, 0n, 0n, 1n, 1n, 5n, 5n, 20n, 60n])) / 10000n; return rand(2) ? o + m : o - m; });
      if (rand(14) === 0) closes = closes.map((c, t) => (tiles[t] > 0n ? opens[t] : c)); // every backed market flat
      const jBefore = await grid.jackpot(), tBefore = await grid.treasuryOwed();
      const rc = await (await grid.connect(keeper).settle(r, opens, closes, { gasLimit: 1500000 })).wait(); // the keeper's limit
      if (rc.gasUsed > seen.maxGas) seen.maxGas = rc.gasUsed;
      const R = await grid.rounds(r);
      const pays = [...(await grid.paysOf(r))];
      const caps = (await grid.cardFor(r)).handicaps;
      const score = opens.map((o, t) => ((closes[t] > o ? closes[t] - o : o - closes[t]) * 10n ** 26n) / o / caps[t]);
      const backed = ALL.filter((t) => tiles[t] > 0n);
      const tag = "round " + k;

      // The best backed square by the rule: highest score, lowest number on a tie.
      let w = backed[0];
      for (const t of backed) if (score[t] > score[w]) w = t;
      let top = 0;
      for (const t of ALL) if (score[t] > score[top]) top = t;
      expect(R.top, tag + " top").to.equal(BigInt(top));

      if (n === 1 || score[w] === 0n) {
        expect(R.state, tag + " void").to.equal(2n);
        expect([R.paid, R.fee, R.jackpotPaid, R.paidTiles], tag).to.deep.equal([0n, 0n, 0n, 0n]);
        expect(sum(pays), tag).to.equal(0n);
        expect([await grid.jackpot(), await grid.treasuryOwed()], tag + " a void moves no fee").to.deep.equal([jBefore, tBefore]);
        for (const p of who) expect(await grid.owed(p.address, [r]), tag + " refund").to.equal(await grid.userTotal(r, p.address));
        if (n === 1) seen.alone++; else seen.flat++;
      } else {
        expect([R.state, R.winner], tag + " winner").to.deep.equal([1n, BigInt(w)]);
        expect(R.winMult, tag + " the multiple is the same in every round").to.equal(24n);
        // The rule: from every other square the winner takes the smaller of the two stakes. The rest of that
        // square goes back to it.
        let taken = 0n;
        const want = Array(25).fill(0n);
        for (const t of ALL) {
          if (t === w) continue;
          const m = min(tiles[t], tiles[w]);
          taken += m;
          want[t] = tiles[t] - m;
          expect(pays[t] <= tiles[t], tag + " square " + t + " is paid more than was staked on it").to.equal(true);
          expect(tiles[t] - pays[t] <= tiles[w], tag + " square " + t + " lost more than the winner put up against it").to.equal(true);
        }
        expect(taken <= 24n * tiles[w], tag + " the winner took more than 24 times its stake").to.equal(true);
        expect(taken <= total - tiles[w], tag).to.equal(true);
        const fee = (taken * R.feeBps) / 10000n;
        const toJ = (fee * R.jackpotShareBps) / 10000n;
        expect(R.fee, tag + " fee").to.equal(fee);
        // The jackpot: drawn only with a fee. Pays the smallest of mult x fee, mult x the winning stake and what is there.
        const hit = fee > 0n && R.jackpotMult > 0n && jackpotHash(r, opens, closes) % R.jackpotOdds === 0n;
        const jPaid = hit ? min(min(fee * R.jackpotMult, tiles[w] * R.jackpotMult), jBefore + toJ) : 0n;
        expect(R.jackpotPaid, tag + " jackpot paid").to.equal(jPaid);
        expect(await grid.jackpot(), tag + " jackpot").to.equal(jBefore + toJ - jPaid);
        expect(await grid.treasuryOwed(), tag + " treasury").to.equal(tBefore + fee - toJ);
        // The winner: own stake, what it took less the fee, and the jackpot if it hit.
        want[w] = tiles[w] + taken - fee + jPaid;
        expect(pays, tag + " pays").to.deep.equal(want);
        for (const t of ALL) if (tiles[t] === 0n) expect(pays[t], tag + " an empty square is paid").to.equal(0n);
        expect(sum(pays), tag + " paid").to.equal(R.paid);
        expect(R.paid - R.jackpotPaid + R.fee, tag + " in equals out").to.equal(total);
        const depth = pays.filter((v) => v > 0n).length;
        expect(R.paidTiles, tag + " paidTiles").to.equal(BigInt(depth));
        // Claims: each player's share of each paid square, rounded down. No square pays out more than it holds.
        let out = 0n;
        const perSquare = Array(25).fill(0n);
        for (const p of who) {
          const mine = await grid.stakesOf(r, p.address);
          let h = 0n;
          for (const t of ALL) if (pays[t] > 0n && mine[t] > 0n) { const s = (mine[t] * pays[t]) / tiles[t]; h += s; perSquare[t] += s; }
          expect(await grid.owed(p.address, [r]), tag + " owed").to.equal(h);
          out += h;
        }
        for (const t of ALL) expect(perSquare[t] <= pays[t], tag + " square " + t + " claims exceed its pay").to.equal(true);
        expect(R.paid - out < BigInt(n * depth) + 1n, tag + " dust under one wei per player per paid square").to.equal(true);
        dust += R.paid - out;
        seen.settled++;
        if (depth > 1) seen.deep++;
        if (depth > seen.deepest) seen.deepest = depth;
        if (jPaid > 0n) seen.hits++;
        if (jPaid > 0n && tiles[w] * R.jackpotMult < min(fee * R.jackpotMult, jBefore + toJ)) seen.capped++;
        if (backed.some((t) => t !== w && score[t] === score[w])) seen.ties++;
        if (backed.length > 1 && depth === 1) seen.allTaken++;
      }
      // Everyone claims, in a random order, and is paid exactly what the view said.
      for (const p of who.slice().sort(() => rand(3) - 1)) {
        const h = await grid.owed(p.address, [r]);
        if (h === 0n) await expect(grid.connect(p).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
        else await expect(grid.connect(p).claim([r, r])).to.changeEtherBalance(p, h);
      }
      // The books, with nothing pending: the balance is the jackpot, the unpaid fees, and the dust.
      expect((await x.balance()) - (await grid.jackpot()) - (await grid.treasuryOwed()), tag + " books").to.equal(dust);
    }
    say("S1: " + seen.settled + " settled (" + seen.deep + " gave stake back to a losing square, most squares paid in one round " + seen.deepest + ", " + seen.allTaken + " where the winner took every other stake whole, "
      + seen.hits + " jackpot hits of which " + seen.capped + " stopped at the winning stake, " + seen.ties + " with a tie for the win), " + seen.alone + " alone, " + seen.flat + " flat. Dearest settle " + seen.maxGas + " gas. Dust " + dust + " wei");
    expect(seen.settled).to.be.gt(80);
    expect(seen.deep).to.be.gt(20);
    expect(seen.deepest).to.be.gt(8);
    expect(seen.hits).to.be.gt(3);
    expect(seen.alone).to.be.gt(3);
    expect(seen.flat).to.be.gt(0);
    expect(seen.ties).to.be.gt(0);
    expect(seen.allTaken).to.be.gt(0);
    expect(seen.maxGas < 1000000n, "every settle fits the keeper's 1,500,000 limit with a third to spare").to.equal(true);
  });

  it("S2 a round with a single wallet in it can never be settled for money, whatever the prices: no fee, no jackpot, full refund", async () => {
    const x = await setup({ jackpot: true });
    const { grid, a, c } = x;
    await grid.setJackpot(10, 2);
    await grid.connect(c).seedJackpot({ value: E(50) });
    for (const tiles of [[0], ALL, [3, 3, 9]]) {
      const r = await x.freshRound();
      const amounts = tiles.map(() => E(0.2));
      await x.enter(a, r, tiles, amounts);
      await x.toSettle(r);
      await expect(x.settle(r, withHash(r, prices(tiles[0]), 10, true))).to.emit(grid, "Voided").withArgs(r, 3);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, sum(amounts));
    }
    expect(await grid.jackpot()).to.equal(E(50));
    expect(await grid.treasuryOwed()).to.equal(0);
  });

  it("S3 two wallets of one player, self play at the shipped terms: a hit returns exactly what 1000 such rounds pay in, so the expectation is zero for the fee receiver and negative for anyone else", async () => {
    const x = await setup({ jackpot: true });
    const { grid, a, b, c } = x;
    await grid.connect(c).seedJackpot({ value: E(1000) }); // other people's money, so a hit is never short
    const play = async (sa, sb, hit) => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [sa]);
      await x.enter(b, r, [1], [sb]);
      await x.toSettle(r);
      await x.settle(r, withHash(r, candle({ 0: 50, 1: 10 }), 1000, hit));
      return grid.rounds(r);
    };
    // The stakes of the review: the smallest stake that can win against the rest of the pot limit. It pinned a
    // 99.98 hit on the 0.001 stake, sized by the 0.4999 fee on the other wallet's 4.999. That was the G1 play.
    // Now square 0 takes 0.001 from square 1. Fee 0.0001: 0.00002 to the jackpot. A hit pays 200 x 0.0001 = 0.02.
    let miss = await play(MIN, E(4.999), false), hit = await play(MIN, E(4.999), true);
    expect([miss.fee, miss.jackpotPaid, hit.fee, hit.jackpotPaid]).to.deep.equal([E(0.0001), 0n, E(0.0001), E(0.02)]);
    expect(hit.jackpotPaid).to.equal((E(0.0001) * 2000n / 10000n) * 1000n); // 1000 rounds put in exactly what the one expected hit takes out
    // The most two wallets can put through one round under the pot limit: half of it on each side.
    // Square 0 takes 2.5. Fee 0.25: 0.05 to the jackpot, 0.2 to the treasury. A hit pays 200 x 0.25 = 50.
    miss = await play(E(2.5), E(2.5), false); hit = await play(E(2.5), E(2.5), true);
    expect([miss.fee, miss.jackpotPaid, hit.fee, hit.jackpotPaid]).to.deep.equal([E(0.25), 0n, E(0.25), E(50)]);
    expect(hit.jackpotPaid).to.equal((E(0.25) * 2000n / 10000n) * 1000n);
    // So: owning the fee receiver, zero. Not owning it, down the treasury's 80% of the fee each round.
  });

  it("S4 BurnFund: a Grid that cannot take the HYPE makes returnToPlayers revert whole, and nothing is lost or moved", async () => {
    const [owner, payee, , a, , c] = await ethers.getSigners();
    const deadline = BigInt(await time.latest()) + 30n * DAY;
    const fund = await deploy("BurnFund", payee.address, 5000, deadline);
    await fund.setGrid((await deploy("Refuser")).target); // a contract with no seedJackpot
    await a.sendTransaction({ to: fund.target, value: E(2) });
    await time.increaseTo(deadline);
    await expect(fund.connect(c).returnToPlayers()).to.be.reverted;
    expect([await fund.burnReserve(), await fund.payeeOwed(), await bal(fund.target)]).to.deep.equal([E(1), E(1), E(2)]);
    await expect(fund.connect(c).withdraw()).to.changeEtherBalance(payee, E(1)); // the payee's side is not held up
    // The same with a plain wallet named as the Grid.
    const fund2 = await deploy("BurnFund", payee.address, 5000, BigInt(await time.latest()) + DAY);
    await fund2.setGrid(owner.address);
    await a.sendTransaction({ to: fund2.target, value: E(2) });
    await time.increase(2n * DAY);
    await expect(fund2.connect(c).returnToPlayers()).to.be.reverted;
    expect(await fund2.burnReserve()).to.equal(E(1));
  });

  it("S5 BurnFund: tokens planted in the fund before a buy do not count as bought, so a route that keeps the HYPE cannot fake a buy with them", async () => {
    const [, payee, op, a] = await ethers.getSigners();
    const fund = await deploy("BurnFund", payee.address, 5000, BigInt(await time.latest()) + 30n * DAY);
    const token = await deploy("MockToken");
    const lies = await deploy("MockSwapper", T(1000));
    await fund.setToken(token.target, lies.target);
    await fund.setOperator(op.address);
    await fund.setFloor(T(1)); // the operator buys only above a floor: one token per HYPE here
    await time.increase(3n * DAY);
    await a.sendTransaction({ to: fund.target, value: E(2) });
    await token.mint(fund.target, T(500)); // planted before the call
    await lies.setMode(5);                 // keeps the HYPE, delivers nothing, claims it delivered
    await expect(fund.connect(op).buyAndBurn(E(1), T(1))).to.be.revertedWithCustomError(fund, "SwapShort");
    expect(await fund.burnReserve()).to.equal(E(1));
    expect(await token.balanceOf(fund.target)).to.equal(T(500));
    expect(await bal(lies.target)).to.equal(0);
  });
});
