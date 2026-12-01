// Final independent review of Grid (matched stakes rule) and BurnFund as patched. 1 Dec 2026.
// Report: design/research/contracts-v2/final-review.md. The reviewer wrote none of the contracts or earlier tests.
//
// Every test here PASSES. A test whose name starts with "FINDING" pins an attack or a gap with exact numbers:
// it passes because the attack works as written. The others pin a claim that held.
// The rule is checked against a model written here from the rule's words, not the builder's model.
//
// Run: npx hardhat test test/ReviewFinal.test.js
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, ALL, MIN, sum, candle, withHash, setup } = require("./shared");

const DAY = 86400n;
const DEAD = "0x000000000000000000000000000000000000dEaD";
const T = (n) => ethers.parseEther(String(n)); // token units, 18 decimals
const f = (v) => ethers.formatEther(v);
const bal = (addr) => ethers.provider.getBalance(addr);
const deploy = async (name, ...args) => (await ethers.getContractFactory(name)).deploy(...args);
const say = (s) => console.log("        " + s);

// The rule, from its words: the winner takes from every other square the smaller of the two stakes. The fee is a
// share of what was taken. The winner is paid its stake plus what it took less the fee. Every other square is paid
// what was not taken from it.
function model(tiles, w, feeBps) {
  const ws = tiles[w];
  const pays = Array(25).fill(0n);
  let taken = 0n;
  for (let i = 0; i < 25; i++) {
    if (i === w) continue;
    const lost = tiles[i] < ws ? tiles[i] : ws;
    taken += lost;
    pays[i] = tiles[i] - lost;
  }
  const fee = (taken * BigInt(feeBps)) / 10000n;
  pays[w] = ws + taken - fee;
  return { pays, taken, fee };
}

// The launch terms as keeper/deploy.mjs sets them: jackpot multiple to 0 first, then the whole fee to the treasury.
async function launchTerms(grid) {
  await grid.setJackpot(1000, 0);
  await grid.setFee(1000, 0);
}
async function launched() {
  const x = await setup({ jackpot: true });
  await launchTerms(x.grid);
  return x;
}

// Plays one board once for every backed square winning: the "every backed runner equally likely" case, exactly.
// entries: [{ who, tiles, amounts }]. Every settled round is checked against the model. Returns, per wallet, what
// it staked over the cycle, what it can collect, and its share of the fee in the rounds a square of its own won.
// The identity checked for every wallet: staked - collected = its fee share (to the rounding dust). In words:
// before the fee every wallet gets back exactly what it put in, and the fee makes it less.
async function cycle(x, entries) {
  const { grid } = x;
  const tiles = Array(25).fill(0n);
  const mine = new Map();
  for (const e of entries) {
    if (!mine.has(e.who.address)) mine.set(e.who.address, Array(25).fill(0n));
    e.tiles.forEach((t, i) => { tiles[t] += e.amounts[i]; mine.get(e.who.address)[t] += e.amounts[i]; });
  }
  const backed = ALL.filter((t) => tiles[t] > 0n);
  const total = sum(tiles);
  const out = { rounds: 0, voids: 0, fees: 0n, total, backed, of: (who) => out.by.get(who.address), by: new Map() };
  for (const [addr, m] of mine) out.by.set(addr, { stake: sum(m), in: 0n, got: 0n, feeShare: 0n });
  for (const w of backed) {
    const r = await x.freshRound();
    for (const e of entries) await x.enter(e.who, r, e.tiles, e.amounts);
    await x.toSettle(r);
    await x.settle(r, candle({ [w]: 50 }));
    const R = await grid.rounds(r);
    out.rounds++;
    if (R.state === 2n) out.voids++;
    else {
      const m = model(tiles, w, R.feeBps);
      expect([...(await grid.paysOf(r))], "pays of round " + r).to.deep.equal(m.pays);
      expect([R.winner, R.fee, R.paid, R.jackpotPaid]).to.deep.equal([BigInt(w), m.fee, total - m.fee, 0n]);
      out.fees += R.fee;
      for (const [addr, mm] of mine) out.by.get(addr).feeShare += (m.fee * mm[w]) / tiles[w];
    }
    for (const [addr] of mine) { const o = out.by.get(addr); o.in += o.stake; o.got += await grid.owed(addr, [r]); }
  }
  let collected = 0n;
  for (const o of out.by.values()) {
    const gap = o.in - o.got - o.feeShare; // rounding only: at most a wei per square per round, plus one for the fee share
    expect(gap >= 0n && gap <= BigInt(out.rounds * 26), "a wallet's result over the cycle is minus its own fee share: gap " + gap).to.equal(true);
    collected += o.got;
  }
  const dust = total * BigInt(out.rounds) - collected - out.fees;
  expect(dust >= 0n && dust <= BigInt(out.rounds * 25 * mine.size), "stakes = collected + fees + dust").to.equal(true);
  return out;
}
const line = (name, o) => name + " staked " + f(o.in) + ", collects " + f(o.got) + " (" + (o.got >= o.in ? "+" : "-") + f(o.got >= o.in ? o.got - o.in : o.in - o.got) + ")";
// Three honest stakes of very different size, used as the board the one owner plays against.
const honest = (x) => [
  { who: x.a, tiles: [3], amounts: [E(2)] },
  { who: x.b, tiles: [9], amounts: [E(0.3)] },
  { who: x.c, tiles: [15], amounts: [E(0.05)] },
];

