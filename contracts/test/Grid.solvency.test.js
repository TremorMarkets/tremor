// Grid v2: the books. Over 300 random rounds, and after EVERY step (entry, setting change, seed, settle, void, claim,
// fee payout) the contract's balance is compared with a reference model kept in this file.
//
// The model is written from the rules, not from Grid.sol. It ranks the 25 squares once (best score first, lower
// square first on a tie) and takes the first backed one as the winner, where the contract scans for it. The winner
// takes from every other square the smaller of the two stakes, and the rest of that square goes back to it.
// It works in BigInt throughout, so every number is exact.
//
// The invariant, checked after every step:
//   balance of the contract == jackpot + treasuryOwed + stakes of open rounds + unclaimed pay of settled rounds
//                              + unclaimed refunds of void rounds + dust
// where dust is the wei lost to rounding down when a square's pay is split among its backers. The model knows
// the dust of every round exactly, so the comparison is an equality, not just "at least".
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, jackpotHash, sum, setup } = require("./shared");

const min = (p, q) => (p < q ? p : q);
const guardOk = (share, odds, mult) => odds >= 10n && mult * 10000n <= odds * share;

// ------------------------------------------------------------------ the reference model
function makeModel(addresses) {
  return {
    set: { fee: 1000n, share: 2000n, odds: 1000n, mult: 200n, minStake: E(0.001), maxPot: E(5), paused: false },
    jackpot: 0n,
    treasuryOwed: 0n,
    dust: 0n,
    rounds: new Map(),
    entered: new Map(addresses.map((w) => [w, []])),
    cards: [{ from: 0n, caps: CAPS.map(BigInt) }],

    // What the contract should answer to an entry: "ok", or the name of the error.
    enter(r, who, tiles, amounts) {
      const S = this.set;
      if (S.paused) return "Paused";
      if (amounts.some((v) => v < S.minStake)) return "BadInput";
      let R = this.rounds.get(r);
      const add = sum(amounts);
      if (S.maxPot !== 0n && (R ? R.total : 0n) + add > S.maxPot) return "PotFull";
      if (!R) {
        // The first entry fixes the terms.
        R = { r, terms: { fee: S.fee, share: S.share, odds: S.odds, mult: S.mult },
          tiles: Array(25).fill(0n), stakes: new Map(), total: 0n, state: 0, reason: -1, top: 0, winner: 0,
          pays: Array(25).fill(0n), paid: 0n, fee: 0n, toJackpot: 0n, jackpotPaid: 0n, owed: new Map(), claimed: new Set(), dust: 0n };
        this.rounds.set(r, R);
      }
      if (!R.stakes.has(who)) { R.stakes.set(who, Array(25).fill(0n)); this.entered.get(who).push(r); }
      const mine = R.stakes.get(who);
      tiles.forEach((t, k) => { mine[t] += amounts[k]; R.tiles[t] += amounts[k]; });
      R.total += add;
      return "ok";
    },

    setCard(current, from, caps) {
      if (this.cards[this.cards.length - 1].from > current + 1n) this.cards.pop(); // a queued card is replaced, unless it starts with the next round
      this.cards.push({ from, caps: caps.map(BigInt) });
    },
    capsFor(r) {
      let c = this.cards[0];
      for (const card of this.cards) if (card.from <= r) c = card;
      return c.caps;
    },

    settle(r, opens, closes) {
      const R = this.rounds.get(r);
      const caps = this.capsFor(r);
      const score = opens.map((o, k) => { const c = closes[k]; return (((c > o ? c - o : o - c) * 10n ** 26n) / o) / caps[k]; });
      const ranked = ALL.slice().sort((p, q) => (score[p] === score[q] ? p - q : score[p] > score[q] ? -1 : 1));
      R.top = ranked[0];
      R.tie = false;
      if (R.stakes.size === 1) { R.state = 2; R.reason = 3; return R; }          // alone: refund
      const backed = ranked.filter((t) => R.tiles[t] > 0n);
      const winner = backed[0];
      if (score[winner] === 0n) { R.state = 2; R.reason = 1; return R; }           // no backed market moved: refund
      R.tie = backed.length > 1 && score[backed[1]] === score[winner];
      const T = R.terms;
      const stake = R.tiles[winner];
      let taken = 0n;
      const pays = Array(25).fill(0n);
      for (const t of backed) {
        if (t === winner) continue;
        const lost = min(R.tiles[t], stake);          // a square loses to the winner the smaller of the two stakes
        taken += lost;
        pays[t] = R.tiles[t] - lost;                  // and has the rest back
      }
      const fee = (taken * T.fee) / 10000n;           // the fee is a part of what was taken, and of nothing else
      const toJackpot = (fee * T.share) / 10000n;
      pays[winner] = stake + taken - fee;
      if (sum(pays) + fee !== R.total) throw new Error("model: round " + r + " does not add up");
      R.everyOtherWhole = backed.length > 1 && backed.every((t) => t === winner || pays[t] === 0n);
      let pot = this.jackpot + toJackpot;
      let jackpotPaid = 0n;
      R.hashHit = jackpotHash(r, opens, closes) % T.odds === 0n;
      if (fee > 0n && T.mult > 0n && R.hashHit) {
        const most = min(fee * T.mult, stake * T.mult); // the hit: mult times the fee, and no more than mult times the winning stake
        jackpotPaid = min(most, pot);
        R.potShort = most > pot;
        R.byStake = stake * T.mult < fee * T.mult && !R.potShort;
        pot -= jackpotPaid;
        pays[winner] += jackpotPaid;
      }
      this.jackpot = pot;
      this.treasuryOwed += fee - toJackpot;
      Object.assign(R, { state: 1, winner, pays, fee, toJackpot, jackpotPaid, paid: sum(pays), winOpen: opens[winner], winClose: closes[winner] });
      // What each player can collect, square by square, rounded down. The rest is dust.
      let out = 0n;
      for (const [who, mine] of R.stakes) {
        let h = 0n;
        for (const t of ALL) if (pays[t] > 0n && mine[t] > 0n) h += (mine[t] * pays[t]) / R.tiles[t];
        R.owed.set(who, h);
        out += h;
      }
      R.dust = R.paid - out;
      this.dust += R.dust;
      return R;
    },

    voidRound(r, reason) { const R = this.rounds.get(r); R.state = 2; R.reason = reason; return R; },

    owedOne(who, r) {
      const R = this.rounds.get(r);
      if (!R || R.state === 0 || !R.stakes.has(who) || R.claimed.has(who)) return 0n;
      return R.state === 1 ? R.owed.get(who) : sum(R.stakes.get(who));
    },
    // Marks the rounds as claimed and returns what the claim pays.
    claim(who, rs) {
      let total = 0n;
      for (const r of rs) {
        const h = this.owedOne(who, r);
        if (h === 0n) continue;
        this.rounds.get(r).claimed.add(who);
        total += h;
      }
      return total;
    },

    // Everything the contract owes, to the wei.
    liabilities() {
      let v = this.jackpot + this.treasuryOwed;
      for (const R of this.rounds.values()) {
        if (R.state === 0) { v += R.total; continue; }
        for (const who of R.stakes.keys()) v += this.owedOne(who, R.r);
      }
      return v;
    },
  };
}

