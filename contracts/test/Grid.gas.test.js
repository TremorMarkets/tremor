// Grid v2 and BurnFund: bytecode size and gas, measured on the hardhat network (solc 0.8.24, optimizer 200 runs,
// viaIR, paris). These are execution gas as the receipt reports it. An Orbit chain adds a parent chain data charge
// on top, which depends on the calldata size printed beside each number.
// Every number that matters has a ceiling, so a change that makes a call much dearer fails this file.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, MIN, jackpotHash, prices, candle, withHash, setup } = require("./shared");

describe("Grid v2: gas and size", function () {
  this.timeout(600000);
  let x, grid, g, owner, keeper, treasury, a, b, c, d;
  const rows = [];
  const run = async (label, txp, ceiling) => {
    const tx = await txp;
    const rc = await tx.wait();
    rows.push([label, rc.gasUsed, (tx.data.length - 2) / 2, ceiling]);
    if (ceiling && !process.env.GAS_MEASURE) expect(rc.gasUsed, label).to.be.lt(BigInt(ceiling)); // GAS_MEASURE=1 prints the table without failing
    return rc;
  };

  beforeEach(async () => {
    x = await setup();
    ({ grid, g, owner, keeper, treasury, a, b, c, d } = x);
  });

  after(() => {
    console.log("\n      " + "call".padEnd(74) + "gas".padStart(10) + "   ceiling".padStart(12) + "  calldata bytes");
    for (const [l, gas, bytes, ceiling] of rows) console.log("      " + l.padEnd(74) + String(gas).padStart(10) + String(ceiling || "").padStart(12) + "  " + bytes);
  });

  it("runtime bytecode of both contracts is under the 24,576 byte limit", async () => {
    const fund = await (await ethers.getContractFactory("BurnFund")).deploy(a.address, 5000, BigInt(await time.latest()) + 86400n);
    const gridSize = (await ethers.provider.getCode(grid.target)).length / 2 - 1;
    const fundSize = (await ethers.provider.getCode(fund.target)).length / 2 - 1;
    console.log("      Grid runtime bytecode: " + gridSize + " bytes, BurnFund: " + fundSize + " bytes (limit 24,576)");
    expect(gridSize).to.be.lt(24576);
    expect(fundSize).to.be.lt(24576);
    const F = await ethers.getContractFactory("Grid");
    const fresh = await F.deploy(keeper.address, treasury.address, COINS, CAPS);
    const tx = fresh.deploymentTransaction();
    rows.push(["deploy Grid", (await tx.wait()).gasUsed, (tx.data.length - 2) / 2, 0]);
    const ftx = fund.deploymentTransaction();
    rows.push(["deploy BurnFund", (await ftx.wait()).gasUsed, (ftx.data.length - 2) / 2, 0]);
  });

  it("enter", async () => {
    // Everyone has played before, the usual case: their list of rounds already exists.
    let r = await x.freshRound();
    for (const p of [a, b, c, d]) await x.enter(p, r, [20], [E(0.1)]);
    r = await x.freshRound();
    await run("enter 1 square, first entry of the round", x.enter(a, r, [3], [E(0.1)]), 190000);
    await run("enter 1 square, another player, same square", x.enter(b, r, [3], [E(0.1)]), 130000);
    await run("enter 1 square, another player, an empty square", x.enter(c, r, [10], [E(0.1)]), 150000);
    await run("enter 1 square, same player adds to the same square", x.enter(a, r, [3], [E(0.1)]), 62000);
    r = await x.freshRound();
    await run("enter 25 squares, first entry of the round", x.enter(a, r, ALL, ALL.map(() => E(0.05))), 830000);
    await run("enter 25 squares, another player", x.enter(b, r, ALL, ALL.map(() => E(0.05))), 550000);
    await run("enter 25 squares, same player adds again", x.enter(a, r, ALL, ALL.map(() => E(0.05))), 260000);
    // A wallet's very first entry ever also starts its list of rounds.
    r = await x.freshRound();
    await run("enter 1 square, first entry of the round, wallet's first ever", x.enter(owner, r, [3], [E(0.1)]), 210000);
  });

  it("settle, void and card", async () => {
    const play = async (tiles, who = [a, b]) => {
      const r = await x.freshRound();
      for (let k = 0; k < who.length; k++) await x.enter(who[k], r, [tiles[k]], [E(1)]);
      await x.toSettle(r);
      return r;
    };
    let r = await play([0, 1]);
    await run("settle, two squares, the winner takes the other whole, very first settle (fresh fee and jackpot slots)", x.settle(r, prices(0)), 290000);
    r = await play([0, 1]);
    await run("settle, two squares, the winner takes the other whole, steady state", x.settle(r, prices(0)), 255000);
    r = await play([1, 2]);
    await run("settle, the top square unbacked, the best backed square wins", x.settle(r, candle({ 0: 80, 1: 50, 2: 10 })), 255000);
    r = await x.freshRound();
    await x.enter(a, r, [0], [MIN]);
    await x.enter(b, r, [1], [E(1)]);
    await x.toSettle(r);
    await run("settle, the smaller square wins and the larger one has stake back (2 squares paid)", x.settle(r, candle({ 0: 50, 1: 10 })), 260000);

    // All 25 squares backed and the winner the largest: it takes every other stake whole, one square is paid.
    const falling = {};
    for (const t of ALL) falling[t] = 100 - t;
    r = await x.freshRound();
    await x.enter(a, r, ALL.slice(0, 12), ALL.slice(0, 12).map((t) => (t === 0 ? E(1) : MIN)));
    await x.enter(b, r, ALL.slice(12, 25), ALL.slice(12, 25).map(() => MIN));
    await x.toSettle(r);
    await run("settle, all 25 squares backed, the winner takes every other stake whole (1 square paid)", x.settle(r, candle(falling)), 265000);
    expect((await grid.rounds(r)).paidTiles).to.equal(1);

    // All 25 squares backed and the winner the smallest: every other square has stake back, all 25 are paid.
    // This writes the most storage a settle can.
    const smallestWins = async () => {
      const q = await x.freshRound();
      await x.enter(a, q, ALL.slice(0, 12), ALL.slice(0, 12).map((t) => (t === 0 ? MIN : 2n * MIN)));
      await x.enter(b, q, ALL.slice(12, 24), ALL.slice(12, 24).map(() => 2n * MIN));
      await x.enter(c, q, [24], [E(1)]);
      await x.toSettle(q);
      return q;
    };
    r = await smallestWins();
    await run("settle, all 25 squares backed, every other square has stake back (25 squares paid)", x.settle(r, candle(falling)), 570000);
    expect((await grid.rounds(r)).paidTiles).to.equal(25);

    // And with a jackpot hit on top: the dearest settle there can be.
    await grid.setJackpot(10, 2);
    r = await smallestWins();
    let hit = candle(falling);
    for (let n = 0n; n < 5000n && jackpotHash(r, hit[0], hit[1]) % 10n !== 0n; n++) hit[1][24] += 1n; // square 24 stays the worst
    await run("settle, all 25 squares backed, 25 squares paid, with a jackpot hit", x.settle(r, hit), 575000);
    expect((await grid.rounds(r)).paidTiles).to.equal(25);
    expect((await grid.rounds(r)).jackpotPaid).to.be.gt(0);
    await grid.setJackpot(4000000000, 200);

    r = await play([0], [a]);
    await run("settle, one player alone (refund)", x.settle(r, prices(9)), 85000);
    r = await play([0, 1]);
    const flat = Array(25).fill(P);
    await run("settle, no backed market moved (refund)", x.settle(r, [flat, flat]), 145000);
    r = await play([0, 1]);
    await run("voidRound by the keeper", grid.connect(keeper).voidRound(r), 40000);

    await grid.setJackpot(10, 2);
    r = await play([0, 1]);
    await run("settle, two squares, jackpot hit", x.settle(r, withHash(r, candle({ 0: 50, 1: 10 }), 10, true)), 255000);
    expect((await grid.rounds(r)).jackpotPaid).to.be.gt(0);

    let cur = await grid.currentRound();
    await run("setCard (the keeper sends one an hour)", grid.connect(keeper).setCard(cur + 3n, COINS, CAPS), 800000);
    cur = await grid.currentRound();
    await run("setCard replacing a queued card", grid.connect(keeper).setCard(cur + 3n, COINS, CAPS), 200000);
    await run("payTreasury to a plain wallet", grid.payTreasury(), 45000);
    await run("seedJackpot", grid.seedJackpot({ value: E(1) }), 50000);
  });

  it("claim", async () => {
    const rounds = async (n, winnerOf = () => 0) => {
      const rs = [];
      for (let k = 0; k < n; k++) {
        const r = await x.freshRound();
        await x.enter(a, r, [0], [E(1)]);
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        await x.settle(r, prices(winnerOf(k)));
        rs.push(r);
      }
      return rs;
    };
    let rs = await rounds(1);
    await run("claim 1 round", grid.connect(a).claim(rs), 72000);
    rs = await rounds(20);
    await run("claim 20 rounds, all won", grid.connect(a).claim(rs), 780000);
    rs = await rounds(20, (k) => (k === 7 ? 0 : 1));
    await run("claim 20 rounds, 1 won and 19 lost", grid.connect(a).claim(rs), 230000);

    const r = await x.freshRound();
    await x.enter(a, r, [0], [E(1)]);
    await x.toSettle(r);
    await grid.connect(keeper).voidRound(r);
    await run("claim 1 voided round (refund)", grid.connect(a).claim([r]), 67000);

    // The dearest claim there can be: every one of the 25 squares paid, and the player on all of them.
    // Square 0 wins with the least on it, so each of the other 24 squares has stake back.
    const deep = async (n) => {
      const out = [];
      const moves = {};
      for (const t of ALL) moves[t] = 100 - t;
      const stakes = ALL.map((t) => (t === 0 ? MIN : t === 24 ? E(1) : 2n * MIN));
      for (let k = 0; k < n; k++) {
        const q = await x.freshRound();
        await x.enter(a, q, ALL, stakes);
        await x.enter(b, q, ALL, stakes);
        await x.toSettle(q);
        await x.settle(q, candle(moves));
        expect((await grid.rounds(q)).paidTiles).to.equal(25);
        out.push(q);
      }
      return out;
    };
    rs = await deep(1);
    await run("claim 1 round, all 25 squares paid and the player on every one", grid.connect(a).claim(rs), 180000);
    rs = await deep(20);
    await run("claim 20 rounds, all 25 squares paid and the player on every one", grid.connect(a).claim(rs), 2950000);
  });

  it("BurnFund", async () => {
    const F = await ethers.getContractFactory("BurnFund");
    const fees = async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      await x.settle(r, prices(0));
    };
    // A fund with a token: fees in, the payee out, buy and burn.
    const fund = await F.deploy(d.address, 5000, BigInt(await time.latest()) + 30n * 86400n);
    await grid.setTreasury(fund.target);
    await fund.setGrid(grid.target);
    await fees();
    await run("payTreasury into the BurnFund, first time", grid.payTreasury(), 92000);
    await fees();
    await run("payTreasury into the BurnFund, later", grid.payTreasury(), 55000);
    await run("BurnFund.withdraw", fund.withdraw(), 42000);
    const token = await (await ethers.getContractFactory("MockToken")).deploy();
    const swapper = await (await ethers.getContractFactory("MockSwapper")).deploy(E(1000));
    await run("BurnFund.setToken", fund.setToken(token.target, swapper.target), 100000);
    await run("BurnFund.setFloor", fund.setFloor(E(900)), 52000);
    await time.increase(2 * 86400); // the first route waits two days
    await run("BurnFund.buyAndBurn through the mock swapper, first burn", fund.buyAndBurn(E(0.01), E(9)), 175000);
    await run("BurnFund.buyAndBurn through the mock swapper, later", fund.buyAndBurn(E(0.01), E(9)), 116000);
    await swapper.setMode(6); // the route hands the HYPE back during the swap
    await run("BurnFund.buyAndBurn, the route sends HYPE back during the swap", fund.buyAndBurn(E(0.01), E(9)), 122000);

    // A fund with no token by its deadline: the part set aside goes back into the Grid's jackpot.
    const deadline = BigInt(await time.latest()) + 86400n;
    const fund2 = await F.deploy(d.address, 5000, deadline);
    await fund2.setGrid(grid.target);
    await fees();
    await run("setTreasury with fees owed: pays the outgoing treasury (the BurnFund) first", grid.setTreasury(fund2.target), 85000);
    expect(await grid.treasuryOwed()).to.equal(0);
    await fees();
    await grid.payTreasury();
    await time.increaseTo(deadline);
    await run("BurnFund.returnToPlayers (into the Grid's jackpot)", fund2.returnToPlayers(), 52000);
  });
});