describe("Final review", function () {
  this.timeout(900000);

  // ================================================================ 2a
  describe("2a arithmetic: pays, remainder, claims", () => {
    it("the pays of a round add up to its total less the fee to the wei, and every claim is paid in any order: 40 boards of awkward stakes at the launch terms", async () => {
      const x = await launched();
      const { grid, keeper } = x;
      await grid.setMaxPot(0);
      await grid.setMinStake(1);
      let seed = 20261201n;
      const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((seed >> 33n) % BigInt(n)); };
      const pick = (xs) => xs[rand(xs.length)];
      let dust = 0n, worst = 0n, back = 0, deepest = 0, zeroFee = 0, maxGas = 0n;
      for (let k = 0; k < 40; k++) {
        const r = await x.freshRound();
        const who = x.players.slice(0, 2 + rand(7));
        const hot = rand(25);
        for (const p of who) {
          const tiles = Array.from({ length: 1 + rand(5) }, () => (rand(3) === 0 ? hot : rand(25)));
          const amounts = tiles.map(() => {
            const kind = rand(5);
            if (kind === 0) return BigInt(1 + rand(9));                                   // a few wei
            if (kind === 1) return pick([3n, 7n, 1000003n, 999999999999999989n]);          // primes, so shares do not divide
            if (kind === 2) return MIN;
            if (kind === 3) return E(1 + rand(30)) / 7n;
            return E(1 + rand(4000)) / 1000n + BigInt(rand(1000));
          });
          await x.enter(p, r, tiles, amounts);
        }
        const tiles = [...(await grid.tilesOf(r))];
        const total = sum(tiles);
        const w = pick(ALL.filter((t) => tiles[t] > 0n));
        await x.toSettle(r);
        const [o, c] = withHash(r, candle({ [w]: 50 }), 1000, k % 4 === 0, w === 24 ? 23 : 24); // every fourth candle would hit a jackpot that is on
        const rc = await (await grid.connect(keeper).settle(r, o, c, { gasLimit: 1500000 })).wait();
        if (rc.gasUsed > maxGas) maxGas = rc.gasUsed;
        const R = await grid.rounds(r);
        const pays = [...(await grid.paysOf(r))];
        const m = model(tiles, w, 1000);
        expect([R.state, R.winner], "round " + k).to.deep.equal([1n, BigInt(w)]);
        expect(pays, "round " + k + " pays").to.deep.equal(m.pays);
        expect(sum(pays), "round " + k + ": pays = total - fee, no remainder").to.equal(total - m.fee);
        expect([R.fee, R.paid, R.jackpotPaid]).to.deep.equal([m.fee, total - m.fee, 0n]);
        for (const t of ALL) expect(pays[t] <= tiles[t] || t === w, "a losing square is paid more than its stake").to.equal(true);
        const depth = pays.filter((v) => v > 0n).length;
        expect(R.paidTiles).to.equal(BigInt(depth));
        if (depth > 1) back++;
        if (depth > deepest) deepest = depth;
        if (m.fee === 0n) zeroFee++;
        // Claims in a shuffled order. Each is paid exactly what the view said; nobody is left short.
        let out = 0n;
        const order = who.slice();
        for (let i = order.length - 1; i > 0; i--) { const j = rand(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
        for (const p of order) {
          const h = await grid.owed(p.address, [r]);
          out += h;
          if (h === 0n) await expect(grid.connect(p).claim([r])).to.be.revertedWithCustomError(grid, "NothingToClaim");
          else await expect(grid.connect(p).claim([r])).to.changeEtherBalance(p, h);
        }
        const short = R.paid - out;
        expect(short >= 0n && short < BigInt(who.length * depth) + 1n, "round " + k + ": claims never exceed the round's pay, dust under a wei per player per paid square").to.equal(true);
        dust += short;
        if (short > worst) worst = short;
        // The books with nothing pending: balance = unpaid fees + dust. The jackpot never moved.
        expect(await grid.jackpot()).to.equal(0n);
        expect((await x.balance()) - (await grid.treasuryOwed()), "round " + k + " books").to.equal(dust);
      }
      say("2a: 40 boards, " + back + " gave stake back to a losing square (most squares paid in one round: " + deepest + "), " + zeroFee + " with a fee of 0. Dust left in the contract " + dust + " wei in all, at most " + worst + " in one round. Dearest settle " + maxGas + " gas");
      expect(back).to.be.gt(15);
      expect(deepest).to.be.gt(8);
    });

    it("the last claimer of a square whose pay does not divide is still paid, and the odd wei stays behind for good", async () => {
      const x = await launched();
      const { grid, a, b, c, d } = x;
      await grid.setMinStake(1);
      const r = await x.freshRound();
      await x.enter(a, r, [0], [3n]);
      await x.enter(b, r, [0], [3n]);
      await x.enter(c, r, [0], [4n]);
      await x.enter(d, r, [1], [3n]);
      await x.toSettle(r);
      await x.settle(r, candle({ 1: 50 }));
      // Square 1 (3 wei) takes 3 of the 10 wei on square 0. The fee on 3 wei rounds to 0. Square 0 has 7 back.
      expect([...(await grid.paysOf(r))].slice(0, 2)).to.deep.equal([7n, 6n]);
      expect((await grid.rounds(r)).fee).to.equal(0n);
      // 3/10, 3/10 and 4/10 of 7 wei: 2, 2 and 2. One wei cannot be split.
      for (const p of [c, a, b]) await expect(grid.connect(p).claim([r])).to.changeEtherBalance(p, 2n);
      await expect(grid.connect(d).claim([r])).to.changeEtherBalance(d, 6n);
      expect(await x.balance()).to.equal(1n);
      expect((await grid.treasuryOwed()) + (await grid.jackpot())).to.equal(0n);
    });
  });

  // ================================================================ 2b
  describe("2b every backed runner equally likely: no arrangement of one owner's stakes comes out ahead", () => {
    it("covering the field: 0.1 on each of the 23 unbacked runners against two honest stakes. Fee 10%: down 5.52 on 57.5. Fee 0: exactly level", async () => {
      const x = await launched();
      const { grid, a, b, d } = x;
      const others = ALL.filter((t) => t !== 7 && t !== 12);
      const board = [
        { who: a, tiles: [7], amounts: [E(1)] },
        { who: b, tiles: [12], amounts: [E(0.5)] },
        { who: d, tiles: others, amounts: others.map(() => E(0.1)) },
      ];
      const o = await cycle(x, board);
      say("cover the field, 25 orders: " + line("owner", o.of(d)) + ". " + line("honest 1.0", o.of(a)) + ". " + line("honest 0.5", o.of(b)) + ". Fees " + f(o.fees));
      // The owner's square wins 23 times: it takes 0.1 from each of 24 squares, 22 of them its own, pays 0.24 of
      // fee and is paid 2.26. The two times an honest square wins it loses all 2.3.
      expect([o.of(d).got, o.of(d).in]).to.deep.equal([E(51.98), E(57.5)]);
      expect([o.of(a).got, o.of(a).in]).to.deep.equal([E(24.72), E(25)]);
      expect([o.of(b).got, o.of(b).in]).to.deep.equal([E(12.22), E(12.5)]);
      expect(o.fees).to.equal(E(6.08));
      // Before the fee: the same board with the fee at 0. Every wallet gets back exactly what it staked.
      await grid.setFee(0, 0);
      const z = await cycle(x, board);
      for (const who of [a, b, d]) expect(z.of(who).got, "fee 0: level").to.equal(z.of(who).in);
      expect(z.fees).to.equal(0n);
    });

    it("mirroring the largest stake: 2 HYPE on another runner next to a 2 HYPE stake. Down 0.235 on 8, its own fee", async () => {
      const x = await launched();
      const o = await cycle(x, [...honest(x), { who: x.d, tiles: [20], amounts: [E(2)] }]);
      say("mirror the largest, 4 orders: " + line("owner", o.of(x.d)) + ". " + line("honest 2.0", o.of(x.a)) + ". " + line("honest 0.3", o.of(x.b)) + ". " + line("honest 0.05", o.of(x.c)));
      expect([o.of(x.d).got, o.of(x.d).in]).to.deep.equal([E(7.765), E(8)]);
      expect([o.of(x.a).got, o.of(x.a).in]).to.deep.equal([E(7.765), E(8)]);
      for (const who of [x.a, x.b, x.c, x.d]) expect(o.of(who).got < o.of(who).in).to.equal(true);
    });

    it("many small stakes: the minimum on each of the 22 unbacked runners. Down 0.0528 on 0.55, and the honest stakes lose less than without it", async () => {
      const x = await launched();
      const others = ALL.filter((t) => ![3, 9, 15].includes(t));
      const o = await cycle(x, [...honest(x), { who: x.d, tiles: others, amounts: others.map(() => MIN) }]);
      say("many small, 25 orders: " + line("owner", o.of(x.d)) + ". " + line("honest 2.0", o.of(x.a)) + ". " + line("honest 0.3", o.of(x.b)) + ". " + line("honest 0.05", o.of(x.c)) + ". Fees " + f(o.fees));
      expect([o.of(x.d).got, o.of(x.d).in]).to.deep.equal([E(0.4972), E(0.55)]);
      for (const who of [x.a, x.b, x.c, x.d]) expect(o.of(who).got < o.of(who).in).to.equal(true);
    });

    it("one huge stake: 2.6 HYPE, filling the pot to 4.95. Down 0.235 on 10.4, and it takes no more than 2 from the 2 HYPE stake", async () => {
      const x = await launched();
      const o = await cycle(x, [...honest(x), { who: x.d, tiles: [20], amounts: [E(2.6)] }]);
      say("one huge stake, 4 orders: " + line("owner", o.of(x.d)) + ". " + line("honest 2.0", o.of(x.a)));
      expect([o.of(x.d).got, o.of(x.d).in]).to.deep.equal([E(10.165), E(10.4)]);
      expect([o.of(x.a).got, o.of(x.a).in]).to.deep.equal([E(7.765), E(8)]);
    });

    it("splitting one runner across three wallets never collects more than one wallet does: the same total, less a wei of rounding", async () => {
      const x1 = await launched();
      const one = await cycle(x1, [...honest(x1), { who: x1.d, tiles: [20], amounts: [E(1.2)] }]);
      const x2 = await launched();
      const three = await cycle(x2, [...honest(x2), { who: x2.d, tiles: [20], amounts: [E(0.4)] }, { who: x2.e, tiles: [20], amounts: [E(0.5)] }, { who: x2.f, tiles: [20], amounts: [E(0.3)] }]);
      const split = three.of(x2.d).got + three.of(x2.e).got + three.of(x2.f).got;
      say("split across wallets, 4 orders: one wallet collects " + f(one.of(x1.d).got) + " on 4.8, three wallets collect " + f(split) + " on 4.8");
      expect(one.of(x1.d).got).to.equal(E(4.645));
      // Each wallet's share is rounded down on its own, so three wallets get the same or a few wei less. Never more.
      expect(split <= E(4.645) && E(4.645) - split <= 12n, "split total " + split).to.equal(true);
      expect(split).to.equal(E(4.645) - 1n);
      for (const who of [x2.a, x2.b, x2.c]) expect(three.of(who).got).to.equal(one.of(x1[who === x2.a ? "a" : who === x2.b ? "b" : "c"]).got);
    });

    it("joining only when exactly one other player is in: on another runner both lose half the fee a round, on the same runner nothing moves, and a larger stake wins no more", async () => {
      const x = await launched();
      const { grid, a, d } = x;
      // Alone: refunded.
      const lone = await cycle(x, [{ who: a, tiles: [3], amounts: [E(2)] }]);
      expect([lone.voids, lone.of(a).got]).to.deep.equal([1, E(2)]);
      // Joined on another runner with 1 HYPE.
      const o = await cycle(x, [{ who: a, tiles: [3], amounts: [E(2)] }, { who: d, tiles: [5], amounts: [E(1)] }]);
      expect([o.of(d).got, o.of(d).in, o.of(a).got, o.of(a).in]).to.deep.equal([E(1.9), E(2), E(3.9), E(4)]);
      // Joined with 3 HYPE against the 2: it still takes only 2, and loses only 2.
      const big = await cycle(x, [{ who: a, tiles: [3], amounts: [E(2)] }, { who: d, tiles: [5], amounts: [E(3)] }]);
      expect([big.of(d).got, big.of(d).in, big.of(a).got, big.of(a).in]).to.deep.equal([E(5.8), E(6), E(3.8), E(4)]);
      // Joined on the same runner: a settled round in which nothing changes hands and no fee is taken.
      const same = await cycle(x, [{ who: a, tiles: [3], amounts: [E(2)] }, { who: d, tiles: [3], amounts: [E(1)] }]);
      expect([same.voids, same.fees, same.of(d).got, same.of(a).got]).to.deep.equal([0, 0n, E(1), E(2)]);
      say("join a lone player, 2 orders: joiner with 1.0 collects 1.9 on 2, with 3.0 collects 5.8 on 6, on the same runner gets its 1.0 back. The lone 2.0 collects 3.9 and 3.8 on 4");
      expect(await grid.jackpot()).to.equal(0n);
    });
  });

  // ================================================================ 2c
  describe("2c runners NOT equally likely: what a player who knows the likely winner can take", () => {
    it("against one naive stake it wins at most 0.9 of the smaller of the two stakes and risks exactly that smaller stake: dust takes dust, a huge stake takes one stake", async () => {
      const x = await launched();
      const { grid, a, d } = x;
      const rows = [];
      for (const [stake, win, lose, naiveBack] of [[E(0.01), E(0.019), E(0), E(0.99)], [E(1), E(1.9), E(0), E(0)], [E(3), E(3.9), E(2), E(0)]]) {
        // The informed runner (5) wins.
        let r = await x.freshRound();
        await x.enter(a, r, [0], [E(1)]);
        await x.enter(d, r, [5], [stake]);
        await x.toSettle(r);
        await x.settle(r, candle({ 5: 50, 0: 10 }));
        expect([await grid.owed(d.address, [r]), await grid.owed(a.address, [r])]).to.deep.equal([win, naiveBack]);
        // The naive runner (0) wins.
        r = await x.freshRound();
        await x.enter(a, r, [0], [E(1)]);
        await x.enter(d, r, [5], [stake]);
        await x.toSettle(r);
        await x.settle(r, candle({ 5: 10, 0: 50 }));
        expect(await grid.owed(d.address, [r])).to.equal(lose);
        rows.push(f(stake) + ": wins " + f(win - stake) + ", loses " + f(stake - lose));
      }
      say("informed stake against a naive 1.0: " + rows.join(" | "));
    });

    it("FINDING F1: against a full board the same stake wins 21.6 times itself and loses once itself, so it pays above a 4.42% chance. Recorded data: one runner is best of 25 in 11.6% of minutes", async () => {
      const x = await launched();
      const { grid, a, b, d } = x;
      // 24 runners hold 0.2 each. The informed wallet puts 0.2 on the 25th: the pot is exactly at its 5 HYPE limit.
      const first = ALL.slice(0, 12), second = ALL.slice(12, 24);
      let r = await x.freshRound();
      await x.enter(a, r, first, first.map(() => E(0.2)));
      await x.enter(b, r, second, second.map(() => E(0.2)));
      await x.enter(d, r, [24], [E(0.2)]);
      expect((await grid.rounds(r)).total).to.equal(await grid.maxPot());
      await x.toSettle(r);
      await x.settle(r, candle({ 24: 50, 0: 10 }));
      expect(await grid.owed(d.address, [r])).to.equal(E(4.52)); // 0.2 back and 4.32 won: 21.6 times the stake
      expect((await grid.rounds(r)).fee).to.equal(E(0.48));
      // The round it loses costs it its stake and no more.
      r = await x.freshRound();
      await x.enter(a, r, first, first.map(() => E(0.2)));
      await x.enter(b, r, second, second.map(() => E(0.2)));
      await x.enter(d, r, [24], [E(0.2)]);
      await x.toSettle(r);
      await x.settle(r, candle({ 24: 10, 0: 50 }));
      expect(await grid.owed(d.address, [r])).to.equal(0n);
      // With a tenth of the stake it wins a tenth: what it can take scales with its own stake, square by square.
      r = await x.freshRound();
      await x.enter(a, r, first, first.map(() => E(0.2)));
      await x.enter(b, r, second, second.map(() => E(0.2)));
      await x.enter(d, r, [24], [E(0.02)]);
      await x.toSettle(r);
      await x.settle(r, candle({ 24: 50, 0: 10 }));
      expect(await grid.owed(d.address, [r])).to.equal(E(0.452));
      // Expectation per round for a win chance p: stake x (21.6 p - (1 - p)). Level at p = 1 / 22.6.
      const breakEven = 1 / 22.6;
      const ev = (p) => 21.6 * p - (1 - p);
      say("F1: full board, stake 0.2: wins 4.32 (21.6 x), loses 0.2. Break even win chance " + (100 * breakEven).toFixed(2) + "%. At 4% (even runners) " + ev(0.04).toFixed(3)
        + " stakes a round, at 11.62% (CASHCAT in qa/sim data, no live information) +" + ev(0.1162).toFixed(3) + ", at 12.98% (last minute's best scorer) +" + ev(0.1298).toFixed(3));
      expect(ev(0.04)).to.be.lt(0);
      expect(ev(0.1162)).to.be.gt(1.6);
    });
  });

  // ================================================================ 2d
  describe("2d dust on every unbacked runner", () => {
    it("FINDING F2: 0.001 on each of the 23 unbacked runners loses 0.0022 a round and decides 23 rounds in 25 for almost nothing: the two real stakes meet in 2 rounds of 25 and the fee falls from 0.1 to 0.0104 a round", async () => {
      const x = await launched();
      const { a, b, d } = x;
      const others = ALL.slice(2);
      const real = [{ who: a, tiles: [0], amounts: [E(1)] }, { who: b, tiles: [1], amounts: [E(1)] }];
      const plain = await cycle(x, real);
      const o = await cycle(x, [...real, { who: d, tiles: others, amounts: others.map(() => MIN) }]);
      say("F2 without dust, 2 orders: each honest 1.0 collects " + f(plain.of(a).got) + " on 2. Fees " + f(plain.fees) + " (" + f(plain.fees / 2n) + " a round)");
      say("F2 with dust, 25 orders: " + line("dust wallet", o.of(d)) + ". " + line("each honest 1.0", o.of(a)) + ". Fees " + f(o.fees) + " (" + f(o.fees / 25n) + " a round)");
      expect([plain.of(a).got, plain.of(a).in, plain.fees]).to.deep.equal([E(1.9), E(2), E(0.2)]);
      // Dust wins 23 times: it takes 0.001 from each of 24 squares, pays 0.0024 of fee, is paid 0.0226 on 0.023.
      // An honest square wins once each: it takes 1 from the other and 0.023 of dust, pays 0.1023, is paid 1.9207.
      expect([o.of(d).got, o.of(d).in]).to.deep.equal([E(0.5198), E(0.575)]);       // down 0.0552 over 25 rounds
      expect([o.of(a).got, o.of(a).in]).to.deep.equal([E(24.8977), E(25)]);         // down 0.1023, was down 0.1 every 2 rounds
      expect([o.of(b).got, o.of(b).in]).to.deep.equal([E(24.8977), E(25)]);
      expect(o.fees).to.equal(E(0.2598));
      // Per round the fee receiver gets 0.010392 where it got 0.1: nine tenths of the fee income is gone.
      expect(o.fees * 2n * 9n < plain.fees * 25n).to.equal(true);
    });
  });

  // ================================================================ 2e
  describe("2e a second wallet next to a lone player", () => {
    it("a lone player on ONE runner: dust earns the fee receiver 0.0001. To earn 0.25 a round it must put up 2.5 and lose it half the time", async () => {
      const x = await launched();
      const { a, e } = x;
      const dust = await cycle(x, [{ who: a, tiles: [5], amounts: [E(2.5)] }, { who: e, tiles: [6], amounts: [MIN] }]);
      expect(dust.fees).to.equal(E(0.0002)); // 0.0001 a round, whoever wins
      const real = await cycle(x, [{ who: a, tiles: [5], amounts: [E(2.5)] }, { who: e, tiles: [6], amounts: [E(2.5)] }]);
      // Fee 0.25 in each of the 2 rounds. The second wallet collects 4.75 on 5: down 0.25. If it also receives the
      // fees it is up 0.25 over the two rounds, 0.125 a round, and the lone player is down 0.125 a round.
      expect([real.fees, real.of(e).got, real.of(e).in, real.of(a).got]).to.deep.equal([E(0.5), E(4.75), E(5), E(4.75)]);
      say("2e one runner: dust next to a lone 2.5 makes a fee of 0.0001 a round. A matching 2.5 makes 0.25 a round and its wallet is down 0.125 a round before the fee comes back");
    });

    it("FINDING F3: a lone player on 24 runners is refunded, until any wallet adds 0.001: then every round takes a fee of 0.46 from it, 9.6% of its 4.8, and the 0.001 costs its owner 0.0001 a round", async () => {
      const x = await launched();
      const { a, e } = x;
      const spread = ALL.slice(0, 24);
      const mine = { who: a, tiles: spread, amounts: spread.map(() => E(0.2)) };
      // Alone, one order is enough to show it: a refund, whatever the prices.
      const r = await x.freshRound();
      await x.enter(a, r, mine.tiles, mine.amounts);
      await x.toSettle(r);
      await expect(x.settle(r, candle({ 0: 50 }))).to.emit(x.grid, "Voided").withArgs(r, 3);
      expect(await x.grid.owed(a.address, [r])).to.equal(E(4.8));
      // With 0.001 from a second wallet on one of the same runners.
      const o = await cycle(x, [mine, { who: e, tiles: [0], amounts: [MIN] }]);
      say("F3, 24 orders: " + line("lone player on 24 runners", o.of(a)) + ". " + line("the 0.001 wallet", o.of(e)) + ". Fees " + f(o.fees) + " (" + f(o.fees / 24n) + " a round)");
      expect(o.fees).to.equal(E(11.04)); // 0.46 in every one of the 24 rounds
      const lost = o.of(a).in - o.of(a).got;
      expect(lost > E(11.03) && lost < E(11.04)).to.equal(true);       // all of it fee: its own runners playing each other
      expect(o.of(e).in - o.of(e).got < E(0.0025)).to.equal(true);     // under 0.0001 a round
    });
  });

  // ================================================================ 2f
  describe("2f griefing and gas", () => {
    it("the dearest settle (25 runners backed, 25 paid) at the launch terms, with a jackpot hit, and with 57 cards queued since the round: all under half of the keeper's 1,500,000", async () => {
      const x = await setup({ jackpot: true });
      const { grid, keeper, a, b, c } = x;
      await grid.connect(c).seedJackpot({ value: E(100) });
      const most = ALL.slice(0, 24);
      const board = async () => {
        const r = await x.freshRound();
        await x.enter(a, r, most.slice(0, 12), most.slice(0, 12).map(() => E(0.2)));
        await x.enter(b, r, most.slice(12), most.slice(12).map(() => E(0.2)));
        await x.enter(c, r, [24], [MIN]); // the smallest stake wins, so every other runner has stake back
        return r;
      };
      const settle = async (r, oc) => (await (await grid.connect(keeper).settle(r, oc[0], oc[1], { gasLimit: 1500000 })).wait()).gasUsed;
      // Jackpot on, hit.
      let r = await board();
      await x.toSettle(r);
      const hit = await settle(r, withHash(r, candle({ 24: 50 }), 1000, true, 23));
      expect([(await grid.rounds(r)).paidTiles, (await grid.rounds(r)).jackpotPaid]).to.deep.equal([25n, E(0.2)]);
      // Launch terms.
      await launchTerms(grid);
      r = await board();
      await x.toSettle(r);
      const plain = await settle(r, candle({ 24: 50 }));
      expect((await grid.rounds(r)).paidTiles).to.equal(25n);
      // A round settled 57 minutes late while the keeper queued a new card every minute: settle walks back over them.
      r = await board();
      for (let k = 1; k <= 57; k++) {
        await x.roundAt(r + BigInt(k));
        await grid.connect(keeper).setCard(r + BigInt(k) + 2n, COINS, CAPS);
      }
      await x.roundAt(r + 59n);
      const cards = await grid.cardCount();
      const late = await settle(r, candle({ 24: 50 }));
      expect((await grid.rounds(r)).state).to.equal(1n);
      say("2f settle gas: 25 paid with a jackpot hit " + hit + ", 25 paid at the launch terms " + plain + ", the same 57 minutes late behind " + (cards - 1n) + " newer cards " + late + ". Keeper limit 1,500,000, block 30,000,000");
      for (const g of [hit, plain, late]) expect(g < 750000n, "under half the keeper's limit").to.equal(true);
    });

    it("FINDING F4 (page, not contract): the page's claim gas allowance of 200,000 + 60,000 a round is too small once rounds give stake back. Measured need for 20 rounds against the 1,400,000 the page would send", async () => {
      const x = await launched();
      const { grid, a, b, c, d, e } = x;
      const most = ALL.slice(0, 24);
      const pageLimit = (n) => 200000n + 60000n * BigInt(n);
      const play = async (enterAll, candleFor) => {
        const rs = [];
        for (let k = 0; k < 20; k++) {
          const r = await x.freshRound();
          await enterAll(r);
          rs.push(r);
        }
        await x.toSettle(rs[rs.length - 1]);
        for (const r of rs) await x.settle(r, candleFor);
        return rs;
      };
      // (1) An ordinary board: six runners with different stakes, the middle one wins, two larger ones have stake back.
      const ordinary = await play(async (r) => {
        await x.enter(b, r, [0, 1, 2, 3, 4, 5], [E(0.1), E(0.2), E(0.3), E(0.4), E(0.5), E(0.6)]);
        await x.enter(a, r, [2], [E(0.1)]);
      }, candle({ 2: 50 }));
      // (2) A minimum stake wins against a full board (the dust of F2): 25 runners paid. The claimer backed one runner.
      const dustOne = await play(async (r) => {
        await x.enter(b, r, most, most.map(() => E(0.01)));
        await x.enter(c, r, [24], [MIN]);
        await x.enter(d, r, [0], [E(0.01)]);
      }, candle({ 24: 50 }));
      // (3) The same, and the claimer backed 24 runners.
      const dustAll = await play(async (r) => {
        await x.enter(e, r, most, most.map(() => E(0.01)));
        await x.enter(c, r, [24], [MIN]);
      }, candle({ 24: 50 }));
      const need = {
        ordinary: await grid.connect(a).claim.estimateGas(ordinary),
        dustOne: await grid.connect(d).claim.estimateGas(dustOne),
        dustAll: await grid.connect(e).claim.estimateGas(dustAll),
      };
      const limit = pageLimit(20);
      say("F4: 20 rounds, page sends " + limit + " gas. Needed: ordinary rounds with stake back " + need.ordinary + ", dust won and claimer on one runner " + need.dustOne + ", dust won and claimer on 24 runners " + need.dustAll);
      // What happens with the page's limit, each case.
      const tryClaim = async (who, rs) => { try { await (await grid.connect(who).claim(rs, { gasLimit: limit })).wait(); return "collected"; } catch (err) { return "FAILED"; } };
      const got = { ordinary: await tryClaim(a, ordinary), dustOne: await tryClaim(d, dustOne), dustAll: await tryClaim(e, dustAll) };
      say("F4 with the page's limit: ordinary " + got.ordinary + ", claimer on one runner " + got.dustOne + ", claimer on 24 runners " + got.dustAll);
      expect(got.dustAll, "a spread player cannot collect 20 dust won rounds through the page").to.equal("FAILED");
      expect(need.dustAll > limit).to.equal(true);
      // Nothing is lost: the same rounds collect in smaller lots, or with more gas.
      await grid.connect(e).claim(dustAll.slice(0, 5));
      await grid.connect(e).claim(dustAll.slice(5), { gasLimit: 5000000 });
      expect(await grid.owed(e.address, dustAll)).to.equal(0n);
    });
  });

  // ================================================================ 3
  describe("3 jackpot off", () => {
    it("the order setJackpot(odds, 0) then setFee(1000, 0) passes the guard and the other order does not. At those terms a hitting candle pays nothing, the jackpot stays 0 and the whole fee reaches the burn fund", async () => {
      const [, , , , , , , , , , , payee] = await ethers.getSigners();
      const fund = await deploy("BurnFund", payee.address, 10000, BigInt(await time.latest()) + 90n * DAY);
      const x = await setup({ jackpot: true, treasury: fund.target });
      const { grid, a, b } = x;
      await fund.setGrid(grid.target);
      await expect(grid.setFee(1000, 0)).to.be.revertedWithCustomError(grid, "BadInput"); // the multiple is still 200
      await grid.setJackpot(1000, 0);
      await grid.setFee(1000, 0);
      expect([await grid.jackpotMult(), await grid.jackpotShareBps(), await grid.jackpotOdds(), await grid.feeBps()]).to.deep.equal([0n, 0n, 1000n, 1000n]);
      for (let k = 0; k < 3; k++) {
        const r = await x.freshRound();
        await x.enter(a, r, [0], [E(1)]);
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        const tx = x.settle(r, withHash(r, candle({ 0: 50, 1: 10 }), 1000, true)); // a candle that would hit one in 1000
        await expect(tx).to.emit(grid, "Settled");
        const R = await grid.rounds(r);
        expect([R.fee, R.jackpotPaid, R.jackpotMult, R.jackpotShareBps]).to.deep.equal([E(0.1), 0n, 0n, 0n]);
        expect(await grid.jackpot()).to.equal(0n);
        expect(await grid.owed(a.address, [r])).to.equal(E(1.9));
      }
      expect(await grid.treasuryOwed()).to.equal(E(0.3));
      await grid.connect(a).payTreasury();
      expect([await fund.burnReserve(), await fund.payeeOwed(), await grid.jackpot()]).to.deep.equal([E(0.3), 0n, 0n]);
    });

    it("FINDING F5: with the jackpot off, HYPE that returnToPlayers sends to the Grid is held in `jackpot` and no round can pay it. It moves only after the owner turns the jackpot on (setFee first, then setJackpot), and then one winning square takes it", async () => {
      const [, , , , , , , , , , , payee, stranger] = await ethers.getSigners();
      const deadline = BigInt(await time.latest()) + 5n * DAY;
      const fund = await deploy("BurnFund", payee.address, 10000, deadline);
      const x = await setup({ jackpot: true, treasury: fund.target });
      const { grid, a, b } = x;
      await fund.setGrid(grid.target);
      await launchTerms(grid);
      const round = async (hit) => {
        const r = await x.freshRound();
        await x.enter(a, r, [0], [E(1)]);
        await x.enter(b, r, [1], [E(1)]);
        await x.toSettle(r);
        await x.settle(r, withHash(r, candle({ 0: 50, 1: 10 }), 1000, hit));
        return grid.rounds(r);
      };
      for (let k = 0; k < 5; k++) await round(false);
      await grid.payTreasury();
      expect(await fund.burnReserve()).to.equal(E(0.5));
      // No token by the deadline. Anyone sends the reserve back.
      await time.increaseTo(deadline);
      await expect(fund.connect(stranger).returnToPlayers()).to.changeEtherBalances([fund, grid], [-E(0.5), E(0.5)]);
      expect(await grid.jackpot()).to.equal(E(0.5));
      // Rounds go on. Their candles hit. Nothing is paid: these rounds carry a jackpot multiple of 0.
      for (let k = 0; k < 3; k++) expect((await round(true)).jackpotPaid).to.equal(0n);
      expect(await grid.jackpot()).to.equal(E(0.5));
      // Fees keep arriving in the fund and anyone can keep sending them on: the held amount only grows.
      await grid.payTreasury();
      await fund.connect(stranger).returnToPlayers();
      expect(await grid.jackpot()).to.equal(E(0.8));
      // The way out is the owner's. The order is the reverse of switching off.
      await expect(grid.setJackpot(1000, 200)).to.be.revertedWithCustomError(grid, "BadInput");
      await grid.setFee(1000, 2000);
      await grid.setJackpot(1000, 200);
      expect((await round(false)).jackpotPaid).to.equal(0n);
      const R = await round(true);
      // The pot is 0.8 plus 0.02 from each of the two rounds since. A hit may pay 200 x the 0.1 fee: all of it goes.
      expect(R.jackpotPaid).to.equal(E(0.84));
      expect(await grid.jackpot()).to.equal(0n);
      say("F5: 0.8 HYPE sent back by the burn fund sat in the jackpot through 3 hitting rounds while it was off. Once the owner switched it on, the first hit paid " + f(R.jackpotPaid) + " to one winning square");
    });

    it("the two other ways HYPE reaches the jackpot besides seedJackpot: a round entered between deployment and the two switch off calls, and a treasury that cannot be paid when it is replaced", async () => {
      // (1) The Grid is deployed with the jackpot on. A round whose first entry lands before the owner's two calls
      // keeps a 20% jackpot share, and that share is then held like F5.
      const x = await setup({ jackpot: true });
      const { grid, a, b } = x;
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await launchTerms(grid);
      await x.toSettle(r);
      await x.settle(r, candle({ 0: 50, 1: 10 }));
      expect([await grid.jackpot(), await grid.treasuryOwed()]).to.deep.equal([E(0.02), E(0.08)]);
      // (2) setTreasury pays the outgoing treasury first. If that payment fails the fees go to the jackpot.
      const refuser = await deploy("Refuser");
      const y = await setup({ jackpot: true, treasury: refuser.target });
      await launchTerms(y.grid);
      const r2 = await y.freshRound();
      await y.enter(y.a, r2, [0], [E(1)]);
      await y.enter(y.b, r2, [1], [E(1)]);
      await y.toSettle(r2);
      await y.settle(r2, candle({ 0: 50, 1: 10 }));
      expect(await y.grid.treasuryOwed()).to.equal(E(0.1));
      await y.grid.setTreasury(y.treasury.address);
      expect([await y.grid.jackpot(), await y.grid.treasuryOwed()]).to.deep.equal([E(0.1), 0n]);
    });
  });

  // ================================================================ 4
  describe("4 BurnFund as patched", () => {
    let owner, payee, op, a, fund, deadline;
    beforeEach(async () => {
      [owner, payee, op, a] = await ethers.getSigners();
      deadline = BigInt(await time.latest()) + 90n * DAY;
      fund = await deploy("BurnFund", payee.address, 10000, deadline); // the launch split: everything is set aside
    });
    const send = (from, value) => from.sendTransaction({ to: fund.target, value });

    it("FINDING F6: the floor guards against the operator, not the owner. Through an honest route and with no notice the owner sets the floor to 0, buys ahead of the fund's buy and sells into it: 4.95 of a 5 HYPE buy", async () => {
      const token = await deploy("MockToken");
      const pool = await (await ethers.getContractFactory("PoolSwapper")).deploy(token.target, { value: E(10) });
      await token.mint(pool.target, T(10000)); // a market of 10 HYPE against 10,000 tokens
      await send(a, E(5));
      await fund.setToken(token.target, pool.target);
      await fund.setFloor(T(600));             // what the page would show: a floor a tenth under the market
      await time.increase(3n * DAY);
      const fair = (T(10000) * 5n) / 15n;
      const before = await bal(owner.address);
      await fund.setFloor(0);                                          // acts at once. One Setting event
      await pool.swap(token.target, 1, { value: E(90) });              // buy first
      await fund.buyAndBurn(E(5), 1);                                  // the fund buys at the pushed price
      const bag = await token.balanceOf(owner.address);
      await token.approve(pool.target, bag);
      await pool.sell(bag);                                            // sell into it
      const profit = (await bal(owner.address)) - before;              // net of gas
      const burned = await token.balanceOf(DEAD);
      say("F6: the fund spent 5 HYPE and burned " + f(burned) + " tokens (a fair buy: " + f(fair) + "). The owner is up " + f(profit) + " HYPE");
      expect(await fund.burnReserve()).to.equal(0n);
      expect(profit > E(4.9)).to.equal(true);
      expect(burned * 50n < fair).to.equal(true);
    });

    it("FINDING F7: a proposed swap route never lapses. Proposed once, it can be taken up in one transaction 60 days later (the keeper's proposal on the Grid lapses after 7)", async () => {
      const token = await deploy("MockToken");
      const first = await deploy("MockSwapper", T(1000));
      const second = await deploy("MockSwapper", 1n); // keeps the HYPE, hands out one token unit per HYPE
      await send(a, E(1));
      await fund.setToken(token.target, first.target);
      await fund.proposeSwapper(second.target);
      await time.increase(60n * DAY);
      await fund.acceptSwapper();
      expect(await fund.swapper()).to.equal(second.target);
      await fund.buyAndBurn(E(1), 1);
      expect([await bal(second.target), await token.balanceOf(DEAD)]).to.deep.equal([E(1), 1n]);
    });

    it("the two day wait cannot be shortened: a route proposed in the same block as the token is no earlier than the first route, and before that second nothing can be bought", async () => {
      const token = await deploy("MockToken");
      const first = await deploy("MockSwapper", T(1000));
      const second = await deploy("MockSwapper", 1n);
      await send(a, E(1));
      await fund.setToken(token.target, first.target);
      await fund.proposeSwapper(second.target);
      const from = await fund.buyFrom();
      expect((await fund.swapperAt()) >= from).to.equal(true);
      await time.setNextBlockTimestamp(from - 2n);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "TooEarly");
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      expect(await fund.burnReserve()).to.equal(E(1));
      // The operator: nothing but buyAndBurn, and that only above a floor.
      await fund.setOperator(op.address);
      await time.increaseTo(from + 10n);
      await expect(fund.connect(op).buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "NotAllowed");
      for (const call of [fund.connect(op).setFloor(1), fund.connect(op).acceptSwapper(), fund.connect(op).proposeSwapper(second.target), fund.connect(op).setPayee(op.address), fund.connect(op).setOperator(op.address), fund.connect(op).setGrid(op.address)]) {
        await expect(call).to.be.revertedWithCustomError(fund, "NotOwner");
      }
      await fund.setFloor(T(900));
      await expect(fund.connect(op).buyAndBurn(E(1), T(899))).to.be.revertedWithCustomError(fund, "BadInput");
      await fund.connect(op).buyAndBurn(E(1), T(900));
      expect(await token.balanceOf(DEAD)).to.equal(T(1000));
    });
  });
});
