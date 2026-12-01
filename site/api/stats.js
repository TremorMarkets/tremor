// GET /api/stats: figures for the "live numbers" band, read from the chain and cached for 30 seconds.
//
// Shape (amounts are decimal strings of wei, counts are numbers, anything not known is null):
//   { v, at, cur,
//     day: { races, settled, cancelled, staked, paid, fees },        the last 1440 rounds (24 hours)
//     all: { races, settled, cancelled, staked, paid, fees, partial, scanned, of },   since the first round
//     burn: { reserve, burned, spent, hasToken },
//     keeper: { lastRound, lagSeconds, waiting, oldestWaiting } }
//   races    rounds up to cur-1 that took a stake (the race being run counts)
//   settled  rounds settled with a winner; cancelled  rounds cancelled (alone, flat prices, keeper or timeout)
//   staked   everything entered in those races, cancelled ones included, because it was staked
//   paid     what settled rounds pay out in all (stakes handed back to their own runner included); refunds of
//            cancelled races are not counted
//   fees     fee taken from what winners took, settled rounds only
//   partial  true while some round since launch has not been read yet; scanned and of say how many have been
//   lastRound   the newest round that was settled or cancelled
//   lagSeconds  how long after that race's end (genesis + (round + 2) * 60) the closing transaction's block was made
//   waiting     races that have finished but are neither settled nor cancelled; oldestWaiting is the first of them
//
// How the chain is read: rounds(r) in multicalls of 250 rounds, newest first, so the last day is always read before
// older history. A settled, cancelled or empty round never changes, so it is read once and kept in memory for as
// long as the instance stays warm. At most BUDGET_MS of reading is done per call, and what is left is read on the
// next call, which is why `partial` exists.
"use strict";
const C = require("./_chain");

const CHUNK = 250, DAY = 1440, BUDGET_MS = 5000;
const mem = { genesis: 0, status: new Uint8Array(0), data: new Map(), lag: new Map(), last: null, lastAt: 0, inflight: null };
// status: 0 not read, 1 final (never changes), 2 read but still waiting for a result

function grow(n) {
  if (mem.status.length >= n) return;
  const s = new Uint8Array(n + 4096); s.set(mem.status); mem.status = s;
}

async function ensureGenesis() {
  if (mem.genesis) return;
  const [g] = await C.multicall([C.call(C.GRID, C.SEL.genesis)]);
  mem.genesis = Number(C.word(g, 0));
}

/** Read a list of rounds in one multicall and file them. */
async function readRounds(list, cur) {
  const out = await C.multicall(list.map((r) => C.call(C.GRID, C.SEL.rounds, r)));
  list.forEach((r, i) => {
    const o = C.decodeRound(r, out[i]);
    const final = o.state !== 0 || o.total === 0n; // r <= cur-1 here: nobody can enter any more
    mem.status[r] = final ? 1 : 2;
    if (o.total > 0n) mem.data.set(r, [o.total, o.paid, o.fee, o.state]); else mem.data.delete(r);
  });
}

/** Block time of the transaction that settled or cancelled round r, minus the end of its race. Null if unknown. */
async function lagOf(r) {
  if (mem.lag.has(r)) return mem.lag.get(r);
  try {
    const logs = await C.rpc("eth_getLogs", [{ address: C.GRID, fromBlock: process.env.GRID_FROM_BLOCK || "0x0", toBlock: "latest", topics: [[C.TOPIC.settled, C.TOPIC.voided], "0x" + C.w(r)] }]);
    if (!Array.isArray(logs) || !logs.length) return null;
    const blk = await C.rpc("eth_getBlockByNumber", [logs[logs.length - 1].blockNumber, false]);
    const lag = Number(BigInt(blk.timestamp)) - (mem.genesis + (r + 2) * 60);
    mem.lag.set(r, lag);
    return lag;
  } catch (e) { return null; }
}

