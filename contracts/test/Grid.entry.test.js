// Grid v2: entries. What an entry may be, when it may arrive, the terms it fixes, the pot limit, the lists.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, MIN, prices, candle, withHash, setup } = require("./shared");

describe("Grid v2: entries", function () {
  let x, grid, g, owner, keeper, a, b, c;

  beforeEach(async () => {
    x = await setup();
    ({ grid, g, owner, keeper, a, b, c } = x);
  });

  it("ships with fee 10%, jackpot share 20%, odds 1 in 1000, jackpot 200 x the fee, a square taking at most 24 x its stake, minimum 0.001, pot limit 5", async () => {
    const F = await ethers.getContractFactory("Grid");
    const fresh = await F.deploy(keeper.address, x.treasury.address, COINS, CAPS);
    expect([await fresh.feeBps(), await fresh.jackpotShareBps(), await fresh.jackpotOdds(), await fresh.jackpotMult(), await fresh.winMult()])
      .to.deep.equal([1000n, 2000n, 1000n, 200n, 24n]);
    expect(await fresh.minStake()).to.equal(E(0.001));
    expect(await fresh.maxPot()).to.equal(E(5));
    expect(await fresh.paused()).to.equal(false);
    expect(await fresh.jackpot()).to.equal(0);
    expect(await fresh.treasuryOwed()).to.equal(0);
    expect((await fresh.genesis()) % 60n).to.equal(0);
    // The shipped jackpot terms sit exactly on the guard: 200 x 10000 == 1000 x 2000.
    expect((await fresh.jackpotMult()) * 10000n).to.equal((await fresh.jackpotOdds()) * (await fresh.jackpotShareBps()));
    await expect(F.deploy(ethers.ZeroAddress, x.treasury.address, COINS, CAPS)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(F.deploy(keeper.address, ethers.ZeroAddress, COINS, CAPS)).to.be.revertedWithCustomError(grid, "BadInput");
    const bad = CAPS.slice(); bad[7] = 999;
    await expect(F.deploy(keeper.address, x.treasury.address, COINS, bad)).to.be.revertedWithCustomError(grid, "BadInput");
  });

  it("takes entries and totals them per square", async () => {
    const r = await x.freshRound();
    await expect(x.enter(a, r, [0, 3], [E(1), E(2)])).to.emit(grid, "Entered").withArgs(r, a.address, [0, 3], [E(1), E(2)]);
    await x.enter(b, r, [3], [E(1)]);
    await x.enter(a, r, [5], [E(0.5)]);
    const tiles = await grid.tilesOf(r);
    expect(tiles[0]).to.equal(E(1));
    expect(tiles[3]).to.equal(E(3));
    expect(tiles[5]).to.equal(E(0.5));
    const R = await grid.rounds(r);
    expect(R.total).to.equal(E(4.5));
    expect(R.players).to.equal(2); // a entered twice and counts once
    expect(R.state).to.equal(0);
    expect((await grid.stakesOf(r, a.address))[3]).to.equal(E(2));
    expect(await grid.userTotal(r, a.address)).to.equal(E(3.5));
    expect(await grid.userTotal(r, b.address)).to.equal(E(1));
    expect(await x.balance()).to.equal(E(4.5));
    expect([...(await grid.paysOf(r))]).to.deep.equal(Array(25).fill(0n)); // nothing is paid until the round is settled
  });

  it("rejects bad entries", async () => {
    const r = await x.freshRound();
    await expect(grid.connect(a).enter(r, [25], [E(1)], { value: E(1) })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [1], [E(1)], { value: E(2) })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [1], [E(1)], { value: 0 })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [1], [1n], { value: 1n })).to.be.revertedWithCustomError(grid, "BadInput"); // under the minimum
    await expect(grid.connect(a).enter(r, [1, 2], [E(1), MIN - 1n], { value: E(1) + MIN - 1n })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [], [], { value: 0 })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [1, 2], [E(1)], { value: E(1) })).to.be.revertedWithCustomError(grid, "BadInput");
    await grid.setPaused(true);
    await expect(grid.connect(a).enter(r, [1], [E(1)], { value: E(1) })).to.be.revertedWithCustomError(grid, "Paused");
    await grid.setPaused(false);
    await x.enter(a, r, [1], [MIN]); // exactly the minimum is fine
    // A plain send is not an entry: the contract takes HYPE only through enter and seedJackpot.
    await expect(a.sendTransaction({ to: grid.target, value: E(1) })).to.be.reverted;
    expect(await x.balance()).to.equal(MIN);
  });

  it("the same square listed several times in one entry adds up, and the money must match to the wei", async () => {
    await grid.setMaxPot(0);
    const r = await x.freshRound();
    await x.enter(a, r, [4, 4, 4, 9], [E(1), E(2), E(3), E(1)]);
    expect((await grid.stakesOf(r, a.address))[4]).to.equal(E(6));
    expect((await grid.tilesOf(r))[4]).to.equal(E(6));
    expect(await grid.userTotal(r, a.address)).to.equal(E(7));
    expect((await grid.rounds(r)).players).to.equal(1);
    expect(await grid.roundCount(a.address)).to.equal(1);
    await expect(grid.connect(a).enter(r, [4, 4], [E(1), E(1)], { value: E(2) + 1n })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, [4, 4], [E(1), E(1)], { value: E(2) - 1n })).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(a).enter(r, Array(26).fill(1), Array(26).fill(E(1)), { value: E(26) })).to.be.revertedWithCustomError(grid, "BadInput");
    await x.enter(b, r, ALL, ALL.map(() => E(1))); // 25 is the most
    const big = 2n ** 128n - 1n; // two of these would overflow the square's total: checked arithmetic reverts
    await expect(grid.connect(a).enter(r, [1, 1], [big, big], { value: 0 })).to.be.reverted;
    await expect(grid.connect(a).enter(r, [1, 2], [big, big], { value: 0 })).to.be.reverted;
  });

  it("takes an entry only for the round that is open, and not in its last 5 seconds", async () => {
    const r = await x.freshRound();
    await expect(x.enter(a, r + 1n, [1], [E(1)])).to.be.revertedWithCustomError(grid, "WrongRound");
    await expect(x.enter(a, r - 1n, [1], [E(1)])).to.be.revertedWithCustomError(grid, "WrongRound");
    await time.setNextBlockTimestamp(g + (r + 1n) * 60n - 6n);
    await x.enter(a, r, [1], [E(1)]); // second 54: the last one that is open
    await time.setNextBlockTimestamp(g + (r + 1n) * 60n - 5n);
    await expect(x.enter(a, r, [1], [E(1)])).to.be.revertedWithCustomError(grid, "Closed");
    await time.setNextBlockTimestamp(g + (r + 1n) * 60n - 1n);
    await expect(x.enter(a, r, [1], [E(1)])).to.be.revertedWithCustomError(grid, "Closed");
    await time.setNextBlockTimestamp(g + (r + 1n) * 60n);
    await expect(x.enter(a, r, [1], [E(1)])).to.be.revertedWithCustomError(grid, "WrongRound"); // late: it does not slip into r+1
    await x.enter(a, r + 1n, [1], [E(1)]);
    expect(await grid.roundCount(a.address)).to.equal(2);
  });

  it("an entry mined one block late reverts, and a card cannot start under a pick already on screen", async () => {
    const name = (bytes) => ethers.decodeBytes32String(bytes);
    const r = await x.freshRound();
    // A card for the very next round is refused, so the squares of r+1 are known for the whole of minute r.
    await expect(grid.connect(keeper).setCard(r + 1n, [...COINS].reverse(), CAPS)).to.be.revertedWithCustomError(grid, "BadInput");
    await grid.connect(keeper).setCard(r + 2n, [...COINS].reverse(), CAPS);
    expect(name((await grid.cardFor(r)).coins[3])).to.equal("M3");
    expect(name((await grid.cardFor(r + 1n)).coins[3])).to.equal("M3");
    expect(name((await grid.cardFor(r + 2n)).coins[3])).to.equal("M21");
    await time.setNextBlockTimestamp(g + (r + 1n) * 60n); // sent in round r, mined in the first block of r+1
    await expect(x.enter(a, r, [3], [E(1)])).to.be.revertedWithCustomError(grid, "WrongRound");
    // Same for a pick made under the old card and mined after the new card started.
    await time.setNextBlockTimestamp(g + (r + 2n) * 60n);
    await expect(x.enter(a, r + 1n, [3], [E(1)])).to.be.revertedWithCustomError(grid, "WrongRound");
    expect(await grid.roundCount(a.address)).to.equal(0);
  });

  it("fixes a round's terms at its first entry", async () => {
    await grid.setFee(500, 5000);
    await grid.setJackpot(700, 7);
    const r = await x.freshRound();
    await x.enter(a, r, [7], [E(0.5)]);
    // After the first entry: none of this touches the round.
    await grid.setJackpot(1000, 0);
    await grid.setFee(1500, 0);
    await grid.setJackpot(300, 0);
    await x.enter(c, r, [2], [E(3)]);
    const R = await grid.rounds(r);
    expect([R.feeBps, R.jackpotShareBps, R.jackpotOdds, R.jackpotMult, R.winMult]).to.deep.equal([500n, 5000n, 700n, 7n, 24n]);
    await x.toSettle(r);
    await x.settle(r, withHash(r, prices(7), 700, false)); // a candle that does not hit the 1 in 700 this round opened with
    // Square 7 (0.5 on it) takes 0.5 from square 2. 5% of that is 0.025, half of it to the jackpot.
    // Square 7 is paid 0.5 + 0.475 and square 2 has 2.5 back: 3.475 in all.
    const S = await grid.rounds(r);
    expect(S.paid).to.equal(E(3.475));
    expect(S.fee).to.equal(E(0.025));
    expect(await grid.jackpot()).to.equal(E(0.0125));
    expect(await grid.treasuryOwed()).to.equal(E(0.0125));
    // The next round to open gets the new terms. The multiple is not a setting: it is 24 in every round.
    const r2 = await x.freshRound();
    await x.enter(a, r2, [7], [E(1)]);
    const R2 = await grid.rounds(r2);
    expect([R2.feeBps, R2.jackpotShareBps, R2.jackpotOdds, R2.jackpotMult, R2.winMult]).to.deep.equal([1500n, 0n, 300n, 0n, 24n]);
  });

  it("settings have no notice: a change one block before a round's first entry applies to it, inside the caps", async () => {
    const r = await x.freshRound();
    await grid.setFee(1500, 2000); // the page showed 10% a moment ago
    await x.enter(a, r, [1], [E(1)]);
    expect((await grid.rounds(r)).feeBps).to.equal(1500);
    await expect(grid.setFee(1501, 2000)).to.be.revertedWithCustomError(grid, "BadInput"); // 15% is the most it can ever be
    await grid.setFee(1000, 2000);
    await x.enter(b, r, [2], [E(1)]);
    expect((await grid.rounds(r)).feeBps).to.equal(1500); // a later entrant can read the round's terms before entering
  });

  describe("pot limit", () => {
    it("fills to the wei, refuses one wei over, and counts an entry by its sum", async () => {
      expect(await grid.maxPot()).to.equal(E(5));
      await grid.setMinStake(1);
      const r = await x.freshRound();
      await x.enter(a, r, [0, 1], [E(2), E(1)]);
      await x.enter(b, r, [0], [E(2) - 1n]);
      expect((await grid.rounds(r)).total).to.equal(E(5) - 1n);
      await expect(x.enter(c, r, [3], [2n])).to.be.revertedWithCustomError(grid, "PotFull");       // one wei over
      await expect(x.enter(c, r, [3, 4], [1n, 1n])).to.be.revertedWithCustomError(grid, "PotFull"); // one wei over, across two squares
      await x.enter(c, r, [3], [1n]);                                                               // to the wei
      expect((await grid.rounds(r)).total).to.equal(E(5));
      expect(await x.balance()).to.equal(E(5));
      await expect(x.enter(c, r, [3], [1n])).to.be.revertedWithCustomError(grid, "PotFull");
      await expect(x.enter(a, r, [0], [E(1)])).to.be.revertedWithCustomError(grid, "PotFull");
      // A refused entry left nothing behind.
      expect((await grid.tilesOf(r))[3]).to.equal(1n);
      expect(await grid.userTotal(r, c.address)).to.equal(1n);
      expect((await grid.rounds(r)).players).to.equal(3);
      // The limit is per round: the next round starts empty.
      const r2 = await x.freshRound();
      await x.enter(a, r2, [0], [E(5)]);
      await expect(x.enter(b, r2, [0], [1n])).to.be.revertedWithCustomError(grid, "PotFull");
    });

    it("a first entry over the limit is refused whole and fixes nothing", async () => {
      const r = await x.freshRound();
      await expect(x.enter(a, r, [0], [E(5) + 1n])).to.be.revertedWithCustomError(grid, "PotFull");
      const R = await grid.rounds(r);
      expect([R.total, R.players, R.feeBps, R.winMult]).to.deep.equal([0n, 0n, 0n, 0n]);
      expect(await grid.roundCount(a.address)).to.equal(0);
    });

    it("0 means no limit", async () => {
      await expect(grid.setMaxPot(0)).to.emit(grid, "Setting").withArgs("maxPot", 0);
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(400)]);
      await x.enter(b, r, ALL, ALL.map(() => E(40)));
      expect((await grid.rounds(r)).total).to.equal(E(1400));
    });

    it("is read at entry time: raising it mid round lets more in, lowering it only refuses new money", async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(5)]);
      await expect(x.enter(b, r, [1], [E(1)])).to.be.revertedWithCustomError(grid, "PotFull");
      await expect(grid.connect(a).setMaxPot(E(100))).to.be.revertedWithCustomError(grid, "NotOwner");
      await expect(grid.setMaxPot(E(8))).to.emit(grid, "Setting").withArgs("maxPot", E(8));
      await x.enter(b, r, [1], [E(3)]);
      await expect(x.enter(c, r, [2], [MIN])).to.be.revertedWithCustomError(grid, "PotFull");
      await grid.setMaxPot(E(2)); // under what is already in: the stakes stay, new ones are refused
      await expect(x.enter(c, r, [2], [MIN])).to.be.revertedWithCustomError(grid, "PotFull");
      expect((await grid.rounds(r)).total).to.equal(E(8));
      await x.toSettle(r);
      await x.settle(r, prices(0));
      // Square 0 (5 on it) takes all 3 of square 1. Fee 0.3. a is paid 5 + 2.7.
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(7.7));
    });
  });

  it("lists the rounds a player entered, in pages, and what each one owes", async () => {
    const mine = [];
    for (let k = 0; k < 5; k++) {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(a, r, [1], [E(1)]); // a second entry in the same round is not listed twice
      await x.enter(b, r, [2], [E(2)]);
      mine.push(r);
      await x.toSettle(r);
      if (k === 1) await grid.connect(keeper).voidRound(r);
      else if (k < 4) await x.settle(r, candle(k === 3 ? { 2: 50 } : { 0: 50 })); // a wins rounds 0 and 2, loses 3, 4 stays pending
    }
    expect(await grid.roundCount(a.address)).to.equal(5);
    expect(await grid.roundCount(c.address)).to.equal(0);
    expect(await grid.roundsOf(a.address, 0, 100)).to.deep.equal(mine);
    expect(await grid.roundsOf(a.address, 0, 2)).to.deep.equal(mine.slice(0, 2));
    expect(await grid.roundsOf(a.address, 2, 2)).to.deep.equal(mine.slice(2, 4));
    expect(await grid.roundsOf(a.address, 4, 2)).to.deep.equal(mine.slice(4));
    expect(await grid.roundsOf(a.address, 5, 2)).to.deep.equal([]);
    expect(await grid.roundsOf(a.address, 99, ethers.MaxUint256)).to.deep.equal([]);
    expect(await grid.roundsOf(a.address, 1, ethers.MaxUint256)).to.deep.equal(mine.slice(1));
    expect(await grid.roundsOf(a.address, 0, 0)).to.deep.equal([]);
    expect(await grid.roundsOf(c.address, 0, 10)).to.deep.equal([]);

    // Rounds 0 and 2: square 0 wins with 1 on it. It takes 1 from square 1 (a's own) and 1 of the 2 on square 2:
    // 2 taken, fee 0.2, square 0 is paid 1 + 1.8 = 2.8 and b has 1 back. Round 3: square 2 wins with 2 on it, takes
    // a's 1 on each of squares 0 and 1, pays 0.2 of fee, and b is paid 3.8.
    let each = await grid.owedEach(a.address, mine);
    expect([...each]).to.deep.equal([E(2.8), E(2), E(2.8), 0n, 0n]);
    expect(await grid.owed(a.address, mine)).to.equal(E(7.6));
    expect([...(await grid.owedEach(b.address, mine))]).to.deep.equal([E(1), E(2), E(1), E(3.8), 0n]);
    const paying = mine.filter((_, k) => each[k] > 0n);
    await expect(grid.connect(a).claim(paying)).to.changeEtherBalance(a, E(7.6));
    each = await grid.owedEach(a.address, mine);
    expect([...each]).to.deep.equal([0n, 0n, 0n, 0n, 0n]);
    expect(await grid.owed(a.address, mine)).to.equal(0);
    expect(await grid.owed(c.address, mine)).to.equal(0);
    expect([...(await grid.owedEach(a.address, []))]).to.deep.equal([]);
  });
});
