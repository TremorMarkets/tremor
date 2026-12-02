// The weekly ledger for tables: the rules of design/tables/SPEC.md section 3 as plain functions.
// Nothing in here reads the chain or the database. Each function is given what it needs and returns a figure, so the
// keeper's weekly run, the table page's "this week so far" and the test all use the same arithmetic.
// Money is BigInt in wei (HYPE) or token base units (18 decimals). Wallets are lower case 0x strings.
// Files that start with an underscore are not served as endpoints.
"use strict";
const { ethers } = require("ethers");

const DAY = 86400, WEEK = 7 * DAY;
const MONDAY0 = 4 * DAY;           // Monday 5 Jan 1970 00:00:00 UTC, the first Monday after 1 Jan 1970
const PPM = 1000000n;              // parts per million
const HYPE = 10n ** 18n;
const MILLION = 10n ** 24n;        // one million tokens with 18 decimals
const PURSE_SHARE_PCT = 5n;        // the most of the purse paid out in one week

// ---------------------------------------------------------------- weeks
/** The Monday 00:00:00 UTC (unix seconds) of the week that holds this moment. */
function weekStart(unixSeconds) {
  const t = Number(unixSeconds);
  return t - ((((t - MONDAY0) % WEEK) + WEEK) % WEEK);
}
/** A week start as YYYY-MM-DD (UTC). */
const weekDate = (start) => new Date(Number(start) * 1000).toISOString().slice(0, 10);
/** YYYY-MM-DD to the unix seconds of that day's 00:00:00 UTC, or null when it is not a date or not a Monday. */
function parseWeek(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(s + "T00:00:00Z");
  if (!Number.isFinite(ms)) return null;
  const t = ms / 1000;
  return weekDate(t) === s && weekStart(t) === t ? t : null;
}

/** The first block in [lo, hi] whose time is at or after `time`, found by binary search; hi + 1 when there is none.
 *  `getBlock(n)` answers with a timestamp or with an object that has one. Block times never go down. */
async function firstBlockAtOrAfter(getBlock, time, lo, hi) {
  const at = async (n) => { const b = await getBlock(n); return Number(b && typeof b === "object" ? b.timestamp : b); };
  let a = lo, b = hi + 1;
  while (a < b) {
    const mid = Math.floor((a + b) / 2);
    if ((await at(mid)) >= time) b = mid; else a = mid + 1;
  }
  return a;
}
/** The blocks of one week: first and last block number (last is the newest block when the week is not over), and
 *  whether a block from the next week exists. The week holds the blocks from its Monday 00:00:00 up to, and not
 *  including, the next Monday 00:00:00. An empty week has last = first - 1. */
async function weekBlocks(getBlock, start, latest) {
  const first = await firstBlockAtOrAfter(getBlock, start, 0, latest);
  const next = await firstBlockAtOrAfter(getBlock, start + WEEK, first, latest);
  return { first, last: next - 1, finished: next <= latest };
}

// ---------------------------------------------------------------- crediting
/** A race with fee F and total stake S credits each wallet F * s / S (whole wei, rounded down).
 *  `stakes` is a Map of wallet to its total stake in that race. Everybody who staked is in S. */
function creditRace({ fee, stakes }) {
  const out = new Map();
  let total = 0n;
  for (const s of stakes.values()) total += BigInt(s);
  if (total === 0n) return out;
  for (const [w, s] of stakes) out.set(w, (BigInt(fee) * BigInt(s)) / total);
  return out;
}

// ---------------------------------------------------------------- the bond over time
const before = (a, b) => a.block !== b.block ? a.block < b.block : a.logIndex < b.logIndex;
const byPlace = (a, b) => (a.block !== b.block ? a.block - b.block : a.logIndex - b.logIndex);

/** Replays Locked (+), NoticeGiven (-) and NoticeWithdrawn (+) in block and log order, starting from the bond held
 *  before the first event. Unlocked is ignored: it empties what was under notice and leaves the bond as it was.
 *  Events are { type, amount, bond (the bond after it, if known), block, logIndex } of one holder. Throws when a
 *  bond the event itself reports does not match the replay, which means an event is missing or bondAtStart is wrong. */
