// GET /api/player?a=0x...   One wallet's record in the game, read from the contract. Read only, no keys.
//
// Everything here is public on the chain: which races a wallet entered, what it staked, and what each race paid it.
// The arithmetic is the contract's own (_owed in Grid.sol): a settled race pays a wallet, for every paid runner,
// that runner's pay in proportion to the wallet's stake on it; a cancelled race pays back the whole stake.
//
// {
//   v: 1, address, at,
//   races,                 every race this wallet ever entered (the contract's own count)
//   counted,               how many of them the figures below cover: the latest 200
//   finished, won, part, lost, refunded, waiting,
//                          finished = settled or cancelled. won: it had the winner. part: its runner lost and part
//                          of the stake came back unmatched. lost: nothing came back. refunded: race cancelled.
//   staked, back,          HYPE (wei, decimal strings) over the finished races: what went in, what came back
//   stakedRun, backRun,    the same over the settled races only (a cancelled race returns exactly what went in)
//   toCollect,             the part of `back` not collected yet
//   last: [{ round, t, state, you, staked, back, collected }]   newest first, at most 12
// }
"use strict";
const C = require("./_chain");

const SEL = { roundCount: "20414672", roundsOf: "eb99b6d4", claimed: "120aa877", stakesOf: "a2da2037" };
const WINDOW = 200, LOT = 150;

async function many(calls) {
  const out = [];
  for (let i = 0; i < calls.length; i += LOT) out.push(...(await C.multicall(calls.slice(i, i + LOT))));
  return out;
}

async function record(address) {
  const G = C.GRID, a = BigInt(address);
  const [gHex, nHex] = await C.multicall([C.call(G, C.SEL.genesis), C.call(G, SEL.roundCount, a)]);
  const genesis = Number(C.word(gHex, 0)), races = Number(C.word(nHex, 0));
  const out = { v: 1, address, at: Date.now(), races, counted: 0, finished: 0, won: 0, part: 0, lost: 0, refunded: 0, waiting: 0, staked: "0", back: "0", stakedRun: "0", backRun: "0", toCollect: "0", last: [] };
  if (!races) return out;

  const start = Math.max(0, races - WINDOW), count = races - start;
  const [listHex] = await C.multicall([C.call(G, SEL.roundsOf, a, start, count)]);
  // a dynamic array: offset, length, then the items
  const len = Number(C.word(listHex, 1));
  const rounds = C.words(listHex, 2, len).map(Number);
  out.counted = rounds.length;

  const first = [];
  for (const r of rounds) first.push(C.call(G, C.SEL.rounds, r), C.call(G, SEL.stakesOf, r, a), C.call(G, SEL.claimed, r, a));
  const got = await many(first);
  const rows = rounds.map((r, i) => ({
    r, info: C.decodeRound(r, got[i * 3]), mine: C.decodeTiles(got[i * 3 + 1]), claimed: C.word(got[i * 3 + 2], 0) !== 0n
  }));

  // what a settled race paid: each paid runner's pay, in proportion to this wallet's stake on it
  const settled = rows.filter((x) => x.info.state === 1);
  const second = [];
  for (const x of settled) second.push(C.call(G, C.SEL.paysOf, x.r), C.call(G, C.SEL.tilesOf, x.r));
  const more = await many(second);
  settled.forEach((x, i) => { x.pays = C.decodeTiles(more[i * 2]); x.all = C.decodeTiles(more[i * 2 + 1]); });

  let staked = 0n, back = 0n, toCollect = 0n, stakedRun = 0n, backRun = 0n;
  for (const x of rows) {
    const mine = x.mine.reduce((s, v) => s + v, 0n);
    x.staked = mine; x.back = 0n; x.you = "";
    if (mine === 0n) continue; // entered and nothing recorded: cannot happen, and counts for nothing if it does
    if (x.info.state === 0) { out.waiting++; x.you = "waiting"; continue; }
    out.finished++;
    if (x.info.state === 2) { x.back = mine; x.you = "refunded"; out.refunded++; }
    else {
      for (let i = 0; i < 25; i++) if (x.mine[i] > 0n && x.pays[i] > 0n && x.all[i] > 0n) x.back += (x.pays[i] * x.mine[i]) / x.all[i];
      if (x.mine[x.info.winner] > 0n) { x.you = "won"; out.won++; }
      else if (x.back > 0n) { x.you = "part"; out.part++; }
      else { x.you = "lost"; out.lost++; }
    }
    staked += mine; back += x.back;
    if (x.info.state === 1) { stakedRun += mine; backRun += x.back; }
    if (!x.claimed) toCollect += x.back;
  }
  out.staked = staked.toString(); out.back = back.toString(); out.toCollect = toCollect.toString();
  out.stakedRun = stakedRun.toString(); out.backRun = backRun.toString();
  out.last = rows.filter((x) => x.staked > 0n).slice(-12).reverse().map((x) => ({
    round: x.r, t: (genesis + (x.r + 1) * 60) * 1000, state: x.info.state, you: x.you, staked: x.staked.toString(), back: x.back.toString(), collected: x.claimed
  }));
  return out;
}

module.exports = async (req, res) => {
  const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
  const a = String(q.a || "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { res.setHeader("Cache-Control", "public, s-maxage=3600"); return res.status(400).json({ error: "a must be a wallet address" }); }
  try {
    const out = await record(a.toLowerCase());
    // Short, and never a stale copy: the page asks right after a result or a collect and must get the new figures.
    res.setHeader("Cache-Control", "public, s-maxage=5");
    return res.status(200).json(out);
  } catch (e) { return C.fail(res, e); }
};
module.exports.record = record;
