// Grid v2: the jackpot. Part of every fee feeds it. A round whose price hash lands on 0 pays its winning square
// from it, at most jackpotMult times that round's own fee and at most jackpotMult times the stake on the winning
// square. The fee comes out of what the winning square took, so the winners are the ones who paid it. The settings
// guard keeps what a round can expect from the jackpot no larger than what the same round paid in.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, P, ALL, MIN, jackpotHash, sum, prices, candle, withHash, setup } = require("./shared");

const ZERO = Array(25).fill(0n);
const paysOf = (some) => { const out = ZERO.slice(); for (const [i, v] of Object.entries(some)) out[Number(i)] = v; return out; };

describe("Grid v2: jackpot", function () {
  this.timeout(900000);
  let x, grid, g, owner, keeper, treasury, a, b, c, d;

  beforeEach(async () => {
    x = await setup({ jackpot: true }); // settings exactly as shipped: 1 in 1000, 200 x the fee, 20% of the fee
    ({ grid, g, owner, keeper, treasury, a, b, c, d } = x);
  });

  it("a hit pays the winning square 200 times the round's fee, or the whole jackpot if that is less", async () => {
    await expect(grid.connect(d).seedJackpot({ value: E(50) })).to.emit(grid, "JackpotSeeded").withArgs(d.address, E(50));
    await expect(grid.seedJackpot({ value: 0 })).to.be.revertedWithCustomError(grid, "BadInput");
    // Each round: 1 on square 3, which wins, 1 on square 4. Fee 0.1, of which 0.02 joins the jackpot before the draw.
    // 200 x 0.1 = 20 is the most a hit can pay.
    const want = [
      [E(20), E(30.02)],    // 50.02 there, 20 paid
      [E(20), E(10.04)],    // 30.04 there, 20 paid
      [E(10.06), 0n],       // 10.06 there, all of it paid
      [E(0.02), 0n],        // only this round's own 0.02 there
    ];
    for (const [paid, left] of want) {
      const r = await x.freshRound();
      await x.enter(a, r, [3], [E(1)]);
      await x.enter(b, r, [4], [E(1)]);
      await x.toSettle(r);
      const oc = withHash(r, candle({ 3: 50, 4: 10 }), 1000, true);
      await expect(x.settle(r, oc)).to.emit(grid, "Settled")
        .withArgs(r, 3, 3, E(2), E(0.1), E(0.02), paid, paysOf({ 3: E(1.9) + paid }), oc[0], oc[1]);
      const R = await grid.rounds(r);
      expect([R.jackpotPaid, R.paid, R.fee, R.paidTiles]).to.deep.equal([paid, E(1.9) + paid, E(0.1), 1n]);
      expect(await grid.jackpot()).to.equal(left);
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1.9) + paid);
      expect(await grid.owed(b.address, [r])).to.equal(0);
    }
    // All that is left in the contract is the treasury's share of four fees.
    expect(await x.balance()).to.equal(E(0.32));
    expect(await grid.treasuryOwed()).to.equal(E(0.32));
  });

  it("no hit, no payout: the fee share just adds up", async () => {
    await grid.seedJackpot({ value: E(5) });
    const r = await x.freshRound();
    await x.enter(a, r, [3], [E(1)]);
    await x.enter(b, r, [4], [E(1)]);
    await x.toSettle(r);
    const oc = withHash(r, candle({ 3: 50, 4: 10 }), 1000, false);
    await expect(x.settle(r, oc)).to.emit(grid, "Settled")
      .withArgs(r, 3, 3, E(2), E(0.1), E(0.02), 0, paysOf({ 3: E(1.9) }), oc[0], oc[1]);
    expect(await grid.jackpot()).to.equal(E(5.02));
  });

  it("the jackpot goes to the winning square only, also when another square has stake back", async () => {
    await grid.setJackpot(10, 2);
    await grid.seedJackpot({ value: E(1) });
    const r = await x.freshRound();
    await x.enter(a, r, [3], [MIN]);
    await x.enter(b, r, [4], [E(1)]);
    await x.enter(c, r, [4], [E(1)]);
    await x.toSettle(r);
    const oc = withHash(r, candle({ 3: 50, 4: 10 }), 10, true);
    // Square 3 takes 0.001 from square 4. Fee 0.0001 (0.00002 to the jackpot). Square 3 is paid 0.001 + 0.0009.
    // Square 4 has 1.999 back. The hit pays 2 x 0.0001 = 0.0002, all of it to square 3.
    await expect(x.settle(r, oc)).to.emit(grid, "Settled")
      .withArgs(r, 3, 3, E(2.001), E(0.0001), E(0.00002), E(0.0002), paysOf({ 3: E(0.0021), 4: E(1.999) }), oc[0], oc[1]);
    const R = await grid.rounds(r);
    expect([R.jackpotPaid, R.paid, R.paidTiles]).to.deep.equal([E(0.0002), E(2.0011), 2n]);
    expect(await grid.jackpot()).to.equal(E(0.99982));
    await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.0021));
    await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(0.9995));
    await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(0.9995));
  });

  it("a hit pays at most jackpotMult times the stake on the winning square, however many squares it took from", async () => {
    await grid.setJackpot(10, 2);
    await grid.seedJackpot({ value: E(5) });
    // The minimum on the winning square against 24 squares of 0.1.
    let r = await x.freshRound();
    await x.enter(a, r, [0], [MIN]);
    await x.enter(b, r, ALL.slice(1), ALL.slice(1).map(() => E(0.1)));
    await x.toSettle(r);
    let oc = withHash(r, candle({ 0: 50, 1: 10 }), 10, true);
    // Square 0 takes 0.001 from each of 24 squares: 0.024. Fee 0.0024 (0.00048 to the jackpot). 2 x the fee is
    // 0.0048. 2 x the winning stake is 0.002, and that is what the hit pays. Square 0: 0.001 + 0.0216 + 0.002.
    await x.settle(r, oc);
    let R = await grid.rounds(r);
    expect([R.winner, R.fee, R.jackpotPaid]).to.deep.equal([0n, E(0.0024), E(0.002)]);
    expect(await grid.jackpot()).to.equal(E(5) + E(0.00048) - E(0.002));
    await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.0246));
    // Exactly at the line: ten squares against it. The fee is a tenth of ten stakes, one stake, so both limits are the same.
    r = await x.freshRound();
    await x.enter(a, r, [0], [E(0.01)]);
    await x.enter(b, r, ALL.slice(1, 11), ALL.slice(1, 11).map(() => E(0.1)));
    await x.toSettle(r);
    oc = withHash(r, candle({ 0: 50, 1: 10 }), 10, true);
    await x.settle(r, oc);
    R = await grid.rounds(r);
    expect([R.fee, R.jackpotPaid]).to.deep.equal([E(0.01), E(0.02)]);
    // One square more against it and the fee is past the stake: the hit stays at 2 x the stake.
    r = await x.freshRound();
    await x.enter(a, r, [0], [E(0.01)]);
    await x.enter(b, r, ALL.slice(1, 12), ALL.slice(1, 12).map(() => E(0.1)));
    await x.toSettle(r);
    oc = withHash(r, candle({ 0: 50, 1: 10 }), 10, true);
    await x.settle(r, oc);
    R = await grid.rounds(r);
    expect([R.fee, R.jackpotPaid]).to.deep.equal([E(0.011), E(0.02)]);
  });

  it("the winning square's backers share a hit in proportion to their stakes", async () => {
    await grid.setJackpot(10, 2);
    await grid.seedJackpot({ value: E(1) });
    const r = await x.freshRound();
    await x.enter(a, r, [3], [E(0.25)]);
    await x.enter(b, r, [3], [E(0.75)]);
    await x.enter(c, r, [4], [E(2)]);
    await x.toSettle(r);
    // Square 3 (1 on it) takes 1 from square 4. Fee 0.1. The hit adds 2 x 0.1 = 0.2. Square 3 is paid 1 + 0.9 + 0.2 = 2.1.
    // Square 4 has 1 back.
    await x.settle(r, withHash(r, candle({ 3: 50, 4: 10 }), 10, true));
    expect((await grid.rounds(r)).paid).to.equal(E(3.1));
    await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(0.525));
    await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(1.575));
    await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(1));
  });

  it("no hit when the fee is 0: nothing taken in the round, or a fee setting of 0", async () => {
    await grid.setJackpot(10, 2);
    await grid.seedJackpot({ value: E(2) });
    // Everyone on one square: nothing is taken, so there is no fee and no draw.
    let r = await x.freshRound();
    await x.enter(a, r, [3], [E(1)]);
    await x.enter(b, r, [3], [E(1)]);
    await x.toSettle(r);
    await x.settle(r, withHash(r, candle({ 3: 50 }), 10, true));
    let R = await grid.rounds(r);
    expect([R.state, R.fee, R.jackpotPaid, R.paid]).to.deep.equal([1n, 0n, 0n, E(2)]);
    expect(await grid.jackpot()).to.equal(E(2));
    // The fee switched off altogether: stakes change hands, the jackpot does not move.
    await grid.setFee(0, 2000);
    r = await x.freshRound();
    await x.enter(a, r, [3], [E(1)]);
    await x.enter(b, r, [4], [E(1)]);
    await x.toSettle(r);
    await x.settle(r, withHash(r, candle({ 3: 50, 4: 10 }), 10, true));
    R = await grid.rounds(r);
    expect([R.fee, R.jackpotPaid, R.paid]).to.deep.equal([0n, 0n, E(2)]);
    expect(await grid.jackpot()).to.equal(E(2));
    expect(await grid.treasuryOwed()).to.equal(0);
  });

  it("jackpotMult 0 switches the payout off, and an empty jackpot pays nothing", async () => {
    await grid.setJackpot(10, 0);
    await grid.seedJackpot({ value: E(2) });
    let r = await x.freshRound();
    await x.enter(a, r, [3], [E(1)]);
    await x.enter(b, r, [4], [E(1)]);
    await x.toSettle(r);
    await x.settle(r, withHash(r, candle({ 3: 50, 4: 10 }), 10, true));
    expect((await grid.rounds(r)).jackpotPaid).to.equal(0);
    expect(await grid.jackpot()).to.equal(E(2.02));
    // No share of the fee to the jackpot and nothing in it: a hit has nothing to pay.
    x = await setup({ jackpot: true });
    ({ grid, a, b } = x);
    await grid.setJackpot(1000, 0);
    await grid.setFee(1000, 0);
    r = await x.freshRound();
    await x.enter(a, r, [3], [E(1)]);
    await x.enter(b, r, [4], [E(1)]);
    await x.toSettle(r);
    await x.settle(r, withHash(r, candle({ 3: 50, 4: 10 }), 1000, true));
    expect((await grid.rounds(r)).jackpotPaid).to.equal(0);
    expect(await grid.jackpot()).to.equal(0);
    expect(await grid.treasuryOwed()).to.equal(E(0.1)); // the whole fee
  });

  it("the hash is keccak256(abi.encode(round, opens, closes)), and one unit in one price changes it", async () => {
    await grid.setJackpot(10, 2);
    await grid.seedJackpot({ value: E(1) });
    let hits = 0, misses = 0;
    for (let k = 0; k < 12; k++) {
      const r = await x.freshRound();
      await x.enter(a, r, [3], [E(1)]);
      await x.enter(b, r, [4], [E(1)]);
      await x.toSettle(r);
      const [o, cl] = candle({ 3: 50, 4: 10 });
      cl[11] = P + BigInt(k); // a different candle each time, taken as it comes
      const hit = jackpotHash(r, o, cl) % 10n === 0n;
      await x.settle(r, [o, cl]);
      expect((await grid.rounds(r)).jackpotPaid > 0n, "round " + k).to.equal(hit);
      const cl2 = cl.slice(); cl2[17] += 1n;
      expect(jackpotHash(r, o, cl2)).to.not.equal(jackpotHash(r, o, cl));
      if (hit) hits++; else misses++;
    }
    expect(hits + misses).to.equal(12);
  });

  it("the guard: jackpotMult x 10000 may not exceed jackpotOdds x jackpotShareBps, and the odds are at least 1 in 10", async () => {
    const terms = async () => [await grid.feeBps(), await grid.jackpotShareBps(), await grid.jackpotOdds(), await grid.jackpotMult()];
    const shipped = [1000n, 2000n, 1000n, 200n];
    expect(await terms()).to.deep.equal(shipped);
    // setJackpot. 200 is the most the shipped odds and share allow, 1000 the shortest odds for 200.
    await expect(grid.setJackpot(1000, 201)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setJackpot(999, 200)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setJackpot(10, 3)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setJackpot(9, 0)).to.be.revertedWithCustomError(grid, "BadInput");   // odds under 10, even with the payout off
    await expect(grid.setJackpot(0, 0)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setJackpot(4294967295, 65535)).to.emit(grid, "Setting").withArgs("jackpotMult", 65535); // long odds allow a large multiple
    await expect(grid.setJackpot(10, 2)).to.emit(grid, "Setting").withArgs("jackpotOdds", 10);
    await grid.setJackpot(1005, 201);
    await grid.setJackpot(1000, 200);
    await expect(grid.connect(a).setJackpot(1000, 100)).to.be.revertedWithCustomError(grid, "NotOwner");
    // setFee re-checks it: a smaller share of the fee to the jackpot needs a smaller multiple first.
    await expect(grid.setFee(1000, 1999)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setFee(1000, 0)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setFee(1500, 1000)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setFee(1501, 2000)).to.be.revertedWithCustomError(grid, "BadInput"); // the fee cap still holds
    await expect(grid.setFee(1000, 10001)).to.be.revertedWithCustomError(grid, "BadInput");
    expect(await terms(), "refused calls changed nothing").to.deep.equal(shipped);
    await grid.setFee(1000, 2001);
    await grid.setFee(0, 2000);     // the size of the fee is not part of the rule: with no fee a hit pays nothing anyway
    await grid.setFee(1500, 10000);
    await grid.setJackpot(10, 10);  // with the whole fee going to the jackpot, 1 in 10 may pay 10 x
    await expect(grid.setJackpot(10, 11)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setFee(1500, 9999)).to.be.revertedWithCustomError(grid, "BadInput");
    // No share to the jackpot is possible only with the payout switched off.
    await grid.setJackpot(10, 0);
    await grid.setFee(1000, 0);
    await expect(grid.setJackpot(4294967295, 1)).to.be.revertedWithCustomError(grid, "BadInput");
    expect(await terms()).to.deep.equal([1000n, 0n, 10n, 0n]);
  });

  it("self play: 2000 rounds of two colluding wallets that also own the treasury cannot expect to come out ahead", async () => {
    // The loosest terms the guard allows with the shipped 20% share, at the shortest odds, so that a sample of 2000
    // rounds holds about 200 hits: 1 in 10, 2 x the fee. (The shipped 1 in 1000 at 200 x is the same point of the
    // rule, mult x 10000 == odds x share, with two hits expected in 2000 rounds.)
    // Best case for the pair: the treasury is theirs, so its share of every fee comes back, and the jackpot is seeded
    // with 1000 HYPE of other people's money, so a hit is never short.
    // QUICK=1 plays 200 rounds instead, for a fast run while working. It says so in its output.
    const ODDS = 10n, MULT = 2n, ROUNDS = process.env.QUICK ? 200 : 2000;
    await grid.setJackpot(ODDS, MULT);
    await grid.setTreasury(c.address);
    const SEED = E(1000);
    await grid.connect(d).seedJackpot({ value: SEED });
    let seed = 20261201n;
    const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((seed >> 20n) % BigInt(n)); };
    const gas = { gasLimit: 1500000 };

    let staked = 0n, fees = 0n, toJackpot = 0n, hitPaid = 0n, hits = 0, couldHit = 0n, noFee = 0, sumSq = 0;
    const rounds = [];
    let before = await grid.jackpot();
    for (let k = 0; k < ROUNDS; k++) {
      const r = 10n + 3n * BigInt(k); // fixed round numbers, so every hash is the same on every run
      await time.setNextBlockTimestamp(g + r * 60n); // the first entry is mined at the start of the round
      // Each wallet backs one to three squares with 0.01 to 0.8 HYPE each, inside the shipped pot limit of 5.
      // Whole hundredths, so no fee is ever rounded.
      for (const who of [a, b]) {
        const tiles = Array.from({ length: 1 + rand(3) }, () => rand(6));
        const amounts = tiles.map(() => E(1 + rand(80)) / 100n);
        await grid.connect(who).enter(r, tiles, amounts, { value: sum(amounts), ...gas });
        staked += sum(amounts);
      }
      // An honest looking candle: every market moves by its own random amount. The hash is taken as it comes.
      const o = Array(25).fill(P);
      const cl = o.map((v) => v + BigInt(rand(2000000)) - 1000000n);
      await time.setNextBlockTimestamp(g + (r + 2n) * 60n); // settled the second the measuring minute ends
      const rc = await (await grid.connect(keeper).settle(r, o, cl, gas)).wait();
      const ev = x.logs(rc).find((l) => l.name === "Settled");
      if (!ev) throw new Error("round " + k + " was not settled");
      const fee = ev.args.fee, toJ = ev.args.toJackpot, paid = ev.args.jackpotPaid;
      expect(toJ * 5n, "a fifth of the fee").to.equal(fee);
      // What a hit would pay in this round, whether or not it came. With at most six squares backed the fee is
      // at most half the winning stake, so the limit of MULT times the winning stake is never the smaller one here.
      const pot = before + toJ;
      const most = fee * MULT < pot ? fee * MULT : pot;
      const hashHits = jackpotHash(r, o, cl) % ODDS === 0n;
      expect(paid, "round " + k).to.equal(hashHits ? most : 0n);
      before = await grid.jackpot();
      expect(before, "round " + k).to.equal(pot - paid);
      // Per round, exactly: one chance in ODDS of `most`, against toJ paid in for certain.
      expect(most <= toJ * ODDS, "a round cannot expect more from the jackpot than it paid in").to.equal(true);
      fees += fee; toJackpot += toJ; couldHit += most; hitPaid += paid;
      sumSq += Number(ethers.formatEther(most)) ** 2;
      if (paid > 0n) hits++;
      if (fee === 0n) noFee++;
      rounds.push(r);
    }

    // Everything out: both wallets claim every round, and the treasury (their third wallet) is paid.
    const start = await x.balance();
    for (let i = 0; i < rounds.length; i += 150) {
      for (const who of [a, b]) {
        const some = rounds.slice(i, i + 150);
        if ((await grid.owed(who.address, some)) > 0n) await grid.connect(who).claim(some, { gasLimit: 16000000 });
      }
    }
    const claimedOut = start - (await x.balance());
    const treasuryShare = await grid.treasuryOwed();
    expect(treasuryShare).to.equal(fees - toJackpot);
    await expect(grid.payTreasury()).to.changeEtherBalance(c, treasuryShare);
    const left = await x.balance();
    const dust = left - (await grid.jackpot());
    expect(dust).to.be.gte(0n);

    // 1. The books. What the three wallets got back, against what they put in.
    const result = claimedOut + treasuryShare - staked;
    expect(result, "result is the jackpot paid less the jackpot share of the fees, less rounding dust").to.equal(hitPaid - toJackpot - dust);
    expect(await grid.jackpot()).to.equal(SEED + toJackpot - hitPaid);

    // 2. The expectation, exact. Each round gives one chance in ODDS of what a hit would pay. Summed over the
    // rounds actually played, with the pot never short: expected jackpot income == jackpot share paid in. Zero gain.
    expect(couldHit, "expected income x ODDS").to.equal(toJackpot * ODDS);
    // Without the treasury (anyone who is not the owner) the pair is down the other 80% of every fee as well.
    const resultOutsider = result - treasuryShare;
    expect(resultOutsider < 0n).to.equal(true);

    // 3. The sample. The realised result differs from the expected zero only by the luck of the hits, and stays
    // inside four standard deviations of it. Each round is one draw that pays `most` with chance 1 in 10, so the
    // variance of the total is the sum of most squared times 0.1 x 0.9.
    const f = (v) => Number(ethers.formatEther(v)).toFixed(3);
    const sd = Math.sqrt(0.09 * sumSq);
    expect(Math.abs(Number(ethers.formatEther(hitPaid - toJackpot)))).to.be.lt(4 * sd);
    expect(hits).to.be.gt(ROUNDS * 0.07).and.lt(ROUNDS * 0.13); // about one round in ten
    if (process.env.QUICK) console.log("      QUICK run: " + ROUNDS + " rounds, not the full 2000");
    console.log("      " + ROUNDS + " rounds, " + f(staked) + " HYPE staked, fees " + f(fees) + " (" + f(toJackpot) + " to the jackpot, " + f(treasuryShare) + " back through the treasury)");
    console.log("      hits " + hits + " (" + ROUNDS / 10 + " expected), jackpot paid " + f(hitPaid) + ", expected " + f(couldHit / ODDS) + ", rounds without a fee " + noFee);
    console.log("      result owning the treasury " + f(result) + " HYPE (expected 0, one standard deviation " + sd.toFixed(3) + "), result without it " + f(resultOutsider) + " HYPE, dust " + dust + " wei");
  });

  it("self play with nobody else's money in the jackpot can only lose: the pair never gets back more than it put in", async () => {
    const ODDS = 10n, MULT = 2n;
    await grid.setJackpot(ODDS, MULT);
    await grid.setTreasury(c.address);
    let seed = 77n;
    const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((seed >> 20n) % BigInt(n)); };
    let staked = 0n;
    const rounds = [];
    for (let k = 0; k < 150; k++) {
      const r = await x.roundAt(10n + 3n * BigInt(k));
      const sa = E(1 + rand(200)) / 100n, sb = E(1 + rand(200)) / 100n;
      await x.enter(a, r, [rand(3)], [sa]);
      await x.enter(b, r, [3 + rand(3)], [sb]);
      staked += sa + sb;
      await x.toSettle(r);
      const o = Array(25).fill(P);
      // Every third round is made a hit, far more often than the odds give: the jackpot still holds only their own fees.
      let oc = [o, o.map((v) => v + BigInt(rand(2000000)) - 1000000n)];
      if (k % 3 === 0) oc = withHash(r, oc, ODDS, true, 24);
      await x.settle(r, oc);
      rounds.push(r);
      expect(await x.balance(), "after round " + k).to.be.gte((await grid.jackpot()) + (await grid.treasuryOwed()));
    }
    const before = await x.balance();
    await grid.connect(a).claim(rounds);
    await grid.connect(b).claim(rounds);
    await grid.payTreasury();
    const got = before - (await x.balance());
    expect(got <= staked).to.equal(true);
    expect(staked - got).to.equal(await x.balance()); // what they are short is exactly what still sits in the contract
    expect((await x.balance()) - (await grid.jackpot())).to.be.lt(BigInt(rounds.length) * 2n); // jackpot plus claim dust
  });

  it("the shipped terms are the same point of the rule: per HYPE taken, 0.02 goes in and 0.02 is the most a round can expect back", async () => {
    // Exact, from the formula, for any round in which the winning square takes L under the shipped terms:
    //   fee = L / 10, into the jackpot = fee / 5 = L / 50, a hit pays at most 200 x fee = 20 L, one round in 1000.
    //   Expected from the jackpot: at most 20 L / 1000 = L / 50. The same L / 50 that went in.
    // So two wallets playing each other lose the treasury's 80% of the fee each round (0.08 per HYPE taken) and get
    // back, on average, at most the 0.02 they added to the jackpot. An owner who gets the 80% back breaks even at best.
    // The second limit, 200 x the stake on the winning square, can only make a hit smaller.
    const L = E(1);
    const fee = (L * (await grid.feeBps())) / 10000n;
    const into = (fee * (await grid.jackpotShareBps())) / 10000n;
    const most = fee * (await grid.jackpotMult());
    const odds = await grid.jackpotOdds();
    expect(into).to.equal(E(0.02));
    expect(most).to.equal(E(20));
    expect(most <= into * odds).to.equal(true);
    expect(most).to.equal(into * odds); // exactly on the line: no room to loosen either number
    // And the contract pays exactly that on a hit (first test of this file): 20 for a 0.1 fee.
  });
});