function bondTimeline(events, bondAtStart) {
  const start = BigInt(bondAtStart);
  let bond = start;
  const points = [];
  for (const e of events.filter((x) => x.type !== "Unlocked").sort(byPlace)) {
    const amount = BigInt(e.amount);
    if (e.type === "Locked" || e.type === "NoticeWithdrawn") bond += amount;
    else if (e.type === "NoticeGiven") bond -= amount;
    else throw new Error("unknown bond event " + e.type);
    if (bond < 0n) throw new Error("the bond history goes below zero at block " + e.block);
    if (e.bond !== undefined && e.bond !== null && BigInt(e.bond) !== bond) throw new Error("the bond history does not add up at block " + e.block);
    points.push({ block: e.block, logIndex: e.logIndex, bond });
  }
  return { start, points };
}
/** The bond after every event up to and including that place. Without a log index, after the whole block. */
function bondAt(timeline, block, logIndex = Infinity) {
  let bond = timeline.start;
  for (const p of timeline.points) {
    if (before({ block, logIndex }, p)) break;
    bond = p.bond;
  }
  return bond;
}
/** The lowest and the highest bond held at any moment from the start of block `from` to the end of block `to`. */
function bondRange(timeline, from, to) {
  let low = bondAt(timeline, from - 1), high = low;
  for (const p of timeline.points) {
    if (p.block < from || p.block > to) continue;
    if (p.bond < low) low = p.bond;
    if (p.bond > high) high = p.bond;
  }
  return { low, high };
}
/** The lowest bond held at any moment from block `from` to block `to`, both included. */
const lowestBond = (timeline, from, to) => bondRange(timeline, from, to).low;
/** The highest, the same way. A bond that never reached the setting in a week has a highest value under it. */
const highestBond = (timeline, from, to) => bondRange(timeline, from, to).high;

// ---------------------------------------------------------------- one table, one week
/** One table's week. `members` are the wallets at the table, `host` its host, `houseWallet` the house.
 *  `races` are { round, block, logIndex, fee, stakes: Map, voided } for every race that ended in the week (see buildRaces).
 *  `bondEvents` are the host's bond events from the first block of `range` on, `bondAtStart` its bond just before
 *  that block. `range` is { first, last }. `openBlock` is the block the table was opened in (default: the week's first
 *  block): the table's week is measured from the later of the two, so races settled before it was opened never count
 *  for it and its lowest bond is the lowest from that block on. `settings` is { bondWei, coverHypePerMillion, kickbackPct }.
 *  Rules: a cancelled race has no fee; a race the house wallet staked in counts for nobody; the host's own stake
 *  is never credited; a race counts only if the host's bond, as it stood where the race was settled, was at
 *  least the setting; covered is the smaller of credited and cover * whole millions of the LOWEST bond of the week.
 *  racesCounted is the races that passed those rules and in which a member staked. */
function tableWeek({ members, host, houseWallet, races, bondEvents, bondAtStart, range, openBlock, settings }) {
  const from = Math.max(range.first, openBlock === undefined || openBlock === null ? range.first : openBlock);
  const set = new Set([...members].map((m) => String(m).toLowerCase()));
  const hostL = String(host).toLowerCase(), house = String(houseWallet || "").toLowerCase();
  const need = BigInt(settings.bondWei);
  const tl = bondTimeline(bondEvents.filter((e) => !e.holder || String(e.holder).toLowerCase() === hostL), bondAtStart);
  const skipped = { house: 0, hostUnderBond: 0, voided: 0 };
  let credited = 0n, counted = 0;
  for (const race of races) {
    if (race.block < from) continue;                 // settled before the table was opened
    if (race.voided) { skipped.voided++; continue; }
    if (house && race.stakes.has(house)) { skipped.house++; continue; }
    if (bondAt(tl, race.block, race.logIndex) < need) { skipped.hostUnderBond++; continue; }
    const credit = creditRace(race);
    let hit = false;
    for (const [w, c] of credit) {
      if (w === hostL || !set.has(w)) continue;
      credited += c;
      if (BigInt(race.stakes.get(w)) > 0n) hit = true;
    }
    if (hit) counted++;
  }
  const { low, high } = bondRange(tl, from, range.last);
  const cap = BigInt(settings.coverHypePerMillion) * HYPE * (low / MILLION);
  const covered = credited < cap ? credited : cap;
  const kickbackHype = (covered * BigInt(settings.kickbackPct)) / 100n;
  return { credited, covered, kickbackHype, lowestBond: low, highestBond: high, underAllWeek: high < need, racesCounted: counted, racesSkipped: skipped };
}

// ---------------------------------------------------------------- price and purse
/** The kickback in tokens: HYPE kickback times the week's tokens burned divided by the HYPE spent. 0 when nothing was spent. */
function kickbackTokens(kickbackHype, hypeSpent, tokensBurned) {
  const spent = BigInt(hypeSpent);
  return spent === 0n ? 0n : (BigInt(kickbackHype) * BigInt(tokensBurned)) / spent;
}
/** Parts per million to multiply every table's tokens by so that all together are at most 5% of the purse.
 *  1000000 when the total is already within that. */
function purseScale(totalTokens, purseBalance) {
  const total = BigInt(totalTokens), limit = (BigInt(purseBalance) * PURSE_SHARE_PCT) / 100n;
  return total <= limit ? PPM : (limit * PPM) / total;
}
/** Tokens times parts per million, rounded down. */
const applyScale = (tokens, ppm) => (BigInt(tokens) * BigInt(ppm)) / PPM;

