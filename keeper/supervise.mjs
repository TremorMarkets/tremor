// Keeps the keeper running and says so when something is wrong.
//
//   RPC=... GRID=... KEEPER_KEY=... node keeper/supervise.mjs            (add --dry to run the keeper without sending)
//
// What it does:
//   - starts keeper.mjs and starts it again whenever it exits (the keeper exits on purpose when a tick hangs);
//   - writes everything to keeper/logs/keeper-<date>.log;
//   - once a minute checks the chain itself and raises an alert when a played round has gone unsettled for more
//     than three minutes, when the keeper's balance is low, or when the keeper has been restarted;
//   - if RPC_FALLBACK is set and the keeper keeps dying, switches between the two RPC addresses.
// Alerts are printed as lines starting with ALERT. If TG_TOKEN and TG_CHAT are set they are also sent to that
// Telegram chat. Nothing is sent anywhere unless those two are set.
import { spawn } from "child_process";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const here = path.dirname(fileURLToPath(import.meta.url));

// Settings can live in keeper/.env (NAME=value lines) so a service can start this with no arguments. Values
// already in the environment win. That file holds the keeper key: it must never be inside the site folder.
try {
  for (const line of fs.readFileSync(path.join(here, ".env"), "utf8").split("\n")) {
    const m = line.replace("\r", "").match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* no file: the environment is used */ }

const DRY = process.argv.includes("--dry");
const rpcs = [process.env.RPC || "http://127.0.0.1:8545", process.env.RPC_FALLBACK].filter(Boolean);
let rpcAt = 0;
const GRID = process.env.GRID;
if (!GRID) { console.error("GRID is not set"); process.exit(1); }
const LOW = ethers.parseEther(process.env.LOW_BALANCE || "0.05");

fs.mkdirSync(path.join(here, "logs"), { recursive: true });
const stamp = () => new Date().toISOString();
const out = (line) => {
  const text = stamp().slice(11, 19) + " " + line;
  console.log(text);
  fs.appendFileSync(path.join(here, "logs", "keeper-" + stamp().slice(0, 10) + ".log"), text + "\n");
};

const lastAlert = new Map();
async function alert(kind, text) {
  const now = Date.now();
  // One of each kind every ten minutes at most. A low balance stays low until someone tops the wallet up, so that
  // one is repeated every six hours, not every ten minutes.
  if (now - (lastAlert.get(kind) || 0) < (kind === "balance" ? 6 * 3600000 : 10 * 60000)) return;
  lastAlert.set(kind, now);
  out("ALERT " + text);
  if (process.env.TG_TOKEN && process.env.TG_CHAT) {
    try {
      await fetch("https://api.telegram.org/bot" + process.env.TG_TOKEN + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: process.env.TG_CHAT, text: "Keeper: " + text }), signal: AbortSignal.timeout(8000) });
    } catch (e) { out("alert not delivered: " + (e.message || e)); }
  }
}

let child = null, starts = 0, quick = 0, startedAt = 0;
function start() {
  startedAt = Date.now();
  starts++;
  const env = { ...process.env, RPC: rpcs[rpcAt] };
  child = spawn(process.execPath, [path.join(here, "keeper.mjs"), ...(DRY ? [] : ["--live", "--yes"])], { env, stdio: ["ignore", "pipe", "pipe"] });
  out("supervisor: keeper started, pid " + child.pid + ", rpc " + rpcAt);
  const pipe = (s) => { let buf = ""; s.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trimEnd(); buf = buf.slice(i + 1); if (l) out(l.replace(/^\d\d:\d\d:\d\d /, "")); } }); };
  pipe(child.stdout); pipe(child.stderr);
  child.on("exit", (code) => {
    const lived = Date.now() - startedAt;
    quick = lived < 30000 ? quick + 1 : 0;
    out("supervisor: keeper exited with code " + code + " after " + Math.round(lived / 1000) + " s");
    if (starts > 1 || code !== 0) alert("restart", "the keeper stopped (code " + code + ") and is being started again");
    if (quick >= 3 && rpcs.length > 1) { rpcAt = (rpcAt + 1) % rpcs.length; quick = 0; out("supervisor: switching RPC"); }
    setTimeout(start, Math.min(60000, 3000 * Math.max(1, quick)));
  });
}

const abi = [
  "function genesis() view returns (uint256)", "function keeper() view returns (address)",
  "function rounds(uint256) view returns (uint128 total, uint128 paid, uint128 fee, uint128 jackpotPaid, uint8 winner, uint8 top, uint8 state, uint8 paidTiles, uint16 feeBps, uint16 jackpotShareBps, uint32 jackpotOdds, uint16 jackpotMult, uint16 winMult, uint32 players, uint64 winOpen, uint64 winClose)"
];
let genesis = null;
async function watch() {
  for (let i = 0; i < rpcs.length; i++) {
    try {
      const provider = new ethers.JsonRpcProvider(rpcs[(rpcAt + i) % rpcs.length], undefined, { staticNetwork: true });
      const grid = new ethers.Contract(GRID, abi, provider);
      if (genesis === null) genesis = Number(await grid.genesis());
      const cur = Math.floor((Date.now() / 1000 - genesis) / 60);
      // Round r is decided by minute r+1, which ends at genesis + (r+2) minutes. Three minutes of grace after that.
      const late = [];
      for (let r = cur - 5; r >= Math.max(0, cur - 12); r--) { const R = await grid.rounds(r); if (Number(R.state) === 0 && R.total > 0n) late.push(r); }
      if (late.length) await alert("late", "round" + (late.length > 1 ? "s " : " ") + late.join(", ") + " played and still unsettled after three minutes");
      const k = await grid.keeper();
      const bal = await provider.getBalance(k);
      if (!DRY && bal < LOW) await alert("balance", "keeper wallet holds " + ethers.formatEther(bal) + " HYPE, top it up");
      return;
    } catch (e) { if (i === rpcs.length - 1) await alert("rpc", "cannot read the chain: " + (e.shortMessage || e.message || e)); }
  }
}

const stop = () => { out("supervisor: stopping"); if (child) child.removeAllListeners("exit"), child.kill(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
start();
setInterval(watch, 60000);
