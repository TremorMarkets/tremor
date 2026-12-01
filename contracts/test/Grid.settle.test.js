// Grid v2: settle. The best backed square wins. From every other square it takes the smaller of the two squares'
// stakes, less the fee. What a losing square holds above the winning square's stake goes back to it.
// Every case here is worked by hand, with the arithmetic in the comments and the result checked to the wei.
// Unless a test says otherwise: fee 10% of what the winning square takes, 20% of the fee to the jackpot, and the
// jackpot odds are so long that it never pays.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, MIN, U64, prices, candle, withHash, setup } = require("./shared");

const ZERO = Array(25).fill(0n);
// A full list of 25 pays from the few that are not zero.
const paysOf = (some) => { const out = ZERO.slice(); for (const [i, v] of Object.entries(some)) out[Number(i)] = v; return out; };

describe("Grid v2: settle", function () {
  let x, grid, g, owner, keeper, treasury, a, b, c, d;

  beforeEach(async () => {
    x = await setup();
    ({ grid, g, owner, keeper, treasury, a, b, c, d } = x);
  });

  // Every settled round shares out exactly what came in: stakes less the fee, plus whatever the jackpot added.
  async function balanced(r) {
    const R = await grid.rounds(r);
    const pays = await grid.paysOf(r);
    expect(pays.reduce((s, v) => s + v, 0n), "paid is the sum of the pays").to.equal(R.paid);
    expect(R.paid - R.jackpotPaid + R.fee, "nothing left over").to.equal(R.total);
    expect(pays.filter((v) => v > 0n).length, "paidTiles").to.equal(Number(R.paidTiles));
    return R;
  }

  describe("the match", () => {
    it("the winner takes its own stake's worth from a larger square, and the rest of that square goes back to it", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [7], [E(0.5)]);
      await x.enter(b, r, [7], [E(1.5)]);
      await x.enter(c, r, [2], [E(3)]);
      await x.toSettle(r);
      const [o, cl] = prices(7);
      // On square 7: 2. On square 2: 3. Square 7 takes the smaller of the two, 2. Fee 0.2, of which 0.04 to the
      // jackpot and 0.16 to the treasury. Square 7 is paid 2 + 1.8 = 3.8. Square 2 has its other 1 back.
      await expect(x.settle(r, [o, cl])).to.emit(grid, "Settled")
        .withArgs(r, 7, 7, E(5), E(0.2), E(0.04), 0, paysOf({ 7: E(3.8), 2: E(1) }), o, cl);
      const R = await balanced(r);
      expect([R.winner, R.top, R.state, R.paidTiles]).to.deep.equal([7n, 7n, 1n, 2n]);
      expect([R.total, R.paid, R.fee, R.jackpotPaid]).to.deep.equal([E(5), E(4.8), E(0.2), 0n]);
      expect([R.winOpen, R.winClose]).to.deep.equal([o[7], cl[7]]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 7: E(3.8), 2: E(1) }));
      expect(await grid.jackpot()).to.equal(E(0.04));
      expect(await grid.treasuryOwed()).to.equal(E(0.16));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.95)); // a quarter of 3.8
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2.85)); // three quarters
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(1));    // the part of its stake that was never matched
      await expect(grid.connect(c).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
      await expect(grid.connect(a).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
      await expect(grid.payTreasury()).to.changeEtherBalance(treasury, E(0.16));
      expect(await x.balance()).to.equal(E(0.04)); // only the jackpot is left
    });

    it("the winner takes all of a smaller square", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [7], [E(0.5)]);
      await x.enter(b, r, [7], [E(1.5)]);
      await x.enter(c, r, [2], [E(1.2)]);
      await x.toSettle(r);
      const [o, cl] = prices(7);
      // On square 7: 2. On square 2: 1.2, all of it taken. Fee 0.12 (0.024 jackpot, 0.096 treasury). Square 7 is paid 2 + 1.08.
      await expect(x.settle(r, [o, cl])).to.emit(grid, "Settled")
        .withArgs(r, 7, 7, E(3.2), E(0.12), E(0.024), 0, paysOf({ 7: E(3.08) }), o, cl);
      const R = await balanced(r);
      expect([R.winner, R.paidTiles, R.paid]).to.deep.equal([7n, 1n, E(3.08)]);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.77));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2.31));
      await expect(grid.connect(c).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
      expect(await x.balance()).to.equal(E(0.12)); // the fee, nothing else
    });

    it("a small stake on the winning square takes its own size from a large one and no more", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [9], [E(0.01)]);
      await x.enter(b, r, [3], [E(4)]);
      await x.toSettle(r);
      const oc = candle({ 9: 50, 3: 20 });
      // On square 9: 0.01. It takes 0.01 from square 3. Fee 0.001 (0.0002 jackpot, 0.0008 treasury).
      // Square 9 is paid 0.01 + 0.009. Square 3 has 3.99 back.
      await expect(x.settle(r, oc)).to.emit(grid, "Settled")
        .withArgs(r, 9, 9, E(4.01), E(0.001), E(0.0002), 0, paysOf({ 9: E(0.019), 3: E(3.99) }), oc[0], oc[1]);
      const R = await balanced(r);
      expect([R.winner, R.top, R.paidTiles, R.paid]).to.deep.equal([9n, 9n, 2n, E(4.009)]);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.019));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(3.99)); // b is down 0.01: what the small stake put up against it
      expect(await x.balance()).to.equal(E(0.001)); // the fee, nothing else
    });

    it("dust on the best square, two squares below: it takes its own size from each, and both have the rest back", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [5], [MIN]);
      await x.enter(b, r, [6], [E(0.04)]);
      await x.enter(c, r, [7], [E(4)]);
      await x.toSettle(r);
      const oc = candle({ 5: 60, 6: -40, 7: 10 });
      // Total 4.041. On square 5: 0.001. It takes 0.001 from square 6 and 0.001 from square 7: 0.002.
      // Fee 0.0002 (0.00004 jackpot, 0.00016 treasury). Square 5 is paid 0.001 + 0.0018.
      // Square 6 has 0.039 back and square 7 has 3.999 back.
      await expect(x.settle(r, oc)).to.emit(grid, "Settled")
        .withArgs(r, 5, 5, E(4.041), E(0.0002), E(0.00004), 0, paysOf({ 5: E(0.0028), 6: E(0.039), 7: E(3.999) }), oc[0], oc[1]);
      const R = await balanced(r);
      expect([R.winner, R.paidTiles, R.paid]).to.deep.equal([5n, 3n, E(4.0408)]);
      expect(await grid.jackpot()).to.equal(E(0.00004));
      expect(await grid.treasuryOwed()).to.equal(E(0.00016));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.0028));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(0.039));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(3.999));
    });

    it("a middle stake wins: it takes all of the smaller square and its own size from the larger one", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [5], [E(1)]);
      await x.enter(b, r, [6], [E(0.4)]);
      await x.enter(c, r, [7], [E(2.5)]);
      await x.toSettle(r);
      const oc = candle({ 5: 60, 6: -40, 7: 10 });
      // Total 3.9. Square 5 (1 on it) takes 0.4 from square 6 and 1 from square 7: 1.4. Fee 0.14 (0.028 and 0.112).
      // Square 5 is paid 1 + 1.26. Square 6 has nothing left. Square 7 has 1.5 back.
      await x.settle(r, oc);
      const R = await balanced(r);
      expect([R.winner, R.paidTiles, R.paid, R.fee]).to.deep.equal([5n, 2n, E(3.76), E(0.14)]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 5: E(2.26), 7: E(1.5) }));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2.26));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(1.5));
      expect(await grid.owed(b.address, [r])).to.equal(0);
      await expect(grid.connect(b).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    });

    it("the best scoring square has no stake: the best backed square wins, and top is not the winner", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [4], [E(1)]);
      await x.enter(b, r, [8], [E(2)]);
      await x.toSettle(r);
      const oc = candle({ 0: 80, 4: -30, 8: 10 });
      // Square 0 moved most and nobody is on it. Square 4 is the best with a stake.
      // On square 4: 1. It takes 1 from square 8. Fee 0.1. Square 4 is paid 1.9. Square 8 has 1 back.
      await expect(x.settle(r, oc)).to.emit(grid, "Settled")
        .withArgs(r, 4, 0, E(3), E(0.1), E(0.02), 0, paysOf({ 4: E(1.9), 8: E(1) }), oc[0], oc[1]);
      const R = await balanced(r);
      expect([R.winner, R.top, R.state, R.paidTiles]).to.deep.equal([4n, 0n, 1n, 2n]);
      expect([R.winOpen, R.winClose]).to.deep.equal([oc[0][4], oc[1][4]]); // the winner's candle, not the top square's
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1.9));
      expect(await grid.owed(b.address, [r])).to.equal(E(1));
    });

    it("everyone on one square: nothing is lost, no fee, all stakes go back, and no jackpot is drawn", async () => {
      await grid.setJackpot(10, 2);
      await grid.seedJackpot({ value: E(3) });
      const r = await x.freshRound();
      await x.enter(a, r, [3], [E(1)]);
      await x.enter(b, r, [3], [E(2)]);
      await x.enter(c, r, [3], [E(0.5)]);
      await x.toSettle(r);
      // Square 3 is not even the top square, and the candle is one whose hash hits the jackpot.
      const oc = withHash(r, candle({ 9: 70, 3: 5 }), 10, true);
      await expect(x.settle(r, oc)).to.emit(grid, "Settled")
        .withArgs(r, 3, 9, E(3.5), 0, 0, 0, paysOf({ 3: E(3.5) }), oc[0], oc[1]);
      const R = await balanced(r);
      expect([R.winner, R.top, R.fee, R.jackpotPaid, R.paid]).to.deep.equal([3n, 9n, 0n, 0n, E(3.5)]);
      expect(await grid.jackpot()).to.equal(E(3));
      expect(await grid.treasuryOwed()).to.equal(0);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(0.5));
      expect(await x.balance()).to.equal(E(3));
    });

    it("a tie for the best backed score goes to the lower square", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [7], [E(1)]);
      await x.enter(b, r, [3], [E(1)]);
      await x.toSettle(r);
      const o = Array(25).fill(P), cl = Array(25).fill(P);
      cl[0] = P + 5n; cl[3] = P + 1000n; cl[7] = P - 1000n; // up and down by the same amount score the same
      await x.settle(r, [o, cl]);
      const R = await balanced(r);
      expect([R.winner, R.top]).to.deep.equal([3n, 3n]);
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(1.9));
      expect(await grid.owed(a.address, [r])).to.equal(0);
    });

    it("a tie among all 25 for the top goes to square 0, and below the winner the order of the squares plays no part", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [12], [MIN]);
      await x.enter(b, r, [7], [E(1)]);
      await x.enter(c, r, [3], [E(1)]);
      await x.toSettle(r);
      // Squares 0 and 12 tie for the top: top is 0 (nobody on it), the winner is 12. Squares 3 and 7 tie below.
      const oc = candle({ 0: 50, 12: -50, 3: 20, 7: -20 });
      // Total 2.001. Square 12 takes 0.001 from square 3 and 0.001 from square 7. Fee 0.0002.
      // Square 12 is paid 0.001 + 0.0018. Squares 3 and 7 are treated alike: each has 0.999 back.
      await x.settle(r, oc);
      const R = await balanced(r);
      expect([R.winner, R.top, R.paidTiles]).to.deep.equal([12n, 0n, 3n]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 12: E(0.0028), 3: E(0.999), 7: E(0.999) }));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(0.999));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(0.999));
    });

    it("a square whose market did not move loses like any other, and how the losing squares rank among themselves changes nothing", async () => {
      const stakes = async () => {
        const r = await x.freshRound();
        await x.enter(a, r, [20], [E(0.1)]);
        await x.enter(b, r, [9], [E(0.5)]);
        await x.enter(c, r, [4], [E(1)]);
        await x.enter(d, r, [15], [E(0.2)]);
        await x.toSettle(r);
        return r;
      };
      // Total 1.8. On square 20: 0.1. It takes 0.1 from each of the other three: 0.3. Fee 0.03.
      // Square 20 is paid 0.1 + 0.27. Square 9 has 0.4 back, square 4 has 0.9 back, square 15 has 0.1 back.
      const want = paysOf({ 20: E(0.37), 9: E(0.4), 4: E(0.9), 15: E(0.1) });
      let r = await stakes();
      await x.settle(r, candle({ 20: 30, 15: 10 })); // markets 4 and 9 are flat
      let R = await balanced(r);
      expect([R.winner, R.paidTiles, R.fee]).to.deep.equal([20n, 4n, E(0.03)]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(want);
      // The same stakes with the three losing squares finishing the other way round: the same pays to the wei.
      r = await stakes();
      await x.settle(r, candle({ 20: 30, 4: 25, 9: 20 })); // now market 15 is the flat one
      R = await balanced(r);
      expect([R.winner, R.paidTiles, R.fee]).to.deep.equal([20n, 4n, E(0.03)]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(want);
    });

    it("the match is between squares, not wallets: wallets on one square share what it takes, and a player's own other squares lose to it like anyone's", async () => {
      // Two wallets share the winning square: it takes the same as one wallet with the same total would.
      let r = await x.freshRound();
      await x.enter(a, r, [3], [E(4)]);
      await x.enter(b, r, [9], [E(0.25)]);
      await x.enter(c, r, [9], [E(0.75)]);
      await x.toSettle(r);
      // On square 9: 1. It takes 1 from square 3. Fee 0.1. Square 9 is paid 1.9, square 3 has 3 back.
      await x.settle(r, candle({ 9: 50, 3: 10 }));
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 9: E(1.9), 3: E(3) }));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(0.475));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(1.425));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(3));
      // Spreading buys nothing: b's squares 10 and 11 lose to b's own square 9, and b pays the fee on that too.
      r = await x.freshRound();
      await x.enter(a, r, [3], [E(3)]);
      await x.enter(b, r, [9, 10, 11], [E(1), E(0.5), E(0.5)]);
      await x.toSettle(r);
      // On square 9: 1. It takes 1 from square 3, 0.5 from square 10 and 0.5 from square 11: 2. Fee 0.2.
      // Square 9 is paid 1 + 1.8. Square 3 has 2 back. Squares 10 and 11 have nothing left.
      await x.settle(r, candle({ 9: 50, 10: 30, 3: 20, 11: 10 }));
      await balanced(r);
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 9: E(2.8), 3: E(2) }));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2.8)); // on 2 staked: 1 won from a, less the fee on all 2 taken
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2));
    });

    it("minimum stakes on 24 squares against one real stake: when one of them wins it takes one minimum stake from the real one", async () => {
      const r = await x.freshRound();
      // Minimum stakes on squares 0 to 23, 1 HYPE on square 24. Scores fall from square 0 to square 24.
      await x.enter(a, r, ALL.slice(0, 12), ALL.slice(0, 12).map(() => MIN));
      await x.enter(b, r, ALL.slice(12, 24), ALL.slice(12, 24).map(() => MIN));
      await x.enter(c, r, [24], [E(1)]);
      await x.toSettle(r);
      const moves = {};
      for (const i of ALL) moves[i] = 100 - i;
      await x.settle(r, candle(moves));
      // Total 1.024. On square 0: 0.001. It takes 0.001 from each of the other 24: 0.024. Fee 0.0024.
      // Square 0 is paid 0.001 + 0.0216. Squares 1 to 23 have nothing left. Square 24 has 0.999 back.
      const R = await balanced(r);
      expect([R.winner, R.paidTiles, R.fee]).to.deep.equal([0n, 2n, E(0.0024)]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(paysOf({ 0: E(0.0226), 24: E(0.999) }));
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(0.999));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.0226));
      await expect(grid.connect(b).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    });

    it("all 25 squares can be paid, the winner and 24 that have stake back, and nothing is left over", async () => {
      const r = await x.freshRound();
      // The minimum on square 0, which wins, twice that on squares 1 to 23, 1 HYPE on square 24.
      await x.enter(a, r, ALL.slice(0, 12), ALL.slice(0, 12).map((t) => (t === 0 ? MIN : 2n * MIN)));
      await x.enter(b, r, ALL.slice(12, 24), ALL.slice(12, 24).map(() => 2n * MIN));
      await x.enter(c, r, [24], [E(1)]);
      await x.toSettle(r);
      const moves = {};
      for (const i of ALL) moves[i] = 100 - i;
      await x.settle(r, candle(moves));
      // Total 1.047. Square 0 takes 0.001 from each of the other 24: 0.024. Fee 0.0024. It is paid 0.001 + 0.0216.
      // Squares 1 to 23 have 0.001 back each. Square 24 has 0.999 back.
      const want = ZERO.slice();
      want[0] = E(0.0226);
      for (let i = 1; i < 24; i++) want[i] = MIN;
      want[24] = E(0.999);
      const R = await balanced(r);
      expect([R.winner, R.paidTiles, R.total, R.fee]).to.deep.equal([0n, 25n, E(1.047), E(0.0024)]);
      expect([...(await grid.paysOf(r))]).to.deep.equal(want);
      await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(0.999));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.0226) + 11n * MIN);
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, 12n * MIN);
      expect(await x.balance()).to.equal(E(0.0024));
    });

    it("the most a square can take is 24 times its stake, one stake from each of the other 24 squares", async () => {
      expect(await grid.winMult()).to.equal(24);
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(0.1)]);
      await x.enter(b, r, ALL.slice(1), ALL.slice(1).map(() => E(0.2))); // 4.8: every other square holds more than square 0
      await x.toSettle(r);
      await x.settle(r, prices(0));
      // Square 0 takes 0.1 from each of 24 squares: 2.4, which is 24 times its stake. Fee 0.24. It is paid 0.1 + 2.16.
      const R = await balanced(r);
      expect([R.winner, R.fee, R.paidTiles, R.winMult]).to.deep.equal([0n, E(0.24), 25n, 24n]);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2.26));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2.4)); // 0.1 back on each of its 24 squares
    });

    it("nothing is ever left over, whichever square wins: the same stakes with each backed square winning in turn", async () => {
      const S = { 1: MIN, 2: E(0.01), 3: E(0.3), 4: E(0.02), 5: E(2), 6: E(1.5) };
      for (const w of [1, 2, 3, 4, 5, 6]) {
        const r = await x.freshRound();
        await x.enter(a, r, [1, 2, 3], [MIN, E(0.01), E(0.3)]);
        await x.enter(b, r, [4, 5], [E(0.02), E(2)]);
        await x.enter(c, r, [6], [E(1.5)]);
        await x.toSettle(r);
        const moves = { 1: 10, 2: 20, 3: 30, 4: 40, 5: 50, 6: 60 };
        moves[w] = 90;
        await x.settle(r, candle(moves));
        const R = await balanced(r); // paid + fee == total
        expect(R.winner).to.equal(w);
        // By hand: from each other square, the smaller of the two stakes. A tenth of the sum is the fee.
        let taken = 0n;
        for (const t of [1, 2, 3, 4, 5, 6]) if (t !== w) taken += S[t] < S[w] ? S[t] : S[w];
        expect(R.fee, "winner " + w).to.equal(taken / 10n);
        expect((await grid.paysOf(r))[w], "winner " + w).to.equal(S[w] + taken - taken / 10n);
      }
    });

    it("uses the handicap, so a quiet market can beat a loud one", async () => {
      const caps = CAPS.slice();
      caps[1] = 500000; // market 1 usually moves 50 bp
      const r = await x.withCard(caps);
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      // 10 bp on a 1 bp handicap is 10 times the usual. 100 bp down on a 50 bp handicap is 2 times.
      await x.settle(r, candle({ 0: 10, 1: -100 }));
      const R = await grid.rounds(r);
      expect([R.winner, R.top]).to.deep.equal([0n, 0n]);
    });
  });

  describe("nobody gains by the shape of the board or by entering last", () => {
    // The rule's claim: what square A takes from square B when A wins is what B takes from A when B wins. So with
    // every backed square as likely to win as any other, no wallet can expect to come out ahead, whatever it
    // stakes, wherever, and whenever. These tests play one board once for every backed square as the winner and
    // add up what each wallet collects.
    async function everyWinner(entries) {
      // entries: [wallet, tiles, amounts] in the order they are made. Returns per wallet: staked and collected over all winners.
      const backed = [...new Set(entries.flatMap((e) => e[1]))].sort((p, q) => p - q);
      const tally = new Map();
      let fees = 0n;
      for (const w of backed) {
        const r = await x.freshRound();
        for (const [who, tiles, amounts] of entries) await x.enter(who, r, tiles, amounts);
        await x.toSettle(r);
        const moves = {};
        backed.forEach((t, k) => { moves[t] = 5 + k; });
        moves[w] = 95;
        await x.settle(r, candle(moves));
        const R = await balanced(r);
        expect(R.winner).to.equal(w);
        fees += R.fee;
        for (const [who, , amounts] of entries) {
          const t = tally.get(who.address) || { staked: 0n, got: 0n, counted: new Set() };
          t.staked += amounts.reduce((s, v) => s + v, 0n);
          if (!t.counted.has(r)) { t.got += await grid.owed(who.address, [r]); t.counted.add(r); }
          tally.set(who.address, t);
        }
      }
      return { tally, fees, rounds: backed.length };
    }

    it("closed, was REPORTED as last look: minimum stakes on every unbacked square in the last open second no longer take anything from the first real stake", async () => {
      // One player puts 2 HYPE on square 3. In the last open second a second wallet puts the minimum on each of the
      // other 24 squares (0.024 in all). The round is played 25 times, once for each place square 3 can finish in.
      const others = ALL.filter((t) => t !== 3);
      let late = 0n, real = 0n, fees = 0n;
      for (let place = 1; place <= 25; place++) {
        const r = await x.freshRound();
        await x.enter(a, r, [3], [E(2)]);
        await x.lastSecond(r);
        await x.enter(d, r, others, others.map(() => MIN));
        await x.toSettle(r);
        const order = others.slice();
        order.splice(place - 1, 0, 3); // scores fall along this list, with square 3 at `place`
        const moves = {};
        order.forEach((t, k) => { moves[t] = 100 - k; });
        await x.settle(r, candle(moves));
        const R = await balanced(r);
        // First place: square 3 wins and takes the 0.024 less the fee. Otherwise the late wallet's best square takes
        // 0.001 from square 3 and 0.001 from each of its own 23 other squares, pays the fee on all 0.024 and is paid
        // 0.001 + 0.0216. Its other squares get nothing. Square 3 has 1.999 back.
        const lateGot = place === 1 ? 0n : E(0.0226);
        expect(await grid.owed(d.address, [r]), "place " + place).to.equal(lateGot);
        expect(await grid.owed(a.address, [r]), "place " + place).to.equal(place === 1 ? E(2.0216) : E(1.999));
        expect(R.fee).to.equal(E(0.0024));
        late += lateGot; real += await grid.owed(a.address, [r]); fees += R.fee;
      }
      // Over the 25 places, each as likely as the next when scores are move over usual move:
      expect(late).to.equal(E(0.5424));    // on 25 x 0.024 = 0.6 staked: down 0.0576, the fee it paid on the 24 rounds it won
      expect(real).to.equal(E(49.9976));   // on 25 x 2 = 50 staked: down 0.0024, the fee on the one round it won
      expect(fees).to.equal(E(0.06));
      expect(late + real + fees).to.equal(E(50.6)); // every wei in is out again
      // Under the rule this replaced (25 times the stake, the rest handed down the ranking) the same play collected
      // 7.524 on the 0.6 and the first player got 38.2184 back of the 50.
    });

    it("three boards, every backed square winning once: each wallet gets back what it staked less the fee on what its own squares took", async () => {
      const boards = [
        // A whale, a middle stake and dust, each on one square.
        [[a, [3], [E(3)]], [b, [9], [E(0.5)]], [c, [14], [MIN]]],
        // One wallet covers eight squares thinly against two single stakes, and shares a square with one of them.
        [[a, [0], [E(1.5)]], [b, [7], [E(0.4)]], [d, [1, 2, 4, 5, 6, 7, 8, 9], Array(8).fill(E(0.05))]],
        // Uneven stakes, shared squares, a second entry by the same wallet.
        [[a, [0, 1], [E(0.7), E(0.02)]], [b, [1, 2], [E(0.3), E(1.1)]], [c, [2, 3, 3], [E(0.2), E(0.9), E(0.011)]], [a, [3], [E(0.25)]]],
      ];
      for (const board of boards) {
        const { tally, fees, rounds } = await everyWinner(board);
        let down = 0n;
        for (const [who, t] of tally) {
          expect(t.got <= t.staked, who + " is not ahead over the " + rounds + " winners").to.equal(true);
          down += t.staked - t.got;
        }
        // What the wallets are down, all together, is the fees and a few wei of rounding. Nothing else left the board.
        expect(down >= fees && down - fees < BigInt(rounds * 8)).to.equal(true);
      }
    });
  });

  describe("void", () => {
    it("the backed markets are all flat while a market nobody backed moved: void, reason 1", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [1], [E(1)]);
      await x.enter(b, r, [2], [E(2)]);
      await x.toSettle(r);
      const oc = candle({ 9: 50 });
      const tx = x.settle(r, oc);
      await expect(tx).to.emit(grid, "Voided").withArgs(r, 1);
      await expect(tx).to.emit(grid, "FlatPrices").withArgs(r, oc[0], oc[1]);
      await expect(tx).to.not.emit(grid, "Settled");
      const R = await grid.rounds(r);
      expect([R.state, R.top, R.winner, R.paid, R.fee, R.paidTiles]).to.deep.equal([2n, 9n, 0n, 0n, 0n, 0n]);
      expect(await grid.jackpot()).to.equal(0);
      expect(await grid.treasuryOwed()).to.equal(0);
      expect([...(await grid.paysOf(r))]).to.deep.equal(ZERO);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1));
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(2));
      expect(await x.balance()).to.equal(0);
    });

    it("every market flat: void, reason 1, and everyone is refunded", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0, 1], [E(1), E(2)]);
      await x.enter(b, r, [5], [E(1)]);
      await x.toSettle(r);
      const flat = Array(25).fill(P);
      const tx = x.settle(r, [flat, flat]);
      await expect(tx).to.emit(grid, "Voided").withArgs(r, 1);
      await expect(tx).to.emit(grid, "FlatPrices").withArgs(r, flat, flat);
      expect((await grid.rounds(r)).state).to.equal(2);
      expect(await grid.owed(a.address, [r])).to.equal(E(3));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(3));
      await expect(grid.connect(a).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
      await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(1));
      await expect(x.settle(r, prices(0))).to.be.revertedWithCustomError(grid, "NotPending");
    });

    it("one backed market that moved is enough for a result", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [1], [E(1)]);
      await x.enter(b, r, [2], [E(2)]);
      await x.toSettle(r);
      const o = Array(25).fill(P), cl = Array(25).fill(P);
      cl[2] = P - 1n; // one price unit
      await x.settle(r, [o, cl]);
      const R = await grid.rounds(r);
      expect([R.state, R.winner, R.top]).to.deep.equal([1n, 2n, 2n]);
    });

    it("a player alone in the round is refunded in full, reason 3, whether or not the square is the top one", async () => {
      // On the top square.
      let r = await x.freshRound();
      await x.enter(a, r, [5], [E(2)]);
      await x.toSettle(r);
      let tx = x.settle(r, prices(5));
      await expect(tx).to.emit(grid, "Voided").withArgs(r, 3);
      await expect(tx).to.not.emit(grid, "Settled");
      let R = await grid.rounds(r);
      expect([R.state, R.top, R.players]).to.deep.equal([2n, 5n, 1n]);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2));
      // Not on the top square.
      r = await x.freshRound();
      await x.enter(a, r, [5], [E(2)]);
      await x.toSettle(r);
      await expect(x.settle(r, prices(9))).to.emit(grid, "Voided").withArgs(r, 3);
      R = await grid.rounds(r);
      expect([R.state, R.top]).to.deep.equal([2n, 9n]);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2));
      // On several squares, in several entries, one of them the top: still one player, still no fee on anything.
      r = await x.freshRound();
      await x.enter(a, r, [1, 2], [E(2), E(1)]);
      await x.enter(a, r, [3], [E(1)]);
      await x.toSettle(r);
      await expect(x.settle(r, prices(2))).to.emit(grid, "Voided").withArgs(r, 3);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(4));
      expect(await grid.jackpot()).to.equal(0);
      expect(await grid.treasuryOwed()).to.equal(0);
      expect(await x.balance()).to.equal(0);
    });

    it("a player alone on a hitting candle gets the stake back and no more", async () => {
      await grid.setJackpot(10, 2);
      await grid.seedJackpot({ value: E(4) });
      const r = await x.freshRound();
      await x.enter(a, r, [5, 6], [E(1), E(1)]);
      await x.toSettle(r);
      await expect(x.settle(r, withHash(r, prices(5), 10, true))).to.emit(grid, "Voided").withArgs(r, 3);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2));
      expect(await grid.jackpot()).to.equal(E(4));
    });

    it("a player alone with every market flat is voided as alone, reason 3, with no FlatPrices event", async () => {
      // The contract checks for a lone player before it looks at who is backed, so reason 3 comes first.
      const r = await x.freshRound();
      await x.enter(a, r, [5], [E(1)]);
      await x.toSettle(r);
      const flat = Array(25).fill(P);
      const tx = x.settle(r, [flat, flat]);
      await expect(tx).to.emit(grid, "Voided").withArgs(r, 3);
      await expect(tx).to.not.emit(grid, "FlatPrices");
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1));
    });

    it("a second player turns the refund into an ordinary round", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [5], [E(2)]);
      await x.lastSecond(r);
      await x.enter(d, r, [4], [MIN]);
      await x.toSettle(r);
      // Square 4 scores higher. It takes 0.001 from square 5, the fee is 0.0001, and it is paid 0.001 + 0.0009.
      // Square 5 has 1.999 back: the fee is on the 0.001 that changed hands, not on the 2 HYPE.
      await x.settle(r, candle({ 4: 50, 5: 20 }));
      expect((await grid.rounds(r)).fee).to.equal(E(0.0001));
      await expect(grid.connect(d).claim([r])).to.changeEtherBalance(d, E(0.0019));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1.999)); // alone, a would have had 2 back
    });

    it("AS DESIGNED, to be said to players: a wallet's own squares play each other once a second wallet is in the round, and it pays the fee on that", async () => {
      // Alone, a wallet on three squares is refunded whatever happens. With one more wallet in the round the three
      // squares are three squares: the one that wins takes from the other two, and the fee is charged on it. The
      // contract matches squares, not wallets, and cannot tell that both sides of that are the same player.
      const play = async (candleOf) => {
        const r = await x.freshRound();
        await x.enter(a, r, [5, 6, 7], [E(1), E(1), E(1)]);
        await x.lastSecond(r);
        await x.enter(d, r, [4], [MIN]); // the minimum on a fourth square, from any second wallet
        await x.toSettle(r);
        await x.settle(r, candleOf);
        return [await grid.rounds(r), await grid.owed(a.address, [r]), await grid.owed(d.address, [r])];
      };
      // One of a's squares wins: it takes 1 from each of a's other two and 0.001 from the fourth. Fee 0.2001.
      let [R, gotA, gotD] = await play(candle({ 5: 50, 6: 30, 7: 20, 4: 10 }));
      expect([R.winner, R.fee, gotA, gotD]).to.deep.equal([5n, E(0.2001), E(2.8009), 0n]); // a is down 0.1991 on 3 staked
      // The fourth square wins: it takes 0.001 from each of a's three. Fee 0.0003. a has 2.997 back.
      [R, gotA, gotD] = await play(candle({ 4: 50, 5: 30, 6: 20, 7: 10 }));
      expect([R.winner, R.fee, gotA, gotD]).to.deep.equal([4n, E(0.0003), E(2.997), E(0.0037)]);
      // So whoever receives the fees gains from being that second wallet when a lone player has spread over several
      // squares: 80% of 0.2001 in three finishing orders out of four here, for 0.001 at risk. On a lone player's
      // single square there is nothing to gain (see the test above: the fee is a tenth of the 0.001).
    });

    it("lets the keeper void only once the measuring minute is over", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly"); // still open
      await x.roundAt(r + 1n); // measuring minute: still not voidable, and no longer open for entries
      await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
      await expect(x.enter(a, r, [0], [E(2)])).to.be.revertedWithCustomError(grid, "WrongRound");
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n - 1n);
      await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n);
      await expect(grid.connect(keeper).voidRound(r)).to.emit(grid, "Voided").withArgs(r, 0);
      await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "NotPending");
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1));
      await expect(x.enter(a, r, [0], [E(2)])).to.be.revertedWithCustomError(grid, "WrongRound"); // no stake can go into a dead round
      expect(await x.balance()).to.equal(0);
    });

    it("the keeper can cancel a round after seeing the result (accepted: it is trusted, and a void refunds everyone)", async () => {
      const r = await x.freshRound();
      await x.enter(d, r, [0], [E(2)]);
      await x.enter(a, r, [1], [E(2)]);
      await x.toSettle(r);
      await expect(grid.connect(keeper).voidRound(r)).to.emit(grid, "Voided").withArgs(r, 0);
      await expect(grid.connect(d).claim([r])).to.changeEtherBalance(d, E(2));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(2));
    });

    it("lets anyone refund a round the keeper left for an hour, after which it cannot be settled", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      await expect(grid.connect(a).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n + 3599n);
      await expect(grid.connect(a).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n + 3600n);
      await expect(x.settle(r, prices(0))).to.be.revertedWithCustomError(grid, "TooLate");
      await expect(grid.connect(a).voidRound(r)).to.emit(grid, "Voided").withArgs(r, 2);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1));
      await expect(x.settle(r, prices(0))).to.be.revertedWithCustomError(grid, "TooLate");
    });
  });

  describe("who and when", () => {
    it("only the keeper settles, only after the measuring minute, only once", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      const [o, cl] = prices(0);
      await expect(x.settle(r, [o, cl])).to.be.revertedWithCustomError(grid, "TooEarly");
      await x.toSettle(r);
      await expect(grid.connect(a).settle(r, o, cl)).to.be.revertedWithCustomError(grid, "NotKeeper");
      await expect(grid.connect(owner).settle(r, o, cl)).to.be.revertedWithCustomError(grid, "NotKeeper");
      const bad = o.slice(); bad[9] = 0n;
      await expect(x.settle(r, [bad, cl])).to.be.revertedWithCustomError(grid, "BadInput");
      const badClose = cl.slice(); badClose[24] = 0n;
      await expect(x.settle(r, [o, badClose])).to.be.revertedWithCustomError(grid, "BadInput");
      await expect(x.settle(r + 1n, [o, cl])).to.be.reverted; // empty or too early
      await x.settle(r, [o, cl]);
      await expect(x.settle(r, [o, cl])).to.be.revertedWithCustomError(grid, "NotPending");
      await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "NotPending");
    });

    it("a zero price is refused even when the round has a single player", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.toSettle(r);
      const [o, cl] = prices(0);
      const bad = o.slice(); bad[20] = 0n;
      await expect(x.settle(r, [bad, cl])).to.be.revertedWithCustomError(grid, "BadInput");
      expect((await grid.rounds(r)).state).to.equal(0);
    });

    it("round edges are exact to the second: entries, cutoff, settle, keeper void, public refund", async () => {
      const r = await x.freshRound();
      await time.setNextBlockTimestamp(g + (r + 1n) * 60n - 6n);
      await expect(x.enter(a, r, [0], [E(1)])).to.emit(grid, "Entered").withArgs(r, a.address, [0], [E(1)]);
      await time.setNextBlockTimestamp(g + (r + 1n) * 60n - 5n);
      await expect(x.enter(a, r, [0], [E(1)])).to.be.revertedWithCustomError(grid, "Closed");
      await time.setNextBlockTimestamp(g + (r + 1n) * 60n);
      await expect(x.enter(b, r + 1n, [0], [E(1)])).to.emit(grid, "Entered").withArgs(r + 1n, b.address, [0], [E(1)]);

      await time.setNextBlockTimestamp(g + (r + 2n) * 60n - 1n);
      await expect(x.settle(r, prices(0))).to.be.revertedWithCustomError(grid, "TooEarly");
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n);
      await x.settle(r, prices(0)); // a alone: refunded
      expect((await grid.rounds(r)).state).to.equal(2);

      await time.setNextBlockTimestamp(g + (r + 3n) * 60n + 3600n - 1n);
      await expect(grid.connect(c).voidRound(r + 1n)).to.be.revertedWithCustomError(grid, "TooEarly");
      await time.setNextBlockTimestamp(g + (r + 3n) * 60n + 3600n);
      await expect(grid.connect(c).voidRound(r + 1n)).to.emit(grid, "Voided").withArgs(r + 1n, 2);
      await expect(grid.connect(b).claim([r + 1n])).to.changeEtherBalance(b, E(1));
      // Rounds that were never entered cannot be voided or settled, whoever asks.
      await expect(grid.connect(keeper).voidRound(r + 2n)).to.be.revertedWithCustomError(grid, "BadInput");
      await time.increase(120);
      await expect(grid.connect(c).voidRound(r + 2n)).to.be.revertedWithCustomError(grid, "BadInput");
      await expect(x.settle(r + 2n, prices(0))).to.be.reverted;
      await expect(grid.connect(keeper).voidRound(2n ** 255n)).to.be.reverted; // overflow in the time check, a clean revert
    });

    it("the keeper can settle up to the last second before the refund opens, and not after", async () => {
      let r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n + 3599n);
      await x.settle(r, prices(0));
      expect((await grid.rounds(r)).state).to.equal(1);
      r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n + 3600n);
      await expect(x.settle(r, prices(0))).to.be.revertedWithCustomError(grid, "TooLate");
      await expect(grid.connect(b).voidRound(r)).to.emit(grid, "Voided").withArgs(r, 2);
    });

    it("pause stops entries only; claims, settle, refunds and fee payout keep working", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      const r2 = await x.freshRound();
      await x.enter(a, r2, [0], [E(1)]);
      await grid.setPaused(true);
      await expect(x.enter(a, r2, [0], [E(1)])).to.be.revertedWithCustomError(grid, "Paused");
      await x.toSettle(r2);
      await x.settle(r, prices(0));
      await grid.connect(keeper).voidRound(r2);
      await expect(grid.connect(a).claim([r, r2, r, r2])).to.changeEtherBalance(a, E(2.9)); // repeats in the list pay once
      await expect(grid.payTreasury()).to.changeEtherBalance(treasury, E(0.08));
    });
  });

  describe("score arithmetic", () => {
    it("no overflow at the largest prices and smallest handicap, and a score that floors to zero does not win", async () => {
      // Largest possible numerator: open 1, close 2^64-1, against the smallest handicap the contract takes.
      let r = await x.withCard(Array(25).fill(1000));
      await x.enter(a, r, [24], [E(1)]);
      await x.enter(b, r, [0], [E(1)]);
      await x.toSettle(r);
      let o = Array(25).fill(1n), cl = Array(25).fill(1n);
      cl[24] = U64;
      await x.settle(r, [o, cl]);
      let R = await grid.rounds(r);
      expect([R.winner, R.top, R.winOpen, R.winClose]).to.deep.equal([24n, 24n, 1n, U64]);

      // A one tick move on a price near 2^64 against the largest handicap floors to zero: the round is voided, not mis-paid.
      r = await x.withCard(Array(25).fill(4294967295));
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      o = Array(25).fill(U64); cl = Array(25).fill(U64);
      cl[0] = U64 - 1n;
      await expect(x.settle(r, [o, cl])).to.emit(grid, "Voided").withArgs(r, 1);
      // The same one tick move at a real price (BTC near 100,000 with a 1 dollar tick) is far from the floor.
      r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      o = Array(25).fill(100000n * 10n ** 8n); cl = o.slice();
      cl[0] = o[0] + 10n ** 8n;
      await x.settle(r, [o, cl]);
      R = await grid.rounds(r);
      expect([R.state, R.winner]).to.deep.equal([1n, 0n]);
    });

    it("the score is the move over the open over the handicap, in whole numbers, and picks the same squares as plain arithmetic", async () => {
      let seed = 987654321n;
      const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return (seed >> 11n) % BigInt(n); };
      for (let k = 0; k < 12; k++) {
        const caps = Array.from({ length: 25 }, () => Number(1000n + rand(400000)));
        const r = await x.withCard(caps);
        const mine = [Number(rand(25)), Number(rand(25)), Number(rand(25))];
        await x.enter(a, r, [mine[0]], [E(1)]);
        await x.enter(b, r, [mine[1], mine[2]], [E(1), E(1)]);
        await x.toSettle(r);
        const o = Array.from({ length: 25 }, () => 10n ** (2n + rand(12)) + rand(100000));
        const cl = o.map((v) => { const m = (v * rand(200)) / 10000n; return rand(2) ? v + m : (v - m > 0n ? v - m : v); });
        const score = o.map((v, i) => ((cl[i] > v ? cl[i] - v : v - cl[i]) * 10n ** 26n) / v / BigInt(caps[i]));
        let top = 0, win = -1;
        for (let i = 0; i < 25; i++) {
          if (score[i] > score[top]) top = i;
          if (mine.includes(i) && (win < 0 || score[i] > score[win])) win = i;
        }
        await x.settle(r, [o, cl]);
        const R = await grid.rounds(r);
        expect(R.top, "top").to.equal(top);
        if (score[win] === 0n) expect(R.state).to.equal(2);
        else {
          expect(R.state).to.equal(1);
          expect(R.winner, "winner").to.equal(win);
          expect([R.winOpen, R.winClose]).to.deep.equal([o[win], cl[win]]);
        }
      }
    });
  });
});