// ---------------------------------------------------------------- reading logs
const GRID_IFACE = new ethers.Interface([
  "event Entered(uint256 indexed round, address indexed player, uint8[] tiles, uint128[] amounts)",
  "event Settled(uint256 indexed round, uint8 winner, uint8 top, uint128 total, uint128 fee, uint128 toJackpot, uint128 jackpotPaid, uint128[25] pays, uint64[25] opens, uint64[25] closes)",
  "event Voided(uint256 indexed round, uint8 reason)"
]);
const BOND_IFACE = new ethers.Interface([
  "event Locked(address indexed holder, uint256 amount, uint256 bond)",
  "event NoticeGiven(address indexed holder, uint256 amount, uint256 bond, uint256 underNotice, uint64 freeAt)",
  "event NoticeWithdrawn(address indexed holder, uint256 amount, uint256 bond, uint256 underNotice)",
  "event Unlocked(address indexed holder, uint256 amount)"
]);
const TOPIC = {
  entered: GRID_IFACE.getEvent("Entered").topicHash, settled: GRID_IFACE.getEvent("Settled").topicHash, voided: GRID_IFACE.getEvent("Voided").topicHash,
  locked: BOND_IFACE.getEvent("Locked").topicHash, noticeGiven: BOND_IFACE.getEvent("NoticeGiven").topicHash,
  noticeWithdrawn: BOND_IFACE.getEvent("NoticeWithdrawn").topicHash, unlocked: BOND_IFACE.getEvent("Unlocked").topicHash
};
/** Block and log index of a log, from an ethers log or a raw node log. */
function place(log) {
  const n = (v) => (typeof v === "string" ? parseInt(v, 16) : Number(v));
  return { block: n(log.blockNumber), logIndex: n(log.index !== undefined ? log.index : log.logIndex) };
}
/** An Entered, Settled or Voided log of the game as a plain object, or null for any other log. */
function decodeGridLog(log) {
  let p;
  try { p = GRID_IFACE.parseLog({ topics: log.topics, data: log.data }); } catch (e) { return null; }
  if (!p) return null;
  const at = place(log), round = Number(p.args.round);
  if (p.name === "Entered") return { kind: "entered", round, player: String(p.args.player).toLowerCase(), stake: p.args.amounts.reduce((s, v) => s + BigInt(v), 0n), ...at };
  if (p.name === "Settled") return { kind: "settled", round, fee: BigInt(p.args.fee), total: BigInt(p.args.total), ...at };
  if (p.name === "Voided") return { kind: "voided", round, reason: Number(p.args.reason), ...at };
  return null;
}
/** A bond log as { type, holder, amount, bond, block, logIndex }, or null for any other log. */
function decodeBondLog(log) {
  let p;
  try { p = BOND_IFACE.parseLog({ topics: log.topics, data: log.data }); } catch (e) { return null; }
  if (!p) return null;
  const a = p.args;
  return { type: p.name, holder: String(a.holder).toLowerCase(), amount: BigInt(a.amount), bond: p.name === "Unlocked" ? null : BigInt(a.bond), ...place(log) };
}
/** The races that ended (settled or cancelled) in blocks first to last, in block and log order, from decoded game logs.
 *  The entries of a settled race are added up per wallet and must add up to the race's own total, or this throws:
 *  a race with entries missing would credit the wrong shares. */
function buildRaces(decoded, { first, last }) {
  const stakes = new Map();
  for (const d of decoded) {
    if (!d || d.kind !== "entered") continue;
    let m = stakes.get(d.round);
    if (!m) stakes.set(d.round, (m = new Map()));
    m.set(d.player, (m.get(d.player) || 0n) + d.stake);
  }
  const races = [];
  for (const d of decoded) {
    if (!d || (d.kind !== "settled" && d.kind !== "voided") || d.block < first || d.block > last) continue;
    if (d.kind === "voided") { races.push({ round: d.round, block: d.block, logIndex: d.logIndex, fee: 0n, stakes: new Map(), voided: true }); continue; }
    const s = stakes.get(d.round) || new Map();
    let sum = 0n;
    for (const v of s.values()) sum += v;
    if (sum !== d.total) throw new Error("the entries of round " + d.round + " add up to " + sum + ", the race holds " + d.total);
    races.push({ round: d.round, block: d.block, logIndex: d.logIndex, fee: d.fee, stakes: s, voided: false });
  }
  return races.sort(byPlace);
}

module.exports = {
  WEEK, PPM, HYPE, MILLION,
  weekStart, weekDate, parseWeek, firstBlockAtOrAfter, weekBlocks,
  creditRace, bondTimeline, bondAt, lowestBond, highestBond, tableWeek, kickbackTokens, purseScale, applyScale,
  TOPIC, GRID_IFACE, BOND_IFACE, decodeGridLog, decodeBondLog, buildRaces
};
