// GET /api/table-week?c=<code>   One table's money: this week so far, and the weeks already settled.
//   { open: true,
//     table: { code, name, host },
//     current: { week_start, credited_wei, covered_wei, kickback_wei, lowest_bond, races_counted, as_of_block } | null,
//     past: [ { week_start, credited_wei, covered_wei, kickback_wei, kickback_tokens, scale_ppm,
//                hype_spent_wei, tokens_burned (the price the week was paid at), payments: [ { tx_hash, amount_tokens } ] } ] }
//   week_start is the Monday as YYYY-MM-DD (UTC). Amounts are decimal strings: _wei in HYPE wei, kickback_tokens and
//   amount_tokens in token base units. lowest_bond is whole tokens, the lowest bond the host held at any moment of the week
//   so far (from the later of the week's start and the block the table was opened in). current is null for a closed table. kickback_tokens is before the purse limit: the amount paid is
//   kickback_tokens * scale_ppm / 1000000. past is newest first, at most 52 weeks.
// current is worked out here from the chain with the same functions as the weekly run (_ledger.js); past is read from the
// database. 400 bad code, 404 no such table. { open: false } when tables are not open.
// The logs of the week are read once per warm instance and only the new blocks after that.
"use strict";
const { ethers } = require("ethers");
const T = require("./_tables");
const C = require("./_chain");
const L = require("./_ledger");
const db = require("./_db");

const HOUSE = () => (process.env.HOUSE_ADDRESS || "0xFCB382D1e28401d2658002ccf0f07C857a59573b").toLowerCase(); // the disclosed house wallet
const API_CHUNK = 200000;       // blocks per log search; a node that refuses a range gets it halved down to MIN_CHUNK
const MIN_CHUNK = 2000;
const LOOKBACK_SECONDS = 7200;  // entries of a race are made up to an hour or so before it is settled
const BOND_IFACE = new ethers.Interface(["function bondOf(address) view returns (uint256)"]);
const mem = new Map();          // week and contracts -> what has been read so far

