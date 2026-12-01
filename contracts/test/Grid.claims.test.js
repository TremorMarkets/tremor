// Grid v2: claims. What a player collects, rounding, repeats, and contracts that try to take more than their share.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { E, P, ALL, MIN, sum, prices, candle, withHash, setup } = require("./shared");

describe("Grid v2: claims", function () {
  let x, grid, g, owner, keeper, treasury, a, b, c, d;

  beforeEach(async () => {
    x = await setup();
    ({ grid, g, owner, keeper, treasury, a, b, c, d } = x);
  });

  it("a player on several paid squares collects a share of each", async () => {
    const r = await x.freshRound();
    await x.enter(a, r, [5, 6], [MIN, E(0.03)]);
    await x.enter(b, r, [6, 7], [E(0.01), E(4)]);
    await x.enter(c, r, [7, 8], [E(0.5), E(0.2)]);
    await x.toSettle(r);
    // Total 4.741. Square 5 wins with 0.001 on it. It takes 0.001 from each of squares 6, 7 and 8: 0.003. Fee 0.0003.
    // Square 5 is paid 0.001 + 0.0027. Square 6 (0.04 on it) has 0.039 back, square 7 (4.5 on it) has 4.499 back,
    // square 8 (0.2 on it) has 0.199 back.
    await x.settle(r, candle({ 5: 60, 6: -40, 7: 10, 8: 5 }));
    const pays = await grid.paysOf(r);
    expect([pays[5], pays[6], pays[7], pays[8]]).to.deep.equal([E(0.0037), E(0.039), E(4.499), E(0.199)]);
    // a: all of square 5 and three quarters of square 6.
    expect(await grid.owed(a.address, [r])).to.equal(E(0.0037) + E(0.02925));
    // b: a quarter of square 6 and 4 / 4.5 of square 7. 4.499 x 4 / 4.5 = 3.999111... rounded down to the wei.
    const b7 = (E(4.499) * E(4)) / E(4.5);
    expect(b7).to.equal(3999111111111111111n);
    expect(await grid.owed(b.address, [r])).to.equal(E(0.00975) + b7);
    // c: 0.5 / 4.5 of square 7, and all of square 8.
    const c7 = (E(4.499) * E(0.5)) / E(4.5);
    expect(c7).to.equal(499888888888888888n);
    expect(await grid.owed(c.address, [r])).to.equal(c7 + E(0.199));
    await expect(grid.connect(a).claim([r])).to.emit(grid, "Claimed").withArgs(r, a.address, E(0.03295));
    await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, E(0.00975) + b7);
    await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, c7 + E(0.199));
    // One wei of square 7 could not be split and stays behind with the fee.
    expect(await x.balance()).to.equal(E(0.0003) + 1n);
    expect((await grid.jackpot()) + (await grid.treasuryOwed())).to.equal(E(0.0003));
  });

  it("pays once: a second claim, a repeat in the list and a claim by someone else's address all fail or pay nothing", async () => {
    const r = await x.freshRound();
    await x.enter(a, r, [0], [E(1)]);
    await x.enter(b, r, [1], [E(1)]);
    await x.toSettle(r);
    await x.settle(r, prices(0));
    expect(await grid.claimed(r, a.address)).to.equal(false);
    // The owed view adds up the list as it is given, so a round listed twice shows twice there. claim pays it once.
    expect(await grid.owed(a.address, [r, r])).to.equal(E(3.8));
    expect(await grid.owed(a.address, [r])).to.equal(E(1.9));
    await expect(grid.connect(a).claim([r, r, r])).to.changeEtherBalance(a, E(1.9));
    expect(await grid.claimed(r, a.address)).to.equal(true);
    expect(await grid.owed(a.address, [r])).to.equal(0);
    expect([...(await grid.owedEach(a.address, [r, r]))]).to.deep.equal([0n, 0n]);
    await expect(grid.connect(a).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    await expect(grid.connect(c).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim"); // never entered
    await expect(grid.connect(a).claim([])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    expect(await x.balance()).to.equal(E(0.1));
  });

  it("a round that pays the player nothing is skipped, not marked, and alone it reverts", async () => {
    const r1 = await x.freshRound();
    await x.enter(a, r1, [0], [E(1)]);
    await x.enter(b, r1, [1], [E(1)]);
    const r2 = await x.freshRound();
    await x.enter(a, r2, [0], [E(1)]);
    await x.enter(b, r2, [1], [E(1)]);
    const r3 = await x.freshRound(); // stays open
    await x.enter(a, r3, [0], [E(1)]);
    await x.enter(b, r3, [1], [E(1)]);
    await x.toSettle(r2);
    await x.settle(r1, prices(1)); // a loses
    await x.settle(r2, prices(0)); // a wins
    await expect(grid.connect(a).claim([r1])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    await expect(grid.connect(a).claim([r3])).to.be.revertedWithCustomError(grid, "NothingToClaim");        // still pending
    await expect(grid.connect(a).claim([r3 + 50n])).to.be.revertedWithCustomError(grid, "NothingToClaim");  // never played
    expect([...(await grid.owedEach(a.address, [r1, r2, r3, r3 + 50n]))]).to.deep.equal([0n, E(1.9), 0n, 0n]);
    const tx = await grid.connect(a).claim([r1, r3, r2, r3 + 50n]);
    await expect(tx).to.changeEtherBalance(a, E(1.9));
    const claims = x.logs(await tx.wait()).filter((l) => l.name === "Claimed");
    expect(claims.length).to.equal(1);
    expect(claims[0].args.round).to.equal(r2);
    expect(await grid.claimed(r1, a.address)).to.equal(false);
    expect(await grid.claimed(r3, a.address)).to.equal(false);
    // The open round can still be claimed once it is settled.
    await x.toSettle(r3);
    await x.settle(r3, prices(0));
    await expect(grid.connect(a).claim([r1, r2, r3])).to.changeEtherBalance(a, E(1.9));
  });

  it("rounding: shares are rounded down, the last claimer is always paid, and what cannot be split stays in the contract", async () => {
    await grid.setMinStake(1);
    const r = await x.freshRound();
    // Thirteen wei on the winning square in three hands, thirty wei on the other square.
    await x.enter(a, r, [3], [5n]);
    await x.enter(b, r, [3], [5n]);
    await x.enter(c, r, [3], [3n]);
    await x.enter(d, r, [4], [30n]);
    await x.toSettle(r);
    // Square 3 takes 13 of the 30. Fee 1 (a tenth of 13, rounded down; the jackpot's 20% of 1 wei rounds to 0, so
    // the treasury gets it). Square 3 is paid 13 + 12 = 25. Square 4 has 17 back.
    // 5/13 of 25 is 9.6: a and b get 9 each. 3/13 of 25 is 5.8: c gets 5. Two wei stay.
    await x.settle(r, candle({ 3: 50, 4: 10 }));
    const R = await grid.rounds(r);
    expect([R.total, R.paid, R.fee]).to.deep.equal([43n, 42n, 1n]);
    expect(await grid.treasuryOwed()).to.equal(1n);
    expect(await grid.jackpot()).to.equal(0n);
    expect([...(await grid.owedEach(a.address, [r]))]).to.deep.equal([9n]);
    // Any order: nobody's claim can fail for lack of HYPE, because the shares add up to no more than the pay.
    await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, 5n);
    await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, 9n);
    await expect(grid.connect(b).claim([r])).to.changeEtherBalance(b, 9n);
    await expect(grid.connect(d).claim([r])).to.changeEtherBalance(d, 17n);
    await expect(grid.connect(d).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    expect(await x.balance()).to.equal(3n); // 1 wei of fee and 2 wei that could not be split
    await grid.payTreasury();
    expect(await x.balance()).to.equal(2n);
  });

  it("rounding over many players and paid squares: every claim succeeds, the sum is within the round's pay, the shortfall is under one wei per player per square", async () => {
    await grid.setMinStake(1);
    const players = x.players;
    let seed = 4242n;
    const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((seed >> 20n) % BigInt(n)); };
    for (let k = 0; k < 6; k++) {
      const r = await x.freshRound();
      let pairs = 0;
      for (const p of players) {
        const tiles = ALL.filter(() => rand(3) === 0).slice(0, 8);
        if (!tiles.length) tiles.push(rand(25));
        // Awkward amounts: primes of wei next to real stakes.
        const amounts = tiles.map(() => (rand(2) ? BigInt(1 + rand(997)) : E(1 + rand(40)) / 1000n + BigInt(rand(7919))));
        await x.enter(p, r, tiles, amounts);
        pairs += tiles.length;
      }
      await x.toSettle(r);
      const moves = {};
      for (const i of ALL) moves[i] = 1 + rand(90);
      await x.settle(r, candle(moves));
      const R = await grid.rounds(r);
      expect(R.state).to.equal(1);
      const before = await x.balance();
      let got = 0n;
      for (const p of [...players].reverse()) {
        const owed = await grid.owed(p.address, [r]);
        if (owed === 0n) continue;
        await expect(grid.connect(p).claim([r])).to.changeEtherBalance(p, owed);
        got += owed;
      }
      expect(before - (await x.balance())).to.equal(got);
      expect(got <= R.paid, "claims never exceed the round's pay").to.equal(true);
      expect(R.paid - got < BigInt(pairs), "shortfall").to.equal(true);
      expect(R.paid + R.fee).to.equal(R.total);
    }
    // After everything is claimed the contract holds the fees and the few wei that could not be split, and no less.
    const owedOut = (await grid.jackpot()) + (await grid.treasuryOwed());
    expect((await x.balance()) >= owedOut).to.equal(true);
    expect((await x.balance()) - owedOut < 6n * 8n * 8n).to.equal(true);
  });

  it("a void round pays back exactly what each player entered, once", async () => {
    const r = await x.freshRound();
    await x.enter(a, r, [0, 5, 5], [E(0.3), E(0.2), E(0.1)]);
    await x.enter(b, r, [5], [E(1)]);
    await x.toSettle(r);
    await grid.connect(keeper).voidRound(r);
    expect(await grid.owed(a.address, [r])).to.equal(E(0.6));
    await expect(grid.connect(a).claim([r])).to.emit(grid, "Claimed").withArgs(r, a.address, E(0.6));
    await expect(grid.connect(a).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
    await expect(grid.connect(b).claim([r, r])).to.changeEtherBalance(b, E(1));
    expect(await x.balance()).to.equal(0);
  });

  describe("hostile contracts", () => {
    it("a player contract that calls back into claim and payTreasury while being paid gets its share once and no more", async () => {
      const X = await ethers.getContractFactory("GridAttacker");
      const att = await X.deploy(grid.target);
      const key = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
      // Two rounds won by the attacker, so a second claim from inside the first would always find something to take.
      const rs = [];
      for (let k = 0; k < 2; k++) {
        const r = await x.freshRound();
        await att.enter(r, [0], [E(1)], { value: E(1) });
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        await x.settle(r, prices(0));
        rs.push(r);
      }
      await att.setRounds(rs);
      expect(await grid.owed(att.target, rs)).to.equal(E(3.8));
      expect(await grid.treasuryOwed()).to.equal(E(0.16));
      await att.claim();
      expect(await att.calls()).to.equal(1);
      expect(await att.result(key("claim")), "claim from inside claim").to.equal(2);
      expect(await att.result(key("payTreasury")), "payTreasury from inside claim").to.equal(2);
      expect(await ethers.provider.getBalance(att.target)).to.equal(E(3.8));
      expect(await grid.owed(att.target, rs)).to.equal(0);
      await expect(att.claim()).to.be.revertedWith("claim");
      expect(await grid.treasuryOwed()).to.equal(E(0.16)); // untouched
      expect(await x.balance()).to.equal((await grid.jackpot()) + (await grid.treasuryOwed()));
    });

    it("a treasury contract that calls back into claim and payTreasury while being paid gets the fees once and no more", async () => {
      const X = await ethers.getContractFactory("GridAttacker");
      const att = await X.deploy(grid.target);
      const key = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
      await grid.setTreasury(att.target); // named before any fee is collected, so the two rounds' fees are owed to it
      const rs = [];
      for (let k = 0; k < 2; k++) {
        const r = await x.freshRound();
        await att.enter(r, [0], [E(1)], { value: E(1) });
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        await x.settle(r, prices(0));
        rs.push(r);
      }
      await att.setRounds(rs);
      // The attacker is paid the fees, and from inside that payment tries to claim its winnings and the fees again.
      await expect(grid.connect(c).payTreasury()).to.changeEtherBalance(att, E(0.16));
      expect(await att.result(key("claim")), "claim from inside payTreasury").to.equal(2);
      expect(await att.result(key("payTreasury")), "payTreasury from inside payTreasury").to.equal(2);
      expect(await grid.treasuryOwed()).to.equal(0);
      await expect(grid.payTreasury()).to.be.revertedWithCustomError(grid, "NothingToClaim");
      expect(await grid.owed(att.target, rs)).to.equal(E(3.8)); // its winnings are still there, to be claimed the ordinary way
      await att.claim();
      expect(await ethers.provider.getBalance(att.target)).to.equal(E(3.96));
      expect(await x.balance()).to.equal(await grid.jackpot());
    });

    it("a treasury contract that is being replaced and calls back while it is paid its last fees gets them once and no more", async () => {
      const X = await ethers.getContractFactory("GridAttacker");
      const att = await X.deploy(grid.target);
      const key = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
      await grid.setTreasury(att.target);
      const rs = [];
      for (let k = 0; k < 2; k++) {
        const r = await x.freshRound();
        await att.enter(r, [0], [E(1)], { value: E(1) });
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        await x.settle(r, prices(0));
        rs.push(r);
      }
      await att.setRounds(rs);
      // setTreasury sends the outgoing treasury what it is owed. From inside that payment it tries the two guarded doors.
      const tx = grid.setTreasury(treasury.address);
      await expect(tx).to.changeEtherBalances([grid, att, treasury], [-E(0.16), E(0.16), 0]);
      await expect(tx).to.emit(grid, "TreasuryPaid").withArgs(att.target, E(0.16));
      expect(await att.result(key("claim")), "claim from inside setTreasury").to.equal(2);
      expect(await att.result(key("payTreasury")), "payTreasury from inside setTreasury").to.equal(2);
      expect([await grid.treasuryOwed(), await grid.treasury()]).to.deep.equal([0n, treasury.address]);
      expect(await grid.owed(att.target, rs)).to.equal(E(3.8));
      expect(await x.balance()).to.equal(E(3.8) + (await grid.jackpot()));
    });

    it("a player or treasury that cannot be paid blocks only itself", async () => {
      const N = await ethers.getContractFactory("NoReceive");
      const n = await N.deploy(grid.target);
      await grid.setTreasury(n.target); // a treasury that cannot take HYPE, named before any fee is collected
      const r = await x.freshRound();
      await n.enter(r, [0], [E(1)], { value: E(1) });
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(2)]);
      await x.toSettle(r);
      await x.settle(r, prices(0));
      expect(await n.claim.staticCall([r])).to.equal(false);
      await n.claim([r]);
      expect(await grid.claimed(r, n.target)).to.equal(false);            // still owed, not lost
      expect(await grid.owed(n.target, [r])).to.equal(E(1.9));
      await expect(grid.connect(a).claim([r])).to.changeEtherBalance(a, E(1.9));
      await expect(grid.payTreasury()).to.be.revertedWithCustomError(grid, "SendFailed");
      expect(await grid.treasuryOwed()).to.equal(E(0.16));                // nothing written off
      // It can still be replaced. The fees it could not take go to the jackpot, to the players: never to the
      // treasury that takes its place, or replacing a treasury would be a way to redirect fees already collected.
      const jackpot = await grid.jackpot();
      const tx = grid.setTreasury(treasury.address);
      await expect(tx).to.changeEtherBalances([grid, treasury, n], [0, 0, 0]);
      await expect(tx).to.emit(grid, "JackpotSeeded").withArgs(n.target, E(0.16));
      expect([await grid.treasuryOwed(), await grid.jackpot()]).to.deep.equal([0n, jackpot + E(0.16)]);
      await expect(grid.payTreasury()).to.be.revertedWithCustomError(grid, "NothingToClaim");
      // Fees collected from here on are the new treasury's.
      const r2 = await x.freshRound();
      await x.enter(a, r2, [0], [E(1)]);
      await x.enter(b, r2, [1], [E(1)]);
      await x.toSettle(r2);
      await x.settle(r2, prices(0));
      await expect(grid.payTreasury()).to.changeEtherBalance(treasury, E(0.08));
    });
  });
});