describe("Grid v2: the books", function () {
  this.timeout(1800000);

  it("over 300 random rounds: after every step the balance is exactly what the model says is owed, plus rounding dust", async () => {
    // A few rounds end up with every entry refused, so 340 are started for well over 300 played.
    // QUICK=1 starts 60 instead, for a fast run while working: every step is still checked, but the run is too
    // short to be sure of meeting every case, so the counts at the end are printed and not required.
    const QUICK = !!process.env.QUICK;
    const ROUNDS = QUICK ? 60 : 340;
    const x = await setup({ jackpot: true });
    const { grid, g, keeper, treasury, owner } = x;
    const players = x.players; // 8 wallets
    const M = makeModel(players.map((p) => p.address));
    await x.roundAt(10n); // a fixed starting round, so the round numbers (and with them every jackpot hash) are the same on every run

    // 64 bit LCG, high bits only.
    let rnd = 20261201n;
    const rand = (n) => { rnd = (rnd * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((rnd >> 20n) % BigInt(n)); };
    const pick = (xs) => xs[rand(xs.length)];

    const seen = { steps: 0, reasons: [0, 0, 0, 0], settled: 0, deep: 0, deepest: 0, whole: 0, ties: 0, unbackedTop: 0, noFee: 0, hits: 0, hitsShort: 0, hitsByStake: 0,
      hashHitNoPay: 0, potFull: 0, underMin: 0, paused: 0, guardPass: 0, guardStop: 0, claims: 0, emptyClaims: 0, dustRounds: 0, cards: 0, seeds: 0, treasuryPaid: 0 };

    async function check(where) {
      const [bal, jp, tr] = await Promise.all([x.balance(), grid.jackpot(), grid.treasuryOwed()]);
      expect(jp, where + ": jackpot").to.equal(M.jackpot);
      expect(tr, where + ": treasuryOwed").to.equal(M.treasuryOwed);
      const owedOut = M.liabilities();
      expect(bal >= owedOut, where + ": balance covers everything owed").to.equal(true);
      expect(bal - owedOut, where + ": the excess is the rounding dust and nothing else").to.equal(M.dust);
      seen.steps++;
    }

    // A setting change either goes through and the model follows, or must revert and change nothing.
    async function guarded(call, ok, apply, where) {
      if (ok) { await call(); apply(); seen.guardPass++; }
      else { await expect(call(), where).to.be.revertedWithCustomError(grid, "BadInput"); seen.guardStop++; }
      const S = M.set;
      expect([await grid.feeBps(), await grid.jackpotShareBps(), await grid.jackpotOdds(), await grid.jackpotMult()], where + ": settings")
        .to.deep.equal([S.fee, S.share, S.odds, S.mult]);
      await check(where);
    }
    async function changeSettings(where, often) {
      const S = M.set;
      if (rand(often) === 0) {
        const fee = BigInt(rand(8) === 0 ? 1501 + rand(50) : pick([0, 1, 250, 1000, 1000, 1500, rand(1501)]));
        const share = BigInt(pick([0, 500, 2000, 2000, 5000, 10000, rand(10001)]));
        await guarded(() => grid.setFee(fee, share), fee <= 1500n && guardOk(share, S.odds, S.mult), () => { S.fee = fee; S.share = share; }, where + " setFee");
      }
      if (rand(often) === 0) {
        const odds = BigInt(pick([9, 10, 10, 11, 12, 20, 50, 1000]));
        const mult = BigInt(pick([0, 1, 1, 2, 2, 3, 5, 10, 40, 200]));
        await guarded(() => grid.setJackpot(odds, mult), guardOk(S.share, odds, mult), () => { S.odds = odds; S.mult = mult; }, where + " setJackpot");
      }
      // A cap on what a square takes used to be changed here. It is not a setting any more. The two draws are kept
      // so that the run is the same sequence of rounds as before.
      if (rand(often) === 0) pick([2, 2, 3, 5, 25, 25, 100, 10000]);
      if (rand(often + 2) === 0) { const v = pick([1n, 1n, 1000n, E(0.001)]); await grid.setMinStake(v); S.minStake = v; await check(where + " setMinStake"); }
      if (rand(often + 2) === 0) { const v = pick([0n, E(5), E(5), E(5), E(0.5), E(50), E(0.05)]); await grid.setMaxPot(v); S.maxPot = v; await check(where + " setMaxPot"); }
    }

    const amount = () => {
      const least = M.set.minStake;
      const kind = rand(5);
      if (kind === 0) return least + BigInt(rand(9));                      // at the minimum or a few wei over
      if (kind === 1) return least + BigInt(1 + rand(1000000)) * 7919n;    // an awkward number
      if (kind === 2) return least + E(1 + rand(900)) / 1000n;             // up to 0.9 HYPE
      return least + E(1 + rand(60)) / 1000n;                              // up to 0.06 HYPE
    };

    // Candles. Moves come from a short list, and most opens divide evenly, so equal scores are common.
    function randomCandle() {
      const opens = ALL.map(() => pick([P, P, 5n * 10n ** 9n, 123456789n, 10n ** 12n + 7n]));
      const closes = opens.map((o) => {
        const m = (o * pick([0n, 0n, 1n, 2n, 5n, 5n, 10n, 20n, 50n])) / 10000n;
        return rand(2) ? o + m : o - m;
      });
      return [opens, closes];
    }

    const played = [];   // rounds that are over
    for (let k = 0; k < ROUNDS; k++) {
      const tag = "round " + k;
      // ---------------- between rounds: settings, seeds, fee payout
      await changeSettings(tag + " before", 5);
      if (rand(7) === 0) {
        const v = pick([1n, 7n, 1000n, E(0.001), E(0.02), E(0.02), E(0.5)]);
        await grid.connect(pick(players)).seedJackpot({ value: v });
        M.jackpot += v;
        seen.seeds++;
        await check(tag + " seed");
      }

      // ---------------- the round opens
      const r = await x.freshRound();
      if (rand(15) === 0) {
        const from = r + 2n + BigInt(rand(3));
        const caps = ALL.map(() => pick([1000, 10000, 10000, 10000, 20000, 333333]));
        await grid.connect(keeper).setCard(from, COINS, caps);
        M.setCard(r, from, caps);
        seen.cards++;
        await check(tag + " setCard");
      }
      if (rand(25) === 0) {
        await grid.setPaused(true); M.set.paused = true;
        const who = pick(players);
        expect(M.enter(r, who.address, [0], [E(1)])).to.equal("Paused");
        await expect(grid.connect(who).enter(r, [0], [E(1)], { value: E(1) })).to.be.revertedWithCustomError(grid, "Paused");
        await grid.setPaused(false); M.set.paused = false;
        seen.paused++;
        await check(tag + " pause");
      }

      // ---------------- entries: 1 to 8 players
      const n = pick([1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 8]);
      const who = players.slice().sort(() => rand(3) - 1).slice(0, n);
      const style = rand(6); // 0: everyone on one square. 1: a few squares. otherwise: anywhere
      const oneSquare = rand(25);
      for (const p of who) {
        for (let again = 0; again < (rand(5) === 0 ? 2 : 1); again++) {
          let tiles;
          if (style === 0) tiles = [oneSquare];
          else if (style === 1) tiles = Array.from({ length: 1 + rand(3) }, () => rand(5));
          else if (rand(6) === 0) tiles = ALL.filter(() => rand(2) === 0);
          else tiles = Array.from({ length: 1 + rand(4) }, () => rand(25));
          if (!tiles.length) tiles = [rand(25)];
          const amounts = tiles.map(amount);
          if (rand(40) === 0 && M.set.minStake > 1n) amounts[0] = M.set.minStake - 1n; // one stake under the minimum
          const answer = M.enter(r, p.address, tiles, amounts);
          const call = () => grid.connect(p).enter(r, tiles, amounts, { value: sum(amounts) });
          if (answer === "ok") await call();
          else {
            await expect(call(), tag + " entry").to.be.revertedWithCustomError(grid, answer);
            if (answer === "PotFull") seen.potFull++; else seen.underMin++;
          }
          await check(tag + " entry");
        }
      }
      const R = M.rounds.get(r);
      if (!R) { // every entry was refused: nothing to settle
        await x.toSettle(r);
        await expect(grid.connect(keeper).settle(r, ...randomCandle())).to.be.revertedWithCustomError(grid, "BadInput");
        await expect(grid.connect(keeper).voidRound(r)).to.be.revertedWithCustomError(grid, "BadInput");
        continue;
      }
      // Setting changes after the first entry must not reach this round.
      await changeSettings(tag + " during", 6);
      let onChain = await grid.rounds(r);
      expect([onChain.total, onChain.players, onChain.state], tag + " open round").to.deep.equal([R.total, BigInt(R.stakes.size), 0n]);
      expect([onChain.feeBps, onChain.jackpotShareBps, onChain.jackpotOdds, onChain.jackpotMult, onChain.winMult], tag + " terms")
        .to.deep.equal([R.terms.fee, R.terms.share, R.terms.odds, R.terms.mult, 24n]);
      expect([...(await grid.tilesOf(r))], tag + " tiles").to.deep.equal(R.tiles);

      // ---------------- the round ends: one of five ways
      const mode = rand(20);
      let rc;
      if (mode === 0) {
        await x.toSettle(r);
        rc = await (await grid.connect(keeper).voidRound(r)).wait();
        M.voidRound(r, 0);
      } else if (mode === 1) {
        await time.increaseTo(g + (r + 2n) * 60n + 3600n); // the keeper never came
        await expect(grid.connect(keeper).settle(r, ...randomCandle()), tag).to.be.revertedWithCustomError(grid, "TooLate");
        rc = await (await grid.connect(pick(players)).voidRound(r)).wait();
        M.voidRound(r, 2);
      } else {
        await x.toSettle(r);
        let [opens, closes] = randomCandle();
        if (mode === 2) closes = opens.slice();                                               // every market flat
        if (mode === 3) closes = closes.map((c, t) => (R.tiles[t] > 0n ? opens[t] : c));      // only the backed markets flat
        // Now and then nudge one price until the candle hits this round's jackpot odds.
        if (mode > 3 && R.terms.odds <= 50n && rand(3) === 0) {
          const j = rand(25);
          for (let step = 0n; step < 3000n && jackpotHash(r, opens, closes) % R.terms.odds !== 0n; step++) closes[j] += 1n;
        }
        rc = await (await grid.connect(keeper).settle(r, opens, closes)).wait();
        M.settle(r, opens, closes);
        const logs = x.logs(rc);
        const settled = logs.find((l) => l.name === "Settled");
        if (R.state === 1) {
          expect(settled, tag + " Settled event").to.not.equal(undefined);
          const e = settled.args;
          expect([e.winner, e.top, e.total, e.fee, e.toJackpot, e.jackpotPaid], tag + " Settled numbers")
            .to.deep.equal([BigInt(R.winner), BigInt(R.top), R.total, R.fee, R.toJackpot, R.jackpotPaid]);
          expect([...e.pays], tag + " Settled pays").to.deep.equal(R.pays);
          expect([...e.opens], tag + " Settled opens").to.deep.equal(opens);
          expect([...e.closes], tag + " Settled closes").to.deep.equal(closes);
        } else {
          expect(settled, tag + " no Settled event on a void").to.equal(undefined);
          expect(logs.some((l) => l.name === "FlatPrices"), tag + " FlatPrices").to.equal(R.reason === 1);
        }
      }
      // The void reason, if any.
      const voided = x.logs(rc).find((l) => l.name === "Voided");
      if (R.state === 2) { expect(voided.args.reason, tag + " void reason").to.equal(BigInt(R.reason)); seen.reasons[R.reason]++; }
      else expect(voided, tag + " not voided").to.equal(undefined);
      await check(tag + " end");

      // The whole round record, and what every player can collect, against the model.
      onChain = await grid.rounds(r);
      if (R.state === 1) {
        expect([onChain.total, onChain.paid, onChain.fee, onChain.jackpotPaid, onChain.winner, onChain.top, onChain.state, onChain.paidTiles, onChain.winOpen, onChain.winClose], tag + " record")
          .to.deep.equal([R.total, R.paid, R.fee, R.jackpotPaid, BigInt(R.winner), BigInt(R.top), 1n, BigInt(R.pays.filter((v) => v > 0n).length), R.winOpen, R.winClose]);
        expect(R.paid - R.jackpotPaid + R.fee, tag + " everything shared out").to.equal(R.total);
        seen.settled++;
        const depth = R.pays.filter((v) => v > 0n).length;
        if (depth > 1) seen.deep++;
        if (depth > seen.deepest) seen.deepest = depth;
        if (R.tie) seen.ties++;
        if (R.top !== R.winner) seen.unbackedTop++;
        if (R.fee === 0n) seen.noFee++;
        if (R.jackpotPaid > 0n) { seen.hits++; if (R.potShort) seen.hitsShort++; if (R.byStake) seen.hitsByStake++; }
        if (R.everyOtherWhole) seen.whole++;
        if (R.hashHit && R.jackpotPaid === 0n) seen.hashHitNoPay++;
        if (R.dust > 0n) seen.dustRounds++;
        // Rounding can lose at most one wei per player per paid square, less one per square.
        let most = 0n;
        for (const t of ALL) if (R.pays[t] > 0n) most += BigInt([...R.stakes.values()].filter((mine) => mine[t] > 0n).length - 1);
        expect(R.dust <= most, tag + " dust bound").to.equal(true);
      } else {
        expect([onChain.total, onChain.paid, onChain.fee, onChain.jackpotPaid, onChain.state, onChain.paidTiles], tag + " void record")
          .to.deep.equal([R.total, 0n, 0n, 0n, 2n, 0n]);
        if (R.reason === 1 || R.reason === 3) expect(onChain.top, tag + " top of a void").to.equal(BigInt(R.top));
      }
      expect([...(await grid.paysOf(r))], tag + " pays").to.deep.equal(R.pays);
      for (const p of who) {
        expect((await grid.owedEach(p.address, [r]))[0], tag + " owed").to.equal(M.owedOne(p.address, r));
      }
      played.push(r);

      // ---------------- claims by whoever feels like it, over any mix of rounds
      for (let c = rand(4); c > 0; c--) {
        const p = pick(players);
        const pool = rand(5) === 0 ? played : played.slice(-25);
        const some = pool.filter(() => rand(2) === 0);
        if (rand(4) === 0) some.push(r + 500n);          // a round that does not exist yet
        if (rand(4) === 0 && some.length) some.push(some[0]); // a repeat
        // The owed view adds up the list as given, so a round listed twice counts twice there. claim pays it once.
        expect(await grid.owed(p.address, some), tag + " owed view").to.equal(sum(some.map((q) => M.owedOne(p.address, q))));
        const before = await x.balance();
        const want = M.claim(p.address, some);
        if (want === 0n) {
          await expect(grid.connect(p).claim(some), tag + " empty claim").to.be.revertedWithCustomError(grid, "NothingToClaim");
          seen.emptyClaims++;
        } else {
          await grid.connect(p).claim(some);
          expect(before - (await x.balance()), tag + " claim paid").to.equal(want);
          seen.claims++;
        }
        await check(tag + " claim");
      }
      if (rand(6) === 0 && M.treasuryOwed > 0n) {
        await expect(grid.connect(pick(players)).payTreasury()).to.changeEtherBalance(treasury, M.treasuryOwed);
        M.treasuryOwed = 0n;
        seen.treasuryPaid++;
        await check(tag + " payTreasury");
      }
    }

    // ---------------- the run must have gone through everything it is meant to test
    console.log("      " + played.length + " rounds, " + seen.steps + " steps checked so far: " + seen.settled + " settled (" + seen.deep + " gave stake back to a losing square, most squares paid in one round "
      + seen.deepest + ", " + seen.whole + " where the winner took every other stake whole, " + seen.ties + " ties for the win, " + seen.unbackedTop + " with an unbacked top square, " + seen.noFee + " with nothing taken, "
      + seen.hits + " jackpot hits of which " + seen.hitsShort + " took all of it and " + seen.hitsByStake + " stopped at the winning stake, " + seen.hashHitNoPay + " hitting candles that paid nothing), voids by reason 0/1/2/3 = " + seen.reasons.join("/"));
    console.log("      entries refused: " + seen.potFull + " pot full, " + seen.underMin + " under the minimum, " + seen.paused + " paused. Setting changes: "
      + seen.guardPass + " through, " + seen.guardStop + " refused. " + seen.claims + " claims, " + seen.emptyClaims + " empty claims, " + seen.seeds + " seeds, "
      + seen.cards + " cards, " + seen.treasuryPaid + " fee payouts");
    if (QUICK) console.log("      QUICK run: " + played.length + " rounds, not the full run of over 300");
    if (!QUICK) {
      expect(seen.reasons.every((v) => v > 0), "every void reason seen: " + seen.reasons).to.equal(true);
      expect(played.length, "rounds played").to.be.gte(300);
      expect(seen.settled, "settled rounds").to.be.gt(150);
      expect(seen.deep, "rounds where a losing square had stake back").to.be.gt(10);
      expect(seen.deepest, "most squares paid in one round").to.be.gt(3);
      expect(seen.whole, "rounds where the winner took every other stake whole").to.be.gt(0);
      expect(seen.ties, "ties for the win").to.be.gt(0);
      expect(seen.unbackedTop, "top square without a stake").to.be.gt(0);
      expect(seen.noFee, "rounds with nothing taken").to.be.gt(0);
      expect(seen.hits, "jackpot hits").to.be.gt(5);
      expect(seen.hitsShort, "hits that took the whole jackpot").to.be.gt(0);
      expect(seen.hits - seen.hitsShort, "hits paid at the full multiple").to.be.gt(0);
      expect(seen.potFull, "entries refused by the pot limit").to.be.gt(0);
      expect(seen.underMin, "entries refused for a stake under the minimum").to.be.gt(0);
      expect(seen.guardPass, "setting changes let through").to.be.gt(0);
      expect(seen.guardStop, "setting changes refused").to.be.gt(0);
      expect(seen.claims, "claims").to.be.gt(100);
      expect(seen.emptyClaims, "claims with nothing to collect").to.be.gt(0);
      expect(seen.dustRounds, "rounds that left dust").to.be.gt(0);
      expect(seen.cards, "new cards").to.be.gt(0);
      expect(seen.seeds, "jackpot seeds").to.be.gt(0);
    }

    // ---------------- the lists, then everyone claims everything
    for (const p of players) expect(await grid.roundsOf(p.address, 0, 100000), "roundsOf").to.deep.equal(M.entered.get(p.address));
    for (const p of players) {
      for (let at = 0; at < played.length; at += 60) {
        const some = played.slice(at, at + 60);
        expect(await grid.owed(p.address, some)).to.equal(sum(some.map((q) => M.owedOne(p.address, q))));
        const before = await x.balance();
        const want = M.claim(p.address, some);
        if (want > 0n) {
          await grid.connect(p).claim(some);
          expect(before - (await x.balance())).to.equal(want);
        }
        await check("final claims");
      }
      expect(await grid.owed(p.address, played)).to.equal(0);
    }
    if (M.treasuryOwed > 0n) { await grid.payTreasury(); M.treasuryOwed = 0n; }
    await check("the end");
    // All that is left is the jackpot and the dust, and the dust is small.
    const left = await x.balance();
    const jackpot = await grid.jackpot();
    expect(await grid.treasuryOwed()).to.equal(0);
    expect(left - jackpot).to.equal(M.dust);
    expect(M.dust < 25n * BigInt(played.length), "dust under 25 wei per round").to.equal(true);
    expect(seen.steps, "steps checked").to.be.gt(played.length * 5);
    console.log("      " + seen.steps + " steps checked in all. Left at the end: jackpot " + ethers.formatEther(jackpot) + " HYPE and " + M.dust + " wei of dust (" + seen.dustRounds + " rounds left any)");
  });
});
