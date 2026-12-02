// The weekly run for tables: works out one week for every open table from the chain and prints every figure.
// It is dry unless --write is given. It never sends a transaction and holds no key.
//
//   node keeper/tables-week.mjs                          the last finished week, printed only
//   node keeper/tables-week.mjs --week 2026-12-07        a given Monday
//   node keeper/tables-week.mjs --so-far                 the week now running, up to the newest block (never written)
//   node keeper/tables-week.mjs --week 2026-12-07 --write   the same, saved to `statements`, and tables that must close are closed
//
// Needs in the environment: RPC, GRID, TABLE_BOND_ADDRESS, BURN (the burn fund), HOUSE_ADDRESS, DATABASE_URL, and
// PURSE_ADDRESS with TOKEN (leave PURSE_ADDRESS empty and no purse limit is applied; the output says so).
// Optional: DB_SCHEMA, TABLES_BOND_TOKENS (1000000), TABLES_KICKBACK_PCT (30), TABLES_COVER_HYPE_PER_MILLION (5).
// The rules are in design/tables/SPEC.md section 3 and live in site/api/_ledger.js.
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";
import { loadOpenTables, upsertStatement, closeTable } from "./tables-sql.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "site", "package.json"));
const { ethers } = require("ethers");
const L = require(path.join(here, "..", "site", "api", "_ledger.js"));
const T = require(path.join(here, "..", "site", "api", "_tables.js"));
const db = require(path.join(here, "..", "site", "api", "_db.js"));

const LOG_CHUNK = 5000;          // blocks per eth_getLogs call; a refused range is halved down to MIN_CHUNK
const MIN_CHUNK = 250;
const LOOKBACK_SECONDS = 7200;   // entries of a race are made up to an hour or so before it is settled
const q = (text, params) => db.query(text, params);
const say = (...a) => console.log(...a);

// ---------------------------------------------------------------- arguments and environment
function args(argv) {
  const o = { week: null, soFar: false, write: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--week") o.week = argv[++i];
    else if (argv[i] === "--so-far") o.soFar = true;
    else if (argv[i] === "--write") o.write = true;
    else throw new Error("unknown argument " + argv[i] + ". Use --week YYYY-MM-DD, --so-far, --write");
  }
  return o;
}
const env = (name) => String(process.env[name] || "").trim();
function need(name) { const v = env(name); if (!v) throw new Error(name + " is not set"); return v; }
function address(name, optional) {
  const v = env(name);
  if (!v && optional) return "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(name + " must be an address");
  return v.toLowerCase();
}
function whole(name, dflt) {
  const v = env(name) || String(dflt);
  if (!/^[0-9]{1,6}$/.test(v)) throw new Error(name + " must be a whole number");
  return BigInt(v);
}