async function compute() {
  const t0 = Date.now();
  await ensureGenesis();
  const G = C.GRID, B = C.BURN, S = C.SEL;
  // The chain's own clock names the current round. The server clock is only a first guess.
  let cur = Math.floor((t0 / 1000 - mem.genesis) / 60), head = null;
  for (let n = 0; n < 3; n++) {
    const [time, reserve, burned, spent, token] = await C.multicall([
      C.call(C.MULTI, S.blockTime), C.call(B, S.burnReserve), C.call(B, S.totalBurned), C.call(B, S.totalSpent), C.call(B, S.token)
    ]);
    const c = Math.floor((Number(C.word(time, 0)) - mem.genesis) / 60);
    head = { reserve: C.word(reserve, 0), burned: C.word(burned, 0), spent: C.word(spent, 0), token: C.word(token, 0) };
    if (c === cur) break;
    cur = c;
  }
  if (cur < 1) throw new Error("the game has not started");
  const last = cur - 1; // the newest round that can have a stake
  grow(last + 1);

  // 1. Rounds that were still waiting last time, and the newest rounds not yet read (the last day first).
  const refresh = [];
  for (const r of mem.data.keys()) if (mem.status[r] === 2) refresh.push(r);
  if (refresh.length) await readRounds(refresh.slice(0, CHUNK), cur);
  let chunks = 0;
  for (;;) {
    const todo = [];
    for (let r = last; r >= 0 && todo.length < CHUNK; r--) if (mem.status[r] === 0) todo.push(r);
    if (!todo.length) break;
    await readRounds(todo, cur);
    if (++chunks >= 12 || Date.now() - t0 > BUDGET_MS) break;
  }

  // 2. Totals.
  const zero = () => ({ races: 0, settled: 0, cancelled: 0, staked: 0n, paid: 0n, fees: 0n });
  const day = zero(), all = zero();
  const dayFrom = Math.max(0, cur - DAY);
  let lastClosed = -1, oldestWaiting = -1, waiting = 0;
  for (const [r, [total, paid, fee, state]] of mem.data) {
    if (r > last) continue;
    for (const t of r >= dayFrom ? [all, day] : [all]) {
      t.races++; t.staked += total;
      if (state === 1) { t.settled++; t.paid += paid; t.fees += fee; } else if (state === 2) t.cancelled++;
    }
    if (state === 1 || state === 2) { if (r > lastClosed) lastClosed = r; }
    else if (r <= cur - 2) { waiting++; if (oldestWaiting < 0 || r < oldestWaiting) oldestWaiting = r; }
  }
  let unread = 0, unreadDay = 0;
  for (let r = 0; r <= last; r++) if (mem.status[r] === 0) { unread++; if (r >= dayFrom) unreadDay++; }
  const amounts = (t, extra) => ({ races: t.races, settled: t.settled, cancelled: t.cancelled, staked: C.str(t.staked), paid: C.str(t.paid), fees: C.str(t.fees), ...extra });
  const empty = { races: null, settled: null, cancelled: null, staked: null, paid: null, fees: null };

  // 3. Keeper timing, only for the newest closed round, and only once per round.
  const lag = lastClosed >= 0 ? await lagOf(lastClosed) : null;

  return {
    v: 1, at: Date.now(), cur,
    day: unreadDay ? empty : amounts(day),
    all: amounts(all, { partial: unread > 0, scanned: last + 1 - unread, of: last + 1 }),
    burn: { reserve: C.str(head.reserve), burned: C.str(head.burned), spent: C.str(head.spent), hasToken: head.token !== 0n },
    keeper: { lastRound: lastClosed >= 0 ? lastClosed : null, lagSeconds: lag, waiting, oldestWaiting: oldestWaiting >= 0 ? oldestWaiting : null }
  };
}

function shared() {
  if (mem.last && Date.now() - mem.lastAt < 1500) return Promise.resolve(mem.last);
  if (!mem.inflight) mem.inflight = compute().then((r) => { mem.last = r; mem.lastAt = Date.now(); return r; }).finally(() => { mem.inflight = null; });
  return mem.inflight;
}

module.exports = async (req, res) => {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET, HEAD"); return res.status(405).json({ error: "GET only" }); }
  try {
    const out = await shared();
    res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
    res.status(200).json(out);
  } catch (e) { C.fail(res, e); }
};
module.exports._mem = mem;