/** One node call: the test node when TABLES_RPC is set, else the site's usual node. */
async function node(method, params) {
  if (!process.env.TABLES_RPC) return C.rpc(method, params);
  const r = await fetch(process.env.TABLES_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  if (j.error) throw new Error(method + ": " + String(j.error.message || j.error.code).slice(0, 120));
  return j.result;
}
const hex = (n) => "0x" + n.toString(16);
const blockTime = async (n) => parseInt((await node("eth_getBlockByNumber", [hex(n), false])).timestamp, 16);

/** Logs from block a to b, in chunks. */
async function logs(filter, a, b) {
  const out = [];
  const read = async (x, y) => {
    try { out.push(...(await node("eth_getLogs", [{ ...filter, fromBlock: hex(x), toBlock: hex(y) }]))); }
    catch (e) {
      if (y - x + 1 <= MIN_CHUNK) throw e;
      const mid = Math.floor((x + y) / 2);
      await read(x, mid); await read(mid + 1, y);
    }
  };
  for (let x = a; x <= b; x += API_CHUNK) await read(x, Math.min(x + API_CHUNK - 1, b));
  return out;
}

/** The first block of the week. The block is estimated from the chain's recent pace and searched in a narrow window. */
async function firstBlock(start, n, t) {
  const back = Math.max(0, n - 50000);
  const dt = t - (await blockTime(back));
  const perSec = dt > 0 && n > back ? (n - back) / dt : 10;
  const est = n - Math.round((t - start) * perSec), slack = Math.max(2000, Math.round((t - start) * perSec * 0.05));
  const clamp = (v) => Math.min(n, Math.max(0, v));
  let lo = clamp(est - slack), hi = clamp(est + slack);
  if (!((lo === 0 || (await blockTime(lo)) < start) && (await blockTime(hi)) >= start)) { lo = 0; hi = n; }
  return L.firstBlockAtOrAfter(blockTime, start, lo, hi);
}

async function weekState(grid, start, n, t) {
  const key = [grid, start].join(":");
  let s = mem.get(key);
  if (!s) {
    const first = await firstBlock(start, n, t);
    const perSec = n > first && t > start ? (n - first) / (t - start) : 10;
    const lookFirst = Math.max(0, first - Math.round(LOOKBACK_SECONDS * Math.max(perSec, 1) * 1.5));
    s = { first, scanned: lookFirst - 1, decoded: [], bond: new Map() };
    mem.set(key, s);
    for (const k of mem.keys()) if (k !== key && mem.size > 3) mem.delete(k);   // keep the newest few weeks
  }
  if (s.scanned < n) {
    const from = s.scanned + 1;
    const got = await logs({ address: grid, topics: [[L.TOPIC.entered, L.TOPIC.settled, L.TOPIC.voided]] }, from, n);
    s.decoded.push(...got.map(L.decodeGridLog).filter(Boolean));
    s.scanned = n;
  }
  return s;
}

/** This week so far for one table, from the chain. */
async function currentWeek(row, memberWallets) {
  const bond = T.bondAddress(), grid = C.GRID;
  const head = await node("eth_getBlockByNumber", ["latest", false]);
  const n = parseInt(head.number, 16), t = parseInt(head.timestamp, 16);
  const start = L.weekStart(t);
  const s = await weekState(grid, start, n, t);
  const host = row.host.toLowerCase();
  // The host's bond events of the week. Its bond before them is its bond now less what they added, which needs no old chain state.
  const bk = host;
  let b = s.bond.get(bk);
  if (!b) s.bond.set(bk, (b = { scanned: s.first - 1, events: [] }));
  if (b.scanned < n) {
    const got = await logs({ address: bond, topics: [[L.TOPIC.locked, L.TOPIC.noticeGiven, L.TOPIC.noticeWithdrawn, L.TOPIC.unlocked], ethers.zeroPadValue(host, 32)] }, b.scanned + 1, n);
    b.events.push(...got.map(L.decodeBondLog).filter(Boolean));
    b.scanned = n;
  }
  const out = await node("eth_call", [{ to: bond, data: BOND_IFACE.encodeFunctionData("bondOf", [host]) }, hex(n)]);
  const now = BigInt(out);
  let net = 0n;
  for (const e of b.events) net += e.type === "Locked" || e.type === "NoticeWithdrawn" ? e.amount : e.type === "NoticeGiven" ? -e.amount : 0n;
  if (now < net) throw new Error("the bond history does not add up");
  // The table's week starts at the later of the week's first block and the block it was opened in.
  const created = Number(row.created);
  const openBlock = created <= start ? s.first : Math.min(n, await L.firstBlockAtOrAfter(blockTime, created, s.first, n));
  const races = L.buildRaces(s.decoded, { first: s.first, last: n });
  const w = L.tableWeek({
    members: memberWallets, host, houseWallet: HOUSE(), races, bondEvents: b.events, bondAtStart: now - net, range: { first: s.first, last: n }, openBlock,
    settings: { bondWei: T.bondWeiNeeded(), coverHypePerMillion: Number(process.env.TABLES_COVER_HYPE_PER_MILLION || 5) || 5, kickbackPct: Number(process.env.TABLES_KICKBACK_PCT || 30) || 30 }
  });
  return {
    week_start: L.weekDate(start), credited_wei: w.credited.toString(), covered_wei: w.covered.toString(), kickback_wei: w.kickbackHype.toString(),
    lowest_bond: T.whole(w.lowestBond), races_counted: w.racesCounted, as_of_block: n
  };
}

module.exports = async (req, res) => {
  try {
    if (T.gate(req, res, ["GET"])) return;
    const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
    const c = String(q.c || "");
    if (!T.CODE.test(c)) return T.send(res, 400, { error: "c must be a table code" }, "public, s-maxage=10");
    const t = await db.query("select id, code, name, host, closed_at, extract(epoch from created_at)::bigint as created from tables where code = $1", [c]);
    if (!t.rowCount) return T.send(res, 404, { error: "no such table" }, "public, s-maxage=10");
    const row = t.rows[0];
    const [m, st] = await Promise.all([
      db.query("select wallet from members where table_id = $1", [row.id]),
      db.query(
        `select id, to_char(week_start, 'YYYY-MM-DD') as week_start, credited_wei::text as credited_wei, covered_wei::text as covered_wei,
                kickback_wei::text as kickback_wei, kickback_tokens::text as kickback_tokens, scale_ppm,
                hype_spent_wei::text as hype_spent_wei, tokens_burned::text as tokens_burned
           from statements where table_id = $1 order by statements.week_start desc limit 52`, [row.id])
    ]);
    const ids = st.rows.map((r) => r.id);
    const pay = ids.length ? await db.query("select statement_id, tx_hash, amount_tokens::text as amount_tokens from payments where statement_id = any($1::bigint[]) order by id", [ids]) : { rows: [] };
    const past = st.rows.map((r) => ({
      week_start: r.week_start, credited_wei: r.credited_wei, covered_wei: r.covered_wei, kickback_wei: r.kickback_wei,
      kickback_tokens: r.kickback_tokens, scale_ppm: r.scale_ppm, hype_spent_wei: r.hype_spent_wei, tokens_burned: r.tokens_burned,
      payments: pay.rows.filter((p) => String(p.statement_id) === String(r.id)).map((p) => ({ tx_hash: p.tx_hash, amount_tokens: p.amount_tokens }))
    }));
    const current = row.closed_at ? null : await currentWeek(row, m.rows.map((x) => x.wallet));
    return T.send(res, 200, { open: true, table: { code: row.code, name: row.name, host: row.host }, current, past }, "public, s-maxage=120");
  } catch (e) { return T.fail(res, e); }
};
