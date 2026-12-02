// Tables ledger (SPEC section 3, sprint T4): a scripted week on a local chain, and every figure worked by hand.
// Run: cd contracts && npx hardhat test test-next/Ledger.test.js
//
// The week under test is W1 = [M, M + 7 days), a Monday 00:00:00 UTC. Two tables, five players and the house:
//   hostA locks 3,000,000 tokens, hostB exactly 1,000,000 (the setting is 1,000,000).
//   members of A: a1, a2, a3. member of B: b1. z is at no table. house is the house wallet.
//   Setting used: cover 5 HYPE per million locked, kickback 30%, fee of the game 10% of what the winning runner takes.
// Every race has two runners (0 and 1). The winner takes from the other the smaller of the two stakes; the fee is 10% of
// that. The races, with the entry time as seconds after M and who staked what (HYPE) on which runner:
//   P  (-2040, settled in the week before M)  a1 10 on 0, z 10 on 1, winner 0.            fee 1
//   Q  (-60, entered in the old week, SETTLED at +65 so it belongs to W1)
//                                             a2 20 on 0, b1 20 on 1, winner 1.           fee 2
//   R1 (300)   a1 100 on 0, a2 100 on 1, winner 0.                                       fee 10
//   R2 (600)   a3 60 on 0, z 30 on 0, a1 30 on 1, winner 0 (runner 0 holds 90, runner 1 holds 30, taken 30).   fee 3
//   R3 (900)   house 40 on 0, b1 20 on 0, a1 40 on 1, winner 1 (taken min(60, 40) = 40). The HOUSE is in: counts for nobody. fee 4
//   R4 (1200)  hostA 50 on 0, a2 50 on 1, b1 50 on 1, winner 0 (taken min(100, 50) = 50). Host A plays at its own table. fee 5
//   R5 (1500)  a3 alone, 10 on 3. A lone player: the race is cancelled, no fee (Voided).
//   R6 (1800)  a1 120 on 0, a2 80 on 1, b1 40 on 1, winner 0 (taken 120).                fee 12
//   R7 (3600)  b1 50 on 0, a3 50 on 1, winner 1. It is settled in the SAME BLOCK as host B's notice, settle first.   fee 5
//   R8 (4200)  b1 30 on 0, a1 30 on 1, winner 0.  Host B is under notice by now.         fee 3
//   R10 (2100) c1 30 on 0, z 30 on 1, winner 0.   Host C's table (member c1) is opened at +2500, after it was settled.   fee 3
//   R11 (2700) c1 400 on 0, z 200 on 1, winner 0 (taken 200).                            fee 20
//   R12 (2880) c1 40 on 0, z 40 on 1, winner 0.                                          fee 4
//   R9 (WEEK-300) a2 20 on 0, z 20 on 1, winner 0. Settled at WEEK-175, after B's notice. fee 2
// Host C locks 2,000,000 at +1100 (in the week, before its table is opened at +2500) and a late 30,000,000 at WEEK-100.
// Bond events: A and B lock before M. A gives notice on 500,000 at +2000 and withdraws it at +3100. B gives notice on
// all 1,000,000 at +3725 (same block as R7's settle). A locks 50,000,000 more at WEEK-1 (the last second of the week,
// review finding M1) and gives notice on it at WEEK (the first block of the next week). B unlocks at WEEK+3800.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, prices, setup } = require("../test/shared");
const L = require("../../site/api/_ledger.js");

const WEEK = 604800;
const TOK = 10n ** 18n;          // one token, or one HYPE, in base units
const PPM = 1000000n;
const SETTINGS = { bondWei: 1000000n * TOK, coverHypePerMillion: 5n, kickbackPct: 30n };

