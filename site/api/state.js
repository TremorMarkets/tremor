// GET /api/state: everything that is the same for every visitor, read from the chain in one or two multicalls and
// handed out from Vercel's cache so a page load does not touch the public node at all.
//
// Shape (big numbers are decimal strings, everything else plain JSON numbers):
//   { v, at, cur, block: { number, time }, genesis, refundAfter,
//     terms: { feeBps, jackpotShareBps, jackpotOdds, jackpotMult, winMult, minStake, maxPot, paused },
//     jackpot, open: Round + { tiles[25] }, rec: Round + { tiles[25] },
//     burn: { bps, reserve, spent, burned, token, deadline },
//     cards: [{ fromRound, coins[25], handicaps[25] }]   newest first, the card for round cur+1 included
//     rounds: [Round + { tiles?, pays? }]               cur-2 down to cur-40, only rounds with a stake }
//   `at` is this server's clock in ms when the chain was read. `block.number` is what the EVM reports as the block number
//   (on this chain a reference number that moves every few seconds, not the node's own block count). `open` is round cur (entries open), `rec` is round cur-1
//   (being raced). `tiles` is stake per runner (only on settled rounds of the last 16); `pays` is what each
//   runner's backers share (only where more than one runner is paid).
"use strict";
const C = require("./_chain");

const HOUSE = (process.env.HOUSE_ADDRESS || "0xFCB382D1e28401d2658002ccf0f07C857a59573b").toLowerCase(); // the disclosed house wallet
const WINDOW = 240;          // finished rounds looked at: cur-2 down to cur-240 (four hours), so a quiet spell does not empty the results
const TILES_BACK = 16;       // rounds this far back carry their per runner stakes
const mem = { genesis: 0, refundAfter: 3600, done: new Map(), cards: new Map(), last: null, lastAt: 0, inflight: null };

// A round that is settled or cancelled never changes, and neither does a past round nobody entered.
const isFinal = (o, cur) => o.state !== 0 || (o.total === 0n && o.round <= cur - 2);

async function ensureGenesis() {
  if (mem.genesis) return;
  const [g, ra] = await C.multicall([C.call(C.GRID, C.SEL.genesis), C.call(C.GRID, C.SEL.REFUND_AFTER)]);
  mem.genesis = Number(C.word(g, 0)); mem.refundAfter = Number(C.word(ra, 0));
}