// ---------------------------------------------------------------- the node
const RPC = () => need("RPC");
const hex = (n) => "0x" + n.toString(16);
async function rpc(method, params) {
  let last;
  for (let n = 0; n < 4; n++) {
    try {
      const r = await fetch(RPC(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
      const j = await r.json();
      if (j.error) throw Object.assign(new Error("node: " + String(j.error.message || j.error.code).slice(0, 160)), { node: true });
      return j.result;
    } catch (e) {
      last = e;
      if (e.node) break;                                   // a real answer, such as a refused range or a revert
      await new Promise((r) => setTimeout(r, 400 * (n + 1)));
    }
  }
  throw last;
}
const blockTime = async (n) => parseInt((await rpc("eth_getBlockByNumber", [hex(n), false])).timestamp, 16);
/** A uint256 read with eth_call at the end of block n. An address with no code answers 0x, read as 0. */
async function readUint(to, data, n) {
  const out = await rpc("eth_call", [{ to, data }, hex(n)]);
  return out && out.length > 2 ? BigInt(out) : 0n;
}
/** Logs of one filter from block `from` to `to`, read in chunks of LOG_CHUNK blocks. */
async function logsChunked(filter, from, to) {
  const out = [];
  const read = async (a, b) => {
    try { out.push(...(await rpc("eth_getLogs", [{ ...filter, fromBlock: hex(a), toBlock: hex(b) }]))); }
    catch (e) {
      if (b - a + 1 <= MIN_CHUNK) throw e;
      const mid = Math.floor((a + b) / 2);
      await read(a, mid); await read(mid + 1, b);
    }
  };
  let done = 0;
  for (let a = from; a <= to; a += LOG_CHUNK) {
    await read(a, Math.min(a + LOG_CHUNK - 1, to));
    done++;
    if (done % 100 === 0) say("  ... read to block " + Math.min(a + LOG_CHUNK - 1, to) + " of " + to);
  }
  return out;
}

// ---------------------------------------------------------------- printing
const h = (wei) => { const s = ethers.formatEther(wei); const [i, f = ""] = s.split("."); return i + (f.replace(/0+$/, "").slice(0, 6) ? "." + f.replace(/0+$/, "").slice(0, 6) : ""); };
const pad = (s, n) => String(s).padEnd(n).slice(0, Math.max(n, String(s).length));

async function main() {
  const a = args(process.argv.slice(2));
  if (a.soFar && a.week) throw new Error("use --so-far or --week, not both");
  if (a.soFar && a.write) throw new Error("--so-far is never written: the week is not over");
  const grid = address("GRID"), bond = address("TABLE_BOND_ADDRESS"), burn = address("BURN"), house = address("HOUSE_ADDRESS"), purse = address("PURSE_ADDRESS", true);
  const token = purse ? address("TOKEN") : address("TOKEN", true);
  need("DATABASE_URL");
  const settings = { bondWei: T.bondWeiNeeded(), coverHypePerMillion: whole("TABLES_COVER_HYPE_PER_MILLION", 5), kickbackPct: whole("TABLES_KICKBACK_PCT", 30) };

  // ---- which week, and which blocks
  const latestN = parseInt(await rpc("eth_blockNumber", []), 16);
  const latestT = await blockTime(latestN);
  let start;
  if (a.soFar) start = L.weekStart(latestT);
  else if (a.week) { start = L.parseWeek(a.week); if (start === null) throw new Error("--week must be a Monday as YYYY-MM-DD"); }
  else start = L.weekStart(latestT) - L.WEEK;
  if (!a.soFar && start + L.WEEK > latestT) throw new Error("the week of " + L.weekDate(start) + " is not over yet (use --so-far to see it so far)");
  const wb = await L.weekBlocks(blockTime, start, latestN);
  const range = { first: wb.first, last: a.soFar ? latestN : wb.last };
  if (range.last < range.first) throw new Error("the chain has no blocks in the week of " + L.weekDate(start));
  say("Tables ledger, week of " + L.weekDate(start) + (a.soFar ? " (so far)" : "") + ", blocks " + range.first + " to " + range.last + (a.write ? "   [WRITE]" : "   [dry: nothing is written]"));

  // The closing rule looks at the week before as well.
  const prevFirst = a.soFar ? range.first : await L.firstBlockAtOrAfter(blockTime, start - L.WEEK, 0, range.first);
  const prevLast = range.first - 1;
  const bondFrom = prevFirst;

  const tables = await loadOpenTables(q);
  say(tables.length + " open table" + (tables.length === 1 ? "" : "s"));

  // ---- the game's logs: entries from a little before the week, settled and cancelled races in it
  const lookFirst = await L.firstBlockAtOrAfter(blockTime, start - LOOKBACK_SECONDS, 0, range.first);
  say("reading the game's logs from block " + lookFirst + " ...");
  const gridLogs = await logsChunked({ address: grid, topics: [[L.TOPIC.entered, L.TOPIC.settled, L.TOPIC.voided]] }, lookFirst, range.last);
  const races = L.buildRaces(gridLogs.map(L.decodeGridLog), range);
  say("  " + races.length + " races ended in the week (" + races.filter((r) => r.voided).length + " cancelled)");

  // ---- the bond contract's logs and each host's bond before them
  say("reading the bond contract's logs from block " + bondFrom + " ...");
  const bondLogs = (await logsChunked({ address: bond, topics: [[L.TOPIC.locked, L.TOPIC.noticeGiven, L.TOPIC.noticeWithdrawn, L.TOPIC.unlocked]] }, bondFrom, range.last)).map(L.decodeBondLog).filter(Boolean);
  const bondData = "0x" + ethers.id("bondOf(address)").slice(2, 10);
  const bondAtBlock = (host, n) => (n < 0 ? 0n : readUint(bond, bondData + ethers.zeroPadValue(host, 32).slice(2), n));

  // ---- the burn fund's own figures for the week
  const sel = (sig) => "0x" + ethers.id(sig).slice(2, 10);
  const spentAt = (n) => readUint(burn, sel("totalSpent()"), n), burnedAt = (n) => readUint(burn, sel("totalBurned()"), n);
  const before = Math.max(range.first - 1, 0);
  const hypeSpent = (await spentAt(range.last)) - (await spentAt(before));
  const tokensBurned = (await burnedAt(range.last)) - (await burnedAt(before));

  // ---- the purse
  let purseBalance = null;
  if (purse) purseBalance = await readUint(token, sel("balanceOf(address)") + ethers.zeroPadValue(purse, 32).slice(2), range.last);

  // ---- every table
  const rows = [];
  for (const t of tables) {
    const host = t.host.toLowerCase();
    let atStart;
    try { atStart = await bondAtBlock(host, bondFrom - 1); }
    catch (e) { throw new Error("the node would not answer bondOf for a past block (" + e.message + "). Run the week sooner, or use a node that keeps old state"); }
    const mine = bondLogs.filter((e) => e.holder === host);
    const all = L.bondTimeline(mine, atStart);
    const onChain = await bondAtBlock(host, range.last);
    if (L.bondAt(all, range.last) !== onChain) throw new Error("the bond of " + host + " from the logs (" + L.bondAt(all, range.last) + ") is not what the contract says (" + onChain + ")");
    // The table's week starts at the later of the week's first block and the block it was opened in.
    const openBlock = t.created <= start ? range.first : Math.min(range.last + 1, await L.firstBlockAtOrAfter(blockTime, t.created, range.first, range.last));
    const res = L.tableWeek({
      members: t.members, host, houseWallet: house, races,
      bondEvents: mine.filter((e) => e.block >= range.first), bondAtStart: L.bondAt(all, range.first - 1), range, openBlock, settings
    });
    const prevUnder = a.soFar || openBlock > range.first ? false : L.highestBond(all, prevFirst, prevLast) < settings.bondWei;
    rows.push({ t, res, tokens: L.kickbackTokens(res.kickbackHype, hypeSpent, tokensBurned), close: !a.soFar && res.underAllWeek && prevUnder });
  }
  const totalTokens = rows.reduce((s, r) => s + r.tokens, 0n);
  const scale = purseBalance === null ? L.PPM : L.purseScale(totalTokens, purseBalance);

  // ---- print
  say("");
  say("Burn fund, whole week:  HYPE spent " + h(hypeSpent) + "   tokens burned " + h(tokensBurned) + (hypeSpent === 0n ? "   -> the burn fund did not buy this week: every kickback is 0" : "   -> price " + (Number(tokensBurned) / Number(hypeSpent)).toPrecision(8) + " tokens per HYPE"));
  say(purseBalance === null ? "Purse: PURSE_ADDRESS is empty, so no purse limit is applied" : "Purse: " + h(purseBalance) + " tokens at the week's close, limit 5% = " + h(purseBalance * 5n / 100n) + ", scale " + scale + " ppm" + (scale < L.PPM ? " (binding: every claim is scaled down)" : " (not binding)"));
  say("Settings: bond " + h(settings.bondWei) + " tokens, cover " + settings.coverHypePerMillion + " HYPE per million locked, kickback " + settings.kickbackPct + "%");
  say("");
  say([pad("table", 14), pad("members", 7), pad("credited", 14), pad("covered", 14), pad("kickback", 12), pad("tokens", 16), pad("payable", 16), pad("lowest bond", 13), pad("races", 6), "skipped house/under/void", "  note"].join(" "));
  for (const r of rows) {
    const x = r.res, payable = L.applyScale(r.tokens, scale);
    say([pad(r.t.name, 14), pad(r.t.members.length, 7), pad(h(x.credited), 14), pad(h(x.covered), 14), pad(h(x.kickbackHype), 12), pad(h(r.tokens), 16), pad(h(payable), 16), pad(h(x.lowestBond), 13), pad(x.racesCounted, 6),
      pad(x.racesSkipped.house + "/" + x.racesSkipped.hostUnderBond + "/" + x.racesSkipped.voided, 24), r.close ? "  CLOSES: bond under the setting for two whole weeks" : x.underAllWeek ? "  bond under the setting all week" : ""].join(" "));
  }
  say("Total tokens claimed " + h(totalTokens) + ", payable after the purse limit " + h(rows.reduce((s, r) => s + L.applyScale(r.tokens, scale), 0n)));

  if (!a.write) { say("\nDry run: nothing was written. Add --write to save the statements" + (rows.some((r) => r.close) ? " and close the tables marked CLOSES." : ".")); return; }
  const day = L.weekDate(start);
  for (const r of rows) {
    await upsertStatement(q, { tableId: r.t.id, weekStart: day, credited: r.res.credited, covered: r.res.covered, kickbackHype: r.res.kickbackHype, kickbackTokens: r.tokens, hypeSpent, tokensBurned, scalePpm: scale });
  }
  say("\nWrote " + rows.length + " statement" + (rows.length === 1 ? "" : "s") + " for the week of " + day + " (running it again replaces them).");
  for (const r of rows.filter((x) => x.close)) {
    const c = await closeTable(q, r.t.id);
    say(c.closed ? "Closed table " + r.t.name + " (" + r.t.code + "); " + c.freed + " member" + (c.freed === 1 ? "" : "s") + " freed" : "Table " + r.t.name + " was already closed");
  }
}

let code = 0;
try { await main(); }
catch (e) { say("FAILED: " + String((e && e.message) || e).replace(/postgres(ql)?:\/\/\S+/g, "[url]")); code = 1; }
finally { await db.close(); }
process.exit(code);
