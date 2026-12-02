// One race, everything the /race page needs, read from the Grid contract in two calls to the node: one multicall
// for the round, its stakes, what each runner pays and its card, and one log query for the settle (or cancel)
// transaction, which carries every runner's opening and closing price. Nothing here is invented: a figure the
// chain does not give is null and the page shows a dash.
//
//   GET /api/race?r=<round number>
//
// The contract address is not a query parameter. Tests call run() with their own address and node.

const DEFAULT_GRID = "0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d";
const DEFAULT_RPC = "https://rpc.elysium.kinetiq.xyz";
const EXPLORER = "https://elysium.kinetiq.xyz";
const MULTI = "0xcA11bde05977b3631167028862bE2a173976CA11";
const SEL = { rounds: "0x8c65c81f", tilesOf: "0x3f0a85e0", paysOf: "0x12df533f", cardFor: "0xbde22ddc", genesis: "0xa7f0b3de" };
const T_SETTLED = "0x91bf01dc0254409362d49177b9e35d058fd9ad85f61282b204925b6e74275d2c";
const T_VOIDED = "0x1d030e20b51999a7476e5c999d703819ed26a785c0e3cd4d2d9af6bb74a34fc8";
// Entered(uint256 indexed round, address indexed player, uint8[] tiles, uint128[] amounts)
const T_ENTERED = "0x806ee225042c8a4505d9622d18c448f85b0b3b686b974febb82374442b123599";
const HOUSE = (process.env.HOUSE_ADDRESS || "0xFCB382D1e28401d2658002ccf0f07C857a59573b").toLowerCase(); // the disclosed house wallet
const AGGREGATE3 = "0x82ad56cb";
const N = 25;

const { logsNear } = require("./_logs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n, w = 64) => BigInt(n).toString(16).padStart(w, "0");

async function rpc(url, method, params) {
  for (let attempt = 0; ; attempt++) {
    let j;
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
      j = await r.json();
    } catch (e) {
      if (attempt === 0) { await sleep(400); continue; }
      throw e;
    }
    if (j.error) {
      if (attempt === 0 && (j.error.code === -32017 || /rate|limit|too many/i.test(j.error.message || ""))) { await sleep(600); continue; }
      throw new Error("rpc " + j.error.code);
    }
    return j.result;
  }
}

// aggregate3((address,bool,bytes)[]) by hand, so the function needs no packages. Every call here is a selector and
// at most one 32 byte argument.
function encodeAggregate(calls) {
  const n = calls.length;
  const tuples = calls.map(([to, sel, arg]) => {
    const data = sel.slice(2) + (arg === undefined ? "" : hex(arg));
    const len = data.length / 2;
    const padded = data.padEnd(Math.ceil(len / 32) * 64, "0");
    return hex(BigInt(to), 64) + hex(1) + hex(96) + hex(len) + padded;
  });
  let offs = "", at = n * 32;
  for (const t of tuples) { offs += hex(at); at += t.length / 2; }
  return AGGREGATE3 + hex(32) + hex(n) + offs + tuples.join("");
}
function decodeAggregate(h) {
  const b = h.replace(/^0x/, "");
  const word = (i) => BigInt("0x" + b.slice(i * 64, i * 64 + 64) || "0");
  const base = Number(word(0)) / 32; // start of the array, in words
  const n = Number(word(base));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = base + 1 + Number(word(base + 1 + i)) / 32;
    const ok = word(t) === 1n;
    const o = t + Number(word(t + 1)) / 32;
    const len = Number(word(o));
    out.push({ ok, data: b.slice((o + 1) * 64, (o + 1) * 64 + len * 2) });
  }
  return out;
}
const words = (data) => { const w = []; for (let i = 0; i + 64 <= data.length; i += 64) w.push(BigInt("0x" + data.slice(i, i + 64))); return w; };

function ascii(w) {
  let s = "";
  const h = w.toString(16).padStart(64, "0");
  for (let i = 0; i < 64; i += 2) { const c = parseInt(h.slice(i, i + 2), 16); if (c === 0) break; s += String.fromCharCode(c); }
  return s;
}

const fmtDec = (num, den, places) => {
  if (den === 0n) return null;
  const scale = 10n ** BigInt(places);
  const q = (num * scale * 2n + den) / (den * 2n); // rounded half up
  const s = q.toString().padStart(places + 1, "0");
  return s.slice(0, -places) + "." + s.slice(-places);
};

// Score exactly as the contract does: |close - open| * 1e26 / open / usual, whole numbers.
const scoreOf = (o, c, cap) => (o === 0n || cap === 0n ? 0n : ((c > o ? c - o : o - c) * 10n ** 26n) / o / cap);