// One pass for a chosen cur. Returns null when the chain's own clock says another round is current.
async function build(cur) {
  const G = C.GRID, B = C.BURN, S = C.SEL;
  const calls = [], plan = [];
  const add = (key, c) => { plan.push(key); calls.push(c); };
  add("time", C.call(C.MULTI, S.blockTime)); add("number", C.call(C.MULTI, S.blockNumber));
  for (const k of ["feeBps", "jackpotShareBps", "jackpotOdds", "jackpotMult", "winMult", "minStake", "maxPot", "paused", "jackpot"]) add(k, C.call(G, S[k]));
  for (const k of ["burnBps", "burnReserve", "totalSpent", "totalBurned", "token", "tokenDeadline"]) add(k, C.call(B, S[k]));
  add("open", C.call(G, S.rounds, cur)); add("openTiles", C.call(G, S.tilesOf, cur));
  if (cur > 0) { add("rec", C.call(G, S.rounds, cur - 1)); add("recTiles", C.call(G, S.tilesOf, cur - 1)); }
  add("cardNow", C.call(G, S.cardFor, cur)); add("cardNext", C.call(G, S.cardFor, cur + 1));
  // The house wallet's own stakes in those two races (stakesOf(round, wallet)). Public on chain like any wallet's.
  add("houseOpen", C.call(G, "a2da2037", cur, HOUSE));
  if (cur > 0) add("houseRec", C.call(G, "a2da2037", cur - 1, HOUSE));
  const span = []; for (let r = cur - 2; r >= Math.max(0, cur - WINDOW); r--) if (!mem.done.has(r)) { span.push(r); add("r" + r, C.call(G, S.rounds, r)); }
  const out = await C.multicall(calls);
  const readAt = Date.now(); // when the block time below was read: pages work out their clock's lead from it
  const g = {}; plan.forEach((k, i) => { g[k] = out[i]; });

  const time = Number(C.word(g.time, 0));
  if (Math.floor((time - mem.genesis) / 60) !== cur) return { time };

  // Rounds read this time: keep the final ones for good.
  const fresh = new Map();
  for (const r of span) {
    const o = C.decodeRound(r, g["r" + r]);
    fresh.set(r, o);
    if (isFinal(o, cur)) mem.done.set(r, { info: o, tiles: null, pays: null });
  }
  // Second call, only for what is new: stakes per runner and what each paid runner shares.
  const need = [], more = [];
  for (let r = cur - 2; r >= Math.max(0, cur - WINDOW); r--) {
    const d = mem.done.get(r);
    if (!d || d.info.total === 0n) continue;
    if (!d.tiles && d.info.state === 1 && r >= cur - TILES_BACK) { need.push(["t", r]); more.push(C.call(G, S.tilesOf, r)); }
    if (!d.pays && d.info.state === 1 && d.info.paidTiles > 1) { need.push(["p", r]); more.push(C.call(G, S.paysOf, r)); }
  }
  if (more.length) {
    const got = await C.multicall(more);
    need.forEach(([kind, r], i) => { const d = mem.done.get(r); if (kind === "t") d.tiles = C.decodeTiles(got[i]); else d.pays = C.decodeTiles(got[i]); });
  }

  // Cards. A card that has begun never changes, so the one before it is asked for once. Walk back from the card
  // in force until one starts before the oldest round the table shows.
  const now = C.decodeCard(g.cardNow), next = C.decodeCard(g.cardNext);
  const cards = [now];
  if (next.fromRound !== now.fromRound) cards.unshift(next);
  const oldest = Math.max(0, cur - WINDOW);
  for (let from = now.fromRound, guard = 0; from > oldest && from > 0 && guard < 6; guard++) {
    let prev = mem.cards.get(from);
    if (!prev) { const [hex] = await C.multicall([C.call(G, S.cardFor, from - 1)]); prev = C.decodeCard(hex); mem.cards.set(from, prev); }
    cards.push(prev); from = prev.fromRound;
  }

  const roundOf = (r, key) => (g[key] ? C.decodeRound(r, g[key]) : null);
  const open = roundOf(cur, "open"), rec = cur > 0 ? roundOf(cur - 1, "rec") : null;
  const tilesJson = (a) => a.map(C.str);
  const rows = [];
  for (let r = cur - 2; r >= Math.max(0, cur - WINDOW); r--) {
    const d = mem.done.get(r), o = d ? d.info : fresh.get(r);
    if (!o || o.total === 0n) continue;
    const row = C.roundJson(o);
    if (d && d.tiles && o.state === 1) row.tiles = tilesJson(d.tiles);
    if (d && d.pays) row.pays = tilesJson(d.pays);
    rows.push(row);
  }
  for (const k of mem.done.keys()) if (k < cur - WINDOW - 20) mem.done.delete(k);
  const token = "0x" + g.token.slice(24, 64);
  return {
    v: 1, at: readAt, cur, block: { number: Number(C.word(g.number, 0)), time },
    genesis: mem.genesis, refundAfter: mem.refundAfter,
    terms: {
      feeBps: Number(C.word(g.feeBps, 0)), jackpotShareBps: Number(C.word(g.jackpotShareBps, 0)), jackpotOdds: Number(C.word(g.jackpotOdds, 0)),
      jackpotMult: Number(C.word(g.jackpotMult, 0)), winMult: Number(C.word(g.winMult, 0)), minStake: C.str(C.word(g.minStake, 0)),
      maxPot: C.str(C.word(g.maxPot, 0)), paused: C.word(g.paused, 0) !== 0n
    },
    jackpot: C.str(C.word(g.jackpot, 0)),
    open: { ...C.roundJson(open), tiles: C.decodeTiles(g.openTiles).map(C.str) },
    rec: rec ? { ...C.roundJson(rec), tiles: C.decodeTiles(g.recTiles).map(C.str) } : null,
    burn: { bps: Number(C.word(g.burnBps, 0)), reserve: C.str(C.word(g.burnReserve, 0)), spent: C.str(C.word(g.totalSpent, 0)), burned: C.str(C.word(g.totalBurned, 0)), token, deadline: Number(C.word(g.tokenDeadline, 0)) },
    house: { address: HOUSE, open: C.decodeTiles(g.houseOpen).map(C.str), rec: g.houseRec ? C.decodeTiles(g.houseRec).map(C.str) : null },
    cards, rounds: rows
  };
}

async function compute() {
  await ensureGenesis();
  let cur = Math.floor((Date.now() / 1000 - mem.genesis) / 60);
  if (cur < 0) throw new Error("the game has not started");
  for (let n = 0; n < 3; n++) {
    const r = await build(cur);
    if (r.cur !== undefined) return r;
    cur = Math.floor((r.time - mem.genesis) / 60); // the chain's clock decides which round is current
  }
  throw new Error("the chain's clock did not settle on a round");
}

// Several requests landing on one warm instance at once share one read.
function shared() {
  if (mem.last && Date.now() - mem.lastAt < 700) return Promise.resolve(mem.last);
  if (!mem.inflight) mem.inflight = compute().then((r) => { mem.last = r; mem.lastAt = Date.now(); return r; }).finally(() => { mem.inflight = null; });
  return mem.inflight;
}

module.exports = async (req, res) => {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET, HEAD"); return res.status(405).json({ error: "GET only" }); }
  try {
    const out = await shared();
    res.setHeader("Cache-Control", "public, s-maxage=3, stale-while-revalidate=8");
    res.status(200).json(out);
  } catch (e) { C.fail(res, e); }
};
module.exports._mem = mem;
