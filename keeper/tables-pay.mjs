// Records a payment the OWNER has already made by hand. It only reads the chain and writes one row.
// It never sends a transaction and never holds or asks for a private key.
//
//   node keeper/tables-pay.mjs --week 2026-12-07 --table <code> --tx 0x...           checks and prints
//   node keeper/tables-pay.mjs --week 2026-12-07 --table <code> --tx 0x... --write   and records it in `payments`
//
// It checks that the transaction succeeded and holds a token Transfer from the purse to the table's host, and takes
// the amount from that log. Needs RPC, TOKEN, PURSE_ADDRESS, DATABASE_URL (and DB_SCHEMA if the tables are in one).
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";
import { tableByCode, insertPayment } from "./tables-sql.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "site", "package.json"));
const { ethers } = require("ethers");
const L = require(path.join(here, "..", "site", "api", "_ledger.js"));
const db = require(path.join(here, "..", "site", "api", "_db.js"));
const q = (text, params) => db.query(text, params);
const say = (...a) => console.log(...a);
const TRANSFER = ethers.id("Transfer(address,address,uint256)");

function args(argv) {
  const o = { week: null, table: null, tx: null, write: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--week") o.week = argv[++i];
    else if (argv[i] === "--table") o.table = argv[++i];
    else if (argv[i] === "--tx") o.tx = argv[++i];
    else if (argv[i] === "--write") o.write = true;
    else throw new Error("unknown argument " + argv[i] + ". Use --week YYYY-MM-DD --table <code> --tx <hash> [--write]");
  }
  return o;
}
const env = (n) => String(process.env[n] || "").trim();
function addr(n) { const v = env(n); if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(n + " must be an address"); return v.toLowerCase(); }
async function rpc(method, params) {
  const r = await fetch(env("RPC"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
  const j = await r.json();
  if (j.error) throw new Error("node: " + String(j.error.message || j.error.code).slice(0, 160));
  return j.result;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!env("RPC")) throw new Error("RPC is not set");
  if (!env("DATABASE_URL")) throw new Error("DATABASE_URL is not set");
  const token = addr("TOKEN"), purse = addr("PURSE_ADDRESS");
  const week = L.parseWeek(a.week || "");
  if (week === null) throw new Error("--week must be a Monday as YYYY-MM-DD");
  if (!/^0x[0-9a-fA-F]{64}$/.test(a.tx || "")) throw new Error("--tx must be a transaction hash");
  if (!/^[a-z0-9]{8}$/.test(a.table || "")) throw new Error("--table must be a table code");
  const t = await tableByCode(q, a.table);
  if (!t) throw new Error("no table with the code " + a.table);

  const rc = await rpc("eth_getTransactionReceipt", [a.tx.toLowerCase()]);
  if (!rc) throw new Error("the chain has no receipt for that transaction (not mined yet, or the wrong chain)");
  if (rc.status !== "0x1") throw new Error("that transaction failed on chain");
  const pad = (x) => ethers.zeroPadValue(x, 32).toLowerCase();
  let paid = 0n, n = 0;
  for (const l of rc.logs || []) {
    if (String(l.address).toLowerCase() !== token || l.topics[0] !== TRANSFER || l.topics.length !== 3) continue;
    if (l.topics[1].toLowerCase() !== pad(purse) || l.topics[2].toLowerCase() !== pad(t.host.toLowerCase())) continue;
    paid += BigInt(l.data); n++;
  }
  if (n === 0) throw new Error("that transaction has no token Transfer from the purse " + purse + " to the host " + t.host + " of table " + t.name);
  say("Transaction " + a.tx.toLowerCase() + " succeeded: " + ethers.formatEther(paid) + " tokens from the purse to " + t.host + " (table " + t.name + ", " + n + " transfer" + (n === 1 ? "" : "s") + ")");

  const day = L.weekDate(week);
  const st = await q("select s.kickback_tokens::text as tokens, s.scale_ppm from statements s where s.table_id = $1 and s.week_start = $2::date", [t.id, day]);
  if (!st.rowCount) throw new Error("there is no statement for that table and week. Run tables-week.mjs with --write for the week first");
  const owed = L.applyScale(BigInt(st.rows[0].tokens), st.rows[0].scale_ppm);
  say("The statement for the week of " + day + " says " + ethers.formatEther(owed) + " tokens are payable" + (owed === paid ? " (the same)" : " (this payment is " + (paid > owed ? "more" : "less") + ")"));
  if (!a.write) { say("\nDry run: nothing was recorded. Add --write to record this payment."); return; }
  const r = await insertPayment(q, { code: t.code, weekStart: day, txHash: a.tx, amountTokens: paid });
  say(r.status === "recorded" ? "Recorded payment " + r.id : r.status === "already-recorded" ? "That transaction was already recorded (payment " + r.id + "). Nothing changed." : "No statement.");
}

let code = 0;
try { await main(); }
catch (e) { say("FAILED: " + String((e && e.message) || e).replace(/postgres(ql)?:\/\/\S+/g, "[url]")); code = 1; }
finally { await db.close(); }
process.exit(code);