const CANCEL_TEXT = {
  3: "One player only, stake returned",
  1: "Every runner finished flat, stakes returned",
  2: "The result was not posted within an hour, stakes returned",
  0: "Cancelled by the keeper, stakes returned"
};

async function build(r, opts) {
  const rpcUrl = opts.rpc || process.env.ELYSIUM_RPC || DEFAULT_RPC;
  const grid = opts.grid || DEFAULT_GRID;
  const nowS = Math.floor((opts.now || Date.now()) / 1000);
  const calls = [[grid, SEL.genesis], [grid, SEL.rounds, r], [grid, SEL.tilesOf, r], [grid, SEL.paysOf, r], [grid, SEL.cardFor, r]];
  const res = decodeAggregate(await rpc(rpcUrl, "eth_call", [{ to: MULTI, data: encodeAggregate(calls) }, "latest"]));
  if (res.some((x) => !x.ok)) throw new Error("read failed");
  const genesis = Number(words(res[0].data)[0]);
  const R = words(res[1].data);
  const round = { total: R[0], paid: R[1], fee: R[2], jackpotPaid: R[3], winner: Number(R[4]), top: Number(R[5]), state: Number(R[6]), paidTiles: Number(R[7]), feeBps: Number(R[8]), players: Number(R[13]), winOpen: R[14], winClose: R[15] };
  const stakes = words(res[2].data), pays = words(res[3].data);
  const cw = words(res[4].data); // fromRound, 25 coins, 25 handicaps
  const coins = cw.slice(1, 1 + N).map(ascii), caps = cw.slice(1 + N, 1 + 2 * N);

  const cur = Math.floor((nowS - genesis) / 60);
  const entryEnd = genesis + (r + 1) * 60, raceEnd = genesis + (r + 2) * 60;
  const base = {
    round: r, genesis, now: nowS * 1000, contract: grid, explorer: EXPLORER,
    entriesFrom: (genesis + r * 60) * 1000, raceAt: entryEnd * 1000, resultAt: raceEnd * 1000, currentRound: cur
  };
  if (r > cur) return { ...base, status: "notfound", cache: 5 };

  let status;
  if (round.state === 1) status = "settled";
  else if (round.state === 2) status = "cancelled";
  else if (nowS < entryEnd) status = "open";
  else if (round.total === 0n) status = "empty";
  else if (nowS < raceEnd) status = "racing";
  else if (nowS < raceEnd + 3600) status = "waiting";
  else status = "stuck";

  const out = { ...base, status, pool: round.total.toString(), players: round.players };

  // The settle or cancel transaction. A failure here leaves the figures in place and the link on the contract.
  let ev = null, tx = null, partial = false;
  if (status === "settled" || status === "cancelled") {
    try {
      const topic = hex(r, 64);
      // A result is posted within minutes of the race, so the search is a window round the race's end (see _logs.js).
      const logs = await logsNear((m, p) => rpc(rpcUrl, m, p), { address: grid, topics: [status === "settled" ? T_SETTLED : T_VOIDED, "0x" + topic] }, raceEnd);
      const l = logs && logs[logs.length - 1];
      if (l) { ev = l.data.replace(/^0x/, ""); tx = { hash: l.transactionHash, block: parseInt(l.blockNumber, 16) }; }
      else partial = true;
    } catch (e) { partial = true; }
  }
  out.tx = tx;

  let opens = null, closes = null;
  if (status === "settled" && ev) {
    const w = words(ev); // winner, top, total, fee, toJackpot, jackpotPaid, pays[25], opens[25], closes[25]
    opens = w.slice(6 + N, 6 + 2 * N); closes = w.slice(6 + 2 * N, 6 + 3 * N);
    if (opens.length !== N || closes.length !== N) { opens = closes = null; partial = true; }
  }

  const runners = coins.map((coin, i) => {
    const o = opens ? opens[i] : (status === "settled" && i === round.winner ? round.winOpen : null);
    const c = closes ? closes[i] : (status === "settled" && i === round.winner ? round.winClose : null);
    const x = { i, coin, usual: Number(caps[i]) / 1e8, cap: caps[i].toString(), stake: stakes[i].toString(), backed: stakes[i] > 0n, open: o === null ? null : o.toString(), close: c === null ? null : c.toString(), move: null, reading: null, score: null, rank: null };
    if (o !== null && c !== null && o > 0n) {
      x.move = (Number(c) - Number(o)) / Number(o);
      const s = scoreOf(o, c, caps[i]);
      x.score = s.toString();
      x.reading = Number(s) / 1e18;
    }
    return x;
  });
  if (runners.every((x) => x.score !== null)) {
    [...runners].sort((a, b) => { const d = BigInt(b.score) - BigInt(a.score); return d > 0n ? 1 : d < 0n ? -1 : a.i - b.i; }).forEach((x, k) => { x.rank = k + 1; });
  }
  out.runners = runners;

  if (status === "settled") {
    const w = round.winner;
    out.winner = w; out.top = round.top;
    out.fee = round.fee.toString(); out.feeBps = round.feeBps; out.paid = round.paid.toString(); out.jackpotPaid = round.jackpotPaid.toString();
    out.winnerStake = stakes[w].toString();
    out.winnerPays = pays[w].toString();
    out.returnPerHype = fmtDec(pays[w], stakes[w], 3);
    out.partial = partial;
    // The margin: the winner's reading less the best reading among the other backed runners.
    const others = runners.filter((x) => x.backed && x.i !== w && x.score !== null).sort((a, b) => (BigInt(b.score) > BigInt(a.score) ? 1 : BigInt(b.score) < BigInt(a.score) ? -1 : a.i - b.i));
    if (others.length && runners[w].reading !== null) out.second = { i: others[0].i, gap: runners[w].reading - others[0].reading };
    else out.second = null;
  }
  if (status === "cancelled") {
    let reason = null;
    if (ev) reason = Number(BigInt("0x" + ev.slice(0, 64)));
    else if (round.players === 1) reason = 3;
    out.cancel = { reason, text: reason === null ? "The race was cancelled and stakes are returned" : CANCEL_TEXT[reason] || CANCEL_TEXT[0] };
  }
  // Who was in it: every entry of the round, added up per wallet, and for a finished race what came back to each
  // (the contract's own arithmetic: a paid runner's pay in proportion to the wallet's stake on it). A failure here
  // leaves the rest of the answer whole, and a list that does not add up to the pool is not shown at all.
  out.entrants = null;
  if (round.total > 0n) {
    try {
      const logs = await logsNear((m, p) => rpc(rpcUrl, m, p), { address: grid, topics: [T_ENTERED, "0x" + hex(r, 64)] }, entryEnd - 30, { before: 240, after: 600 });
      const by = new Map();
      for (const l of logs || []) {
        const who = "0x" + l.topics[2].slice(26).toLowerCase();
        const w = words(l.data.replace(/^0x/, ""));
        const o1 = Number(w[0]) / 32, o2 = Number(w[1]) / 32;       // where the two lists start
        const n = Number(w[o1]);
        if (n !== Number(w[o2]) || n > N) continue;
        let mine = by.get(who);
        if (!mine) by.set(who, (mine = new Array(N).fill(0n)));
        for (let k = 0; k < n; k++) { const t = Number(w[o1 + 1 + k]); if (t < N) mine[t] += w[o2 + 1 + k]; }
      }
      let sum = 0n;
      const list = [...by].map(([address, mine]) => {
        const staked = mine.reduce((s, v) => s + v, 0n);
        sum += staked;
        let back = null, outcome = null;
        if (status === "cancelled") { back = staked; outcome = "refunded"; }
        else if (status === "settled") {
          back = 0n;
          for (let i = 0; i < N; i++) if (mine[i] > 0n && pays[i] > 0n && stakes[i] > 0n) back += (pays[i] * mine[i]) / stakes[i];
          outcome = mine[round.winner] > 0n ? "won" : back > 0n ? "part" : "lost";
        }
        return { address, house: address === HOUSE, runners: mine.map((v, i) => (v > 0n ? { i, coin: coins[i], stake: v.toString() } : null)).filter(Boolean), staked: staked.toString(), back: back === null ? null : back.toString(), outcome, s: staked };
      }).sort((x, y) => (y.s > x.s ? 1 : y.s < x.s ? -1 : x.address < y.address ? -1 : 1));
      if (list.length && sum === round.total) {
        out.entrantsCount = list.length;
        out.entrants = list.slice(0, 40).map((x) => { const o = { ...x }; delete o.s; return o; });
      }
    } catch (e) { out.entrants = null; }
  }
  out.cache = status === "settled" || status === "cancelled" || status === "empty" ? (partial ? 60 : 3600) : 5;
  return out;
}

async function run(req, res, opts = {}) {
  const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
  const raw = String(q.r === undefined ? "" : q.r);
  if (!/^\d{1,9}$/.test(raw)) {
    res.setHeader("Cache-Control", "public, s-maxage=3600");
    return res.status(200).json({ status: "notfound", round: null, cache: 3600 });
  }
  try {
    const out = await build(Number(raw), opts);
    res.setHeader("Cache-Control", "public, s-maxage=" + out.cache + ", stale-while-revalidate=" + (out.cache > 60 ? 60 : 10));
    return res.status(200).json(out);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).json({ error: "race unavailable" });
  }
}

module.exports = (req, res) => run(req, res);
module.exports.run = run;
module.exports.build = build;