describe("tables ledger: a scripted week, worked by hand", function () {
  this.timeout(180000);
  let x, grid, token, bond, burn, M, g, hostA, hostB, a1, a2, a3, b1, z, house, hostC, c1, keeper;
  const rec = {};   // receipts that the checks below refer to

  const at = async (t, f) => { await time.setNextBlockTimestamp(t); return (await f()).wait(); };
  const roundOf = (off) => (BigInt(M + off) - g) / 60n;
  async function enterAll(off, entries) {
    const r = roundOf(off);
    for (let k = 0; k < entries.length; k++) { const [who, tile, amt] = entries[k]; await at(M + off + k, () => x.enter(who, r, [tile], [E(amt)])); }
    return r;
  }
  const settle = (r, off, winner) => at(M + off + 125, () => x.settle(r, prices(winner)));
  async function race(off, entries, winner) { const r = await enterAll(off, entries); rec["settle" + off] = await settle(r, off, winner); return r; }

  before(async () => {
    x = await setup();
    ({ grid, g, keeper } = x);
    [hostA, hostB, a1, a2, a3, b1, z, house, hostC, c1] = (await ethers.getSigners()).slice(3, 13);
    await grid.setMaxPot(0);                                     // the test stakes are larger than the usual pot limit
    token = await (await ethers.getContractFactory("MockToken")).deploy();
    bond = await (await ethers.getContractFactory("TableBond")).deploy(token.target, WEEK);
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    M = L.weekStart(now) + 2 * WEEK;                             // a Monday, at least a week ahead
    burn = await (await ethers.getContractFactory("BurnFund")).deploy(x.treasury.address, 10000, M + 100 * 86400);
    await token.mint(hostA.address, 53000000n * TOK); await token.mint(hostB.address, 1000000n * TOK); await token.mint(hostC.address, 32000000n * TOK);
    for (const h of [hostA, hostB, hostC]) await token.connect(h).approve(bond.target, ethers.MaxUint256);

    // ---- the week before
    await at(M - 90000, () => bond.connect(hostA).lock(3000000n * TOK));
    await at(M - 89999, () => bond.connect(hostB).lock(1000000n * TOK));
    await race(-2040, [[a1, 0, 10], [z, 1, 10]], 0);                                    // P
    await enterAll(-60, [[a2, 0, 20], [b1, 1, 20]]);                                    // Q: entered before M ...
    rec.Q = await settle(roundOf(-60), -60, 1);                                         // ... settled at M + 65
    // ---- the week
    await race(300, [[a1, 0, 100], [a2, 1, 100]], 0);                                   // R1
    await race(600, [[a3, 0, 60], [z, 0, 30], [a1, 1, 30]], 0);                         // R2
    await race(900, [[house, 0, 40], [b1, 0, 20], [a1, 1, 40]], 1);                     // R3
    rec.lockC = await at(M + 1100, () => bond.connect(hostC).lock(2000000n * TOK));           // host C locks 2,000,000 in the week, before its table is opened
    await race(1200, [[hostA, 0, 50], [a2, 1, 50], [b1, 1, 50]], 0);                    // R4
    await race(1500, [[a3, 3, 10]], 3);                                                 // R5
    await race(1800, [[a1, 0, 120], [a2, 1, 80], [b1, 1, 40]], 0);                      // R6
    await at(M + 2000, () => bond.connect(hostA).giveNotice(500000n * TOK));
    await race(2100, [[c1, 0, 30], [z, 1, 30]], 0);                                     // R10: before table C is opened
    rec.openC = await at(M + 2500, () => token.mint(c1.address, 1n));                    // the block table C is opened in (any block at M + 2500)
    await race(2700, [[c1, 0, 400], [z, 1, 200]], 0);                                   // R11
    await race(2880, [[c1, 0, 40], [z, 1, 40]], 0);                                     // R12
    await at(M + 3100, () => bond.connect(hostA).withdrawNotice(500000n * TOK));
    const r7 = await enterAll(3600, [[b1, 0, 50], [a3, 1, 50]]);                        // R7, settled with B's notice in one block
    await network.provider.send("evm_setAutomine", [false]);
    await time.setNextBlockTimestamp(M + 3725);
    const s7 = await grid.connect(keeper).settle(r7, ...prices(1), { gasLimit: 5000000 });
    const n7 = await bond.connect(hostB).giveNotice(1000000n * TOK, { gasLimit: 500000 });
    await network.provider.send("evm_mine");
    await network.provider.send("evm_setAutomine", [true]);
    rec.settle3600 = await s7.wait(); rec.noticeB = await n7.wait();
    await race(4200, [[b1, 0, 30], [a1, 1, 30]], 0);                                    // R8
    await race(WEEK - 300, [[a2, 0, 20], [z, 1, 20]], 0);                               // R9
    rec.lockC2 = await at(M + WEEK - 100, () => bond.connect(hostC).lock(30000000n * TOK));   // a late extra lock by host C
    rec.lock50 = await at(M + WEEK - 1, () => bond.connect(hostA).lock(50000000n * TOK));
    rec.notice50 = await at(M + WEEK, () => bond.connect(hostA).giveNotice(50000000n * TOK));
    rec.unlockB = await at(M + WEEK + 3800, () => bond.connect(hostB).unlock());
  });

  // ---- what the chain says, in the shapes the ledger takes
  const lowerAddr = (s) => s.address.toLowerCase();
  const readGrid = async () => (await ethers.provider.getLogs({ address: grid.target, fromBlock: 0, toBlock: "latest", topics: [[L.TOPIC.entered, L.TOPIC.settled, L.TOPIC.voided]] })).map(L.decodeGridLog);
  const readBond = async () => (await ethers.provider.getLogs({ address: bond.target, fromBlock: 0, toBlock: "latest" })).map(L.decodeBondLog).filter(Boolean);
  const getBlock = async (n) => (await ethers.provider.getBlock(n)).timestamp;
  const week = async () => L.weekBlocks(getBlock, M, await ethers.provider.getBlockNumber());
  async function weekOf(host, members, over = {}) {
    const wb = await week(), range = { first: wb.first, last: wb.last };
    const mine = (await readBond()).filter((e) => e.holder === lowerAddr(host) && e.block >= range.first);
    const bondAtStart = await bond.bondOf(host.address, { blockTag: range.first - 1 });   // the bond just before the week
    const races = L.buildRaces(await readGrid(), range);
    return { range, races, bondAtStart, mine, res: L.tableWeek({ members: members.map(lowerAddr), host: lowerAddr(host), houseWallet: lowerAddr(house), races, bondEvents: mine, bondAtStart, range, settings: SETTINGS, ...over }) };
  }

  it("weekStart finds the Monday 00:00:00 UTC", () => {
    // 2026-12-07 is a Monday: 1796601600 (checked by hand: 20,794 days after 1 Jan 1970, and 20,794 = 7 * 2,970 + 4, so it is 4 days after a Thursday).
    expect(L.weekStart(1796601600)).to.equal(1796601600);
    expect(L.weekStart(1796601600 - 1)).to.equal(1796601600 - WEEK);                    // the last second of the week before
    expect(L.weekStart(1796601600 + 6 * 86400 + 86399)).to.equal(1796601600);           // Sunday 23:59:59
    expect(L.weekStart(1796601600 + 3 * 86400 + 12345)).to.equal(1796601600);
    expect(L.parseWeek("2026-12-07")).to.equal(1796601600);
    expect(L.parseWeek("2026-12-08")).to.equal(null);                                   // a Tuesday
    expect(L.weekDate(1796601600)).to.equal("2026-12-07");
    expect(L.weekStart(M)).to.equal(M);
  });

  it("weekBlocks: the week holds the blocks from M up to, and not including, M + 7 days", async () => {
    const wb = await week();
    // By hand: the first block at or after M is the block that settled Q (time M + 65): nothing was mined between M - 59 and M + 65.
    // The last block before M + WEEK is the block of A's 50,000,000 lock (time M + WEEK - 1). A's notice is at exactly M + WEEK: next week.
    expect(wb.first).to.equal(rec.Q.blockNumber);
    expect(wb.last).to.equal(rec.lock50.blockNumber);
    expect(rec.notice50.blockNumber).to.equal(wb.last + 1);
    expect(wb.finished).to.equal(true);
    // and the same by walking every block
    let first = -1, last = -1;
    for (let n = 0, top = await ethers.provider.getBlockNumber(); n <= top; n++) { const t = await getBlock(n); if (t >= M && first < 0) first = n; if (t < M + WEEK) last = n; }
    expect([wb.first, wb.last]).to.deep.equal([first, last]);
    // a week that has not ended: the last block is the newest
    const mid = await L.weekBlocks(getBlock, M, rec.settle4200.blockNumber);
    expect([mid.last, mid.finished]).to.deep.equal([rec.settle4200.blockNumber, false]);
  });

  it("creditRace: fee * s / S in whole wei, rounded down", () => {
    // fee 1, three wallets with 1 each: 1e18 * 1e18 / 3e18 = 333333333333333333 each (the last wei is not credited)
    const c = L.creditRace({ fee: TOK, stakes: new Map([["0xa", TOK], ["0xb", TOK], ["0xc", TOK]]) });
    expect([...c.values()]).to.deep.equal([333333333333333333n, 333333333333333333n, 333333333333333333n]);
    // race R4: fee 5, stakes 50, 50, 50 of 150: 5e18 * 50e18 / 150e18 = 1.6666...e18 -> 1666666666666666666
    const r4 = L.creditRace({ fee: 5n * TOK, stakes: new Map([["h", 50n * TOK], ["a2", 50n * TOK], ["b1", 50n * TOK]]) });
    expect(r4.get("a2")).to.equal(1666666666666666666n);
    // race R2: fee 3, a3 60, z 30, a1 30 of 120: 1.5, 0.75, 0.75
    const r2 = L.creditRace({ fee: 3n * TOK, stakes: new Map([["a3", 60n * TOK], ["z", 30n * TOK], ["a1", 30n * TOK]]) });
    expect([r2.get("a3"), r2.get("z"), r2.get("a1")]).to.deep.equal([1500000000000000000n, 750000000000000000n, 750000000000000000n]);
    expect(L.creditRace({ fee: 5n, stakes: new Map() }).size).to.equal(0);
  });

  it("the game's logs build the races of the week: thirteen end in it, one of them cancelled, P is the week before", async () => {
    const wb = await week();
    const races = L.buildRaces(await readGrid(), wb);
    // Q, R1, R2, R3, R4, R5, R6, R10, R11, R12, R7, R8, R9 = 13 races, in the order they were settled. P settled before M and is left out.
    expect(races.map((r) => r.round)).to.deep.equal([-60, 300, 600, 900, 1200, 1500, 1800, 2100, 2700, 2880, 3600, 4200, WEEK - 300].map((o) => Number(roundOf(o))));
    expect(races.filter((r) => r.voided).length).to.equal(1);
    // fees by hand: Q 2, R1 10, R2 3, R3 4, R4 5, R5 0 (cancelled), R6 12, R10 3, R11 20, R12 4, R7 5, R8 3, R9 2
    expect(races.map((r) => r.fee)).to.deep.equal([2, 10, 3, 4, 5, 0, 12, 3, 20, 4, 5, 3, 2].map((f) => BigInt(f) * TOK));
    // the settle of R7 and B's notice are in one block, the settle first in the block's log order
    expect(rec.settle3600.blockNumber).to.equal(rec.noticeB.blockNumber);
    const s = rec.settle3600.logs.find((l) => l.address === grid.target), n = rec.noticeB.logs.find((l) => l.address === bond.target);
    expect(s.index).to.be.lessThan(n.index);
  });

  it("the bond of each host over time: lowest and highest, Unlocked changes nothing", async () => {
    const wb = await week(), ev = await readBond();
    const A = L.bondTimeline(ev.filter((e) => e.holder === lowerAddr(hostA) && e.block >= wb.first), 3000000n * TOK);
    // A: 3,000,000 - 500,000 (notice) = 2,500,000, + 500,000 (withdrawn) = 3,000,000, + 50,000,000 (lock) = 53,000,000. The notice on the 50,000,000 is the next week.
    expect(L.lowestBond(A, wb.first, wb.last)).to.equal(2500000n * TOK);
    expect(L.highestBond(A, wb.first, wb.last)).to.equal(53000000n * TOK);
    expect(L.bondAt(A, wb.last)).to.equal(53000000n * TOK);                         // the value a reading at the close would have taken (finding M1)
    expect(L.bondAt(A, rec.notice50.blockNumber)).to.equal(3000000n * TOK);          // after the notice on 50,000,000
    // B: 1,000,000, notice on all of it in R7's block: 0. The Unlocked event of the week after changes nothing.
    const evB = ev.filter((e) => e.holder === lowerAddr(hostB) && e.block >= wb.first);
    expect(evB.map((e) => e.type)).to.deep.equal(["NoticeGiven", "Unlocked"]);
    const B = L.bondTimeline(evB, 1000000n * TOK);
    expect(L.lowestBond(B, wb.first, wb.last)).to.equal(0n);
    expect(L.highestBond(B, wb.first, wb.last)).to.equal(1000000n * TOK);
    expect(L.bondAt(B, rec.unlockB.blockNumber)).to.equal(0n);
    expect(await bond.bondOf(hostA.address, { blockTag: wb.last })).to.equal(L.bondAt(A, wb.last));   // the replay agrees with the contract
    expect(await bond.bondOf(hostB.address, { blockTag: wb.last })).to.equal(0n);
    // a wrong start is caught: the events themselves carry the bond after them
    expect(() => L.bondTimeline(ev.filter((e) => e.holder === lowerAddr(hostA) && e.block >= wb.first), 1n)).to.throw(/goes below zero|does not add up/);
  });

  describe("tableWeek, host A (bond 3,000,000)", () => {
    it("credited 29.916666666666666666 HYPE, covered 10 (the lowest bond 2.5 million counts as 2), kickback 3", async () => {
      const w = await weekOf(hostA, [a1, a2, a3]);
      expect(w.bondAtStart).to.equal(3000000n * TOK);
      const r = w.res;
      // credited, race by race (members a1, a2, a3; hostA's own 50 in R4 and the house race R3 are left out):
      //   Q   a2: 2e18 * 20/40                        = 1.000000000000000000
      //   R1  a1 5 + a2 5   (10e18 * 100/200 each)    = 10.000000000000000000
      //   R2  a3 1.5 + a1 0.75 (3e18 * 60/120, 30/120) = 2.250000000000000000   (z's 0.75 is nobody's)
      //   R3  the house staked: skipped
      //   R4  a2: 5e18 * 50/150, rounded down         = 1.666666666666666666   (hostA's 1.666... is not credited)
      //   R5  cancelled: skipped
      //   R6  a1 6 + a2 4 (12e18 * 120/240, 80/240)   = 10.000000000000000000
      //   R7  a3: 5e18 * 50/100                       = 2.500000000000000000
      //   R8  a1: 3e18 * 30/60                        = 1.500000000000000000
      //   R9  a2: 2e18 * 20/40                        = 1.000000000000000000
      //   total 1 + 10 + 2.25 + 1.666666666666666666 + 10 + 2.5 + 1.5 + 1 = 29.916666666666666666
      expect(r.credited).to.equal(29916666666666666666n);
      // covered: the lowest bond of the week is 3,000,000 - 500,000 = 2,500,000 -> floor(2.5) = 2 million -> 5 * 2 = 10 HYPE.
      // (The bond at the close, 53,000,000, would have covered 265 HYPE and paid on all 29.9: the M1 attack. It does not.)
      expect(r.lowestBond).to.equal(2500000n * TOK);
      expect(r.covered).to.equal(10n * TOK);
      // kickback 30% of 10 HYPE
      expect(r.kickbackHype).to.equal(3n * TOK);
      expect(r.racesCounted).to.equal(8);                                              // Q R1 R2 R4 R6 R7 R8 R9
      expect(r.racesSkipped).to.deep.equal({ house: 1, hostUnderBond: 0, voided: 1 }); // R3, none, R5
      expect(r.underAllWeek).to.equal(false);
    });
  });

  describe("tableWeek, host B (bond exactly 1,000,000, notice mid-week)", () => {
    it("credited 7.166666666666666666 HYPE, lowest bond 0, covered 0, kickback 0", async () => {
      const w = await weekOf(hostB, [b1]);
      expect(w.bondAtStart).to.equal(1000000n * TOK);
      const r = w.res;
      // b1 credited: Q 2e18 * 20/40 = 1; R4 5e18 * 50/150 = 1.666666666666666666; R6 12e18 * 40/240 = 2;
      // R7 5e18 * 50/100 = 2.5 (settled before the notice in the same block, and a bond of exactly 1,000,000 is enough).
      // R3 house: skipped. R8: B's bond is 0, under the setting: skipped (b1's 1.5 is not credited). R5 cancelled.
      // total 1 + 1.666666666666666666 + 2 + 2.5 = 7.166666666666666666
      expect(r.credited).to.equal(7166666666666666666n);
      expect(r.lowestBond).to.equal(0n);
      expect(r.covered).to.equal(0n);                                                  // min(7.17, 5 * floor(0 / 1e6) = 0)
      expect(r.kickbackHype).to.equal(0n);
      expect(r.racesCounted).to.equal(4);                                              // Q R4 R6 R7
      // skipped: house R3; under the setting R8 and R9 (every race settled after the notice, whoever played); cancelled R5
      expect(r.racesSkipped).to.deep.equal({ house: 1, hostUnderBond: 2, voided: 1 });
      expect(r.underAllWeek).to.equal(false);                                          // it was at the setting until the notice
    });

    it("the same week for a host that never gave notice: 8.666666666666666666 credited, covered 5, kickback 1.5", async () => {
      const w = await weekOf(hostB, [b1]);
      const r = L.tableWeek({ members: [lowerAddr(b1)], host: lowerAddr(hostB), houseWallet: lowerAddr(house), races: w.races, bondEvents: [], bondAtStart: 1000000n * TOK, range: w.range, settings: SETTINGS });
      // now R8 counts too: 7.166666666666666666 + 1.5 = 8.666666666666666666. Lowest bond 1,000,000 -> 1 million -> cover 5 HYPE.
      expect(r.credited).to.equal(8666666666666666666n);
      expect(r.covered).to.equal(5n * TOK);                                            // min(8.67, 5 * 1)
      expect(r.kickbackHype).to.equal(1500000000000000000n);                           // 30% of 5
      expect(r.racesCounted).to.equal(5);
      expect(r.racesSkipped).to.deep.equal({ house: 1, hostUnderBond: 0, voided: 1 });
    });
  });

  describe("tableWeek, host C (a table opened mid-week, rule of the later start)", () => {
    it("measured from the block it was opened in: lowest bond 2,000,000, races before it do not count, a late lock does not raise the cover", async () => {
      const wb = await week();
      // the table is opened in the first block at or after M + 2500: found by the same binary search as the week
      const openBlock = await L.firstBlockAtOrAfter(getBlock, M + 2500, wb.first, wb.last);
      expect(openBlock).to.equal(rec.openC.blockNumber);
      const w = await weekOf(hostC, [c1], { openBlock });
      expect(w.bondAtStart).to.equal(0n);                                              // nothing locked before the week
      const r = w.res;
      // c1 credited, from the opening block on:
      //   R10 (settled before the table was opened): 3e18 * 30/60 = 1.5, NOT counted
      //   R11  20e18 * 400/600 = 13.3333... -> 13.333333333333333333
      //   R12  4e18 * 40/80                = 2.000000000000000000
      //   total 13.333333333333333333 + 2 = 15.333333333333333333
      expect(r.credited).to.equal(15333333333333333333n);
      // lowest bond from the opening block on: the 2,000,000 locked at +1100 (before the opening). Before it, from the start of
      // the week, the bond was 0, and that part of the week does not count. The 30,000,000 locked at WEEK-100 leaves the lowest at 2,000,000.
      expect(r.lowestBond).to.equal(2000000n * TOK);
      expect(r.highestBond).to.equal(32000000n * TOK);
      // covered = min(15.33, 5 * 2) = 10. With the bond at the close (32,000,000) it would be all 15.33; measured from the week's first block it would be 0.
      expect(r.covered).to.equal(10n * TOK);
      expect(r.kickbackHype).to.equal(3n * TOK);                                       // 30% of 10
      expect(r.racesCounted).to.equal(2);                                              // R11 R12
      // after the opening: R7 R8 R9 R11 R12 settle, none with the house, none cancelled (R5 was before), the bond never under the setting
      expect(r.racesSkipped).to.deep.equal({ house: 0, hostUnderBond: 0, voided: 0 });
      // the same table measured from the week's first block (the old rule): lowest 0, covered 0, and R10 counts
      const old = (await weekOf(hostC, [c1])).res;
      expect([old.credited, old.lowestBond, old.covered]).to.deep.equal([16833333333333333333n, 0n, 0n]);   // 15.333333333333333333 + 1.5
    });
  });

  describe("rules", () => {
    it("a host is never credited for its own stake, and the house voids a race for every table", async () => {
      const w = await weekOf(hostA, [a1, a2, a3, hostA]);                               // even listed as a member the host is left out
      expect(w.res.credited).to.equal(29916666666666666666n);
      const all = L.tableWeek({ members: [a1, a2, a3, b1, z].map(lowerAddr), host: lowerAddr(hostA), houseWallet: lowerAddr(house), races: w.races, bondEvents: w.mine, bondAtStart: w.bondAtStart, range: w.range, settings: SETTINGS });
      // everyone but the house and c1 as members of A: Q 2 + R1 10 + R2 3 + R4 (a2 1.666666666666666666 + b1 1.666666666666666666) + R6 12 + R7 5 + R8 3 + R9 2 = 40.333333333333333332,
      // and z's shares of R10 (30/60 of 3 = 1.5), R11 (200/600 of 20 = 6.666666666666666666) and R12 (40/80 of 4 = 2): 40.333333333333333332 + 1.5 + 6.666666666666666666 + 2 = 50.499999999999999998
      expect(all.credited).to.equal(50499999999999999998n);
      // with no house wallet named, R3 (fee 4, stakes house 40, b1 20, a1 40 of 100) would count for b1 and a1: 4e18 * 20/100 + 4e18 * 40/100 = 0.8 + 1.6 = 2.4 more
      const noHouse = L.tableWeek({ members: [a1, a2, a3, b1, z].map(lowerAddr), host: lowerAddr(hostA), houseWallet: "", races: w.races, bondEvents: w.mine, bondAtStart: w.bondAtStart, range: w.range, settings: SETTINGS });
      expect(noHouse.credited - all.credited).to.equal(2400000000000000000n);
    });

    it("a host whose bond is under the setting the whole week is flagged for the closing rule (11 races pass the other rules: 13 less the house race and the cancelled one)", async () => {
      const w = await weekOf(hostA, [a1]);
      const r = L.tableWeek({ members: [lowerAddr(a1)], host: lowerAddr(hostA), houseWallet: lowerAddr(house), races: w.races, bondEvents: [], bondAtStart: 999999n * TOK, range: w.range, settings: SETTINGS });
      expect(r.underAllWeek).to.equal(true);
      expect(r.credited).to.equal(0n);
      expect(r.racesSkipped).to.deep.equal({ house: 1, hostUnderBond: 11, voided: 1 });
      expect(r.covered).to.equal(0n);
    });
  });

  describe("price and purse (the burn fund's figures are given, no swap exists on this chain)", () => {
    it("the burn fund on this chain bought nothing, so the week's kickback is 0", async () => {
      const wb = await week();
      const spent = (await burn.totalSpent({ blockTag: wb.last })) - (await burn.totalSpent({ blockTag: wb.first - 1 }));
      const burned = (await burn.totalBurned({ blockTag: wb.last })) - (await burn.totalBurned({ blockTag: wb.first - 1 }));
      expect([spent, burned]).to.deep.equal([0n, 0n]);
      expect(L.kickbackTokens(3n * TOK, spent, burned)).to.equal(0n);
    });

    it("kickbackTokens: 3 HYPE kickback, 40 HYPE spent, 7,777,777 tokens burned", () => {
      // 3e18 * 7,777,777e18 / 40e18 = 3 * 7,777,777 / 40 = 23,333,331 / 40 = 583,333.275 tokens
      expect(L.kickbackTokens(3n * TOK, 40n * TOK, 7777777n * TOK)).to.equal(583333275000000000000000n);
      expect(L.kickbackTokens(0n, 40n * TOK, 7777777n * TOK)).to.equal(0n);           // B's kickback is 0 whatever the price
      expect(L.kickbackTokens(3n * TOK, 0n, 0n)).to.equal(0n);                         // no HYPE spent: no price, no kickback
      expect(L.kickbackTokens(3n * TOK, 0n, 5n)).to.equal(0n);
      // a price of exactly 8,000,000 tokens for 40 HYPE: 3 * 8,000,000 / 40 = 600,000 tokens
      expect(L.kickbackTokens(3n * TOK, 40n * TOK, 8000000n * TOK)).to.equal(600000n * TOK);
    });

    it("purseScale: at most 5% of the purse is paid in a week, all claims scaled together", () => {
      const claim = 583333275000000000000000n;                                         // 583,333.275 tokens
      // purse 10,000,000 -> limit 500,000. 583,333.275 > 500,000, so scale = 500,000 / 583,333.275 = 0.857142857... -> 857142 parts per million
      const s = L.purseScale(claim, 10000000n * TOK);
      expect(s).to.equal(857142n);
      // payable = 583,333.275 * 857,142 / 1,000,000 = 499,999.45000005 tokens: just under the limit, never over it
      expect(L.applyScale(claim, s)).to.equal(499999450000050000000000n);
      expect(L.applyScale(claim, s) <= 500000n * TOK).to.equal(true);
      // purse 100,000,000 -> limit 5,000,000 >= claim: not binding
      expect(L.purseScale(claim, 100000000n * TOK)).to.equal(PPM);
      // a claim exactly at the limit is not scaled; one wei over is
      expect(L.purseScale(500000n * TOK, 10000000n * TOK)).to.equal(PPM);
      expect(L.purseScale(500000n * TOK + 1n, 10000000n * TOK)).to.equal(999999n);     // 5e23 * 1e6 / (5e23 + 1) = 999999.99... -> 999999
      // nothing claimed, or an empty purse
      expect(L.purseScale(0n, 10000000n * TOK)).to.equal(PPM);
      expect(L.purseScale(claim, 0n)).to.equal(0n);
      // two tables: A 583,333.275 and a second claim of 416,666.725 make 1,000,000 together; purse 10,000,000 -> limit 500,000 -> exactly 500000 ppm
      expect(L.purseScale(1000000n * TOK, 10000000n * TOK)).to.equal(500000n);
    });

    it("the whole statement for the week, A and B together", async () => {
      const a = (await weekOf(hostA, [a1, a2, a3])).res, b = (await weekOf(hostB, [b1])).res;
      const tokensA = L.kickbackTokens(a.kickbackHype, 40n * TOK, 7777777n * TOK), tokensB = L.kickbackTokens(b.kickbackHype, 40n * TOK, 7777777n * TOK);
      expect([tokensA, tokensB]).to.deep.equal([583333275000000000000000n, 0n]);
      const scale = L.purseScale(tokensA + tokensB, 10000000n * TOK);
      expect(scale).to.equal(857142n);
      expect(L.applyScale(tokensA, scale)).to.equal(499999450000050000000000n);
      expect(L.applyScale(tokensB, scale)).to.equal(0n);
      // and a week with no burn: 0 for both
      expect([a, b].map((r) => L.kickbackTokens(r.kickbackHype, 0n, 0n))).to.deep.equal([0n, 0n]);

      const c = (await weekOf(hostC, [c1], { openBlock: rec.openC.blockNumber })).res, tokensC = L.kickbackTokens(c.kickbackHype, 40n * TOK, 7777777n * TOK);
      expect(tokensC).to.equal(583333275000000000000000n);                             // the same 3 HYPE kickback at the same price as A. C is left out of the purse figures above, which are A and B
      const f = (v) => ethers.formatEther(v);
      console.log("\n    hand-worked figures of the week (all amounts in whole units; HYPE for fees, tokens for the rest)");
      console.log("    table  credited               covered  kickback  lowest bond  races  skipped(house/under/void)  tokens(40 HYPE, 7,777,777 burned)  payable(purse 10,000,000)");
      console.log("    A      " + f(a.credited).padEnd(22) + f(a.covered).padEnd(9) + f(a.kickbackHype).padEnd(10) + f(a.lowestBond).slice(0, -2).padEnd(13) + String(a.racesCounted).padEnd(7) + Object.values(a.racesSkipped).join("/").padEnd(27) + f(tokensA).padEnd(34) + f(L.applyScale(tokensA, scale)));
      console.log("    B      " + f(b.credited).padEnd(22) + f(b.covered).padEnd(9) + f(b.kickbackHype).padEnd(10) + f(b.lowestBond).slice(0, -2).padEnd(13) + String(b.racesCounted).padEnd(7) + Object.values(b.racesSkipped).join("/").padEnd(27) + f(tokensB).padEnd(34) + f(L.applyScale(tokensB, scale)));
      console.log("    C      " + f(c.credited).padEnd(22) + f(c.covered).padEnd(9) + f(c.kickbackHype).padEnd(10) + f(c.lowestBond).slice(0, -2).padEnd(13) + String(c.racesCounted).padEnd(7) + Object.values(c.racesSkipped).join("/").padEnd(27) + f(tokensC).padEnd(34) + "(opened mid-week, not in the purse figures)");
      console.log("    purse scale " + scale + " ppm");
    });
  });
});
