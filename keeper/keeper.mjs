// Keeper: posts each round's candle prices and the card (markets and usual moves) to the Grid contract.
//
//   node keeper/keeper.mjs                      dry run: reads everything, prints what it would send
//   node keeper/keeper.mjs --live --yes         sends transactions (needs GRID, RPC, KEEPER_KEY in the environment)
//
// What it can send: settle, voidRound, setCard, and payTreasury (which anyone can call). Settle decides who is paid, so this key is trusted and must be kept
// like money. Rules it follows:
//   - a minute is posted only when it is final: Hyperliquid already shows a later candle for every market, or the
//     same prices were read twice at least 20 seconds apart;
//   - a missing answer is never treated as "no move" and never voids a round; it is retried on the next tick;
//   - one failing round does not hold up the others; a round it cannot settle for 50 minutes is voided so players
//     are refunded; a tick that overruns two minutes exits the process so a service wrapper restarts it.
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { topMarkets, candles, toE8, winnerOf } from "./hl.mjs";
import { makeHistory } from "./history.mjs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const ABI = require("../contracts/artifacts/contracts/Grid.sol/Grid.json").abi;

const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const GRID = process.env.GRID;
const KEY = process.env.KEEPER_KEY;
const OFFSET = Number(process.env.OFFSET_S || 10);       // main tick, seconds into each minute
const RECHECK = Number(process.env.RECHECK_S || 35);     // second look for rounds that were not final at the main tick
const CARD_EVERY = Number(process.env.CARD_EVERY || 5);  // rounds between usual move refreshes (was 60 until 1 Dec 2026)
const WINDOW_MIN = 60;                                   // minutes of candles read per market per sweep
const GAS = { settle: 1500000n, void: 400000n, card: 3000000n, pay: 300000n };
const PAY_MIN = ethers.parseEther(process.env.PAY_MIN || "0.001"); // fees are sent on to the burn fund once this much waits

if (!GRID) { console.error("GRID is not set"); process.exit(1); }
if (LIVE && !KEY) { console.error("--live needs KEEPER_KEY"); process.exit(1); }

const provider = new ethers.JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const signer = KEY ? new ethers.Wallet(KEY, provider) : null;
const grid = new ethers.Contract(GRID, ABI, LIVE ? signer : provider);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const name = (b) => ethers.decodeBytes32String(b);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (e) => e.shortMessage || e.reason || e.message || String(e);

const genesis = Number(await grid.genesis());
const REFUND_AFTER = Number(await grid.REFUND_AFTER());
const nowS = () => Date.now() / 1000;
const nowRound = () => Math.floor((nowS() - genesis) / 60);
log(LIVE ? "LIVE" : "DRY RUN", "grid", GRID, "genesis", new Date(genesis * 1000).toISOString(), "keeper", signer ? signer.address : "(none)");

// ---------------------------------------------------------------- price memory
// The last hour of candles per market and 24 hours of moves per market live in history.mjs, with the rule that a
// usual move is never computed from history with a hole in it.
const H = makeHistory({ candles, windowMin: WINDOW_MIN, log });
const { recent, loadQueue, sweep, loadHistory, queueLoad, fullDay, usualMove } = H;

/** Open and close of one market for the minute starting at tMs, or "dead" when it has not traded for 30 minutes. */
function priceFor(coin, tMs) {
  const rec = recent.get(coin);
  if (!rec) throw new Error("no fresh prices for " + coin);
  const later = rec.lastT > tMs;
  const hit = rec.map.get(tMs);
  if (hit) return { open: toE8(hit.o), close: toE8(hit.c), later };
  let prevT = 0;
  for (const t of rec.map.keys()) if (t < tMs && t > prevT) prevT = t;
  if (prevT && prevT >= tMs - 30 * 60000) { const p = toE8(rec.map.get(prevT).c); return { open: p, close: p, later, quiet: true }; }
  if (rec.from <= tMs - 30 * 60000) return "dead";
  throw new Error("window does not reach back far enough for " + coin);
}

// ---------------------------------------------------------------- settle
const firstRead = new Map(); // round -> { key, at }  for the "same prices twice" rule
const failing = new Map();   // round -> first failure time
const cardNames = new Map(); // card index -> { coins, caps }

async function cardOf(r) {
  const idx = Number(await grid.cardIndexFor(r));
  if (!cardNames.has(idx)) { const c = await grid.cardFor(r); cardNames.set(idx, { coins: c.coins.map(name), caps: c.handicaps.map(Number) }); }
  return cardNames.get(idx);
}

// The nonce is counted here. The provider caches the account's transaction count for a moment, so asking it again
// straight after a send returns the old number and the next transaction is refused.
let nextNonce = null;
async function send(what, fn) {
  if (!LIVE) { log("dry:", what); return; }
  if (nextNonce === null) nextNonce = await provider.getTransactionCount(signer.address, "pending");
  let tx;
  try { tx = await fn(nextNonce); } catch (e) { nextNonce = null; throw e; }
  nextNonce++;
  try {
    const rc = await tx.wait(1, 45000);
    log(what, "ok", tx.hash, "gas", String(rc.gasUsed));
  } catch (e) { nextNonce = null; throw e; }
}

/** Returns true when the round needs another look later this minute. */
async function settleRound(r) {
  const R = await grid.rounds(r);
  if (Number(R.state) !== 0 || R.total === 0n) { firstRead.delete(r); failing.delete(r); return false; }
  const end = genesis + (r + 2) * 60;
  const age = nowS() - end;
  if (age < 0) return false;
  if (age >= REFUND_AFTER - 45) { await send("void round " + r + " (too old to settle)", (nonce) => grid.voidRound(r, { gasLimit: GAS.void, nonce })); return false; }
  const first = failing.get(r);
  if (first && Date.now() - first > 50 * 60000) { await send("void round " + r + " (failed for 50 minutes)", (nonce) => grid.voidRound(r, { gasLimit: GAS.void, nonce })); return false; }

  const card = await cardOf(r);
  const missing = card.coins.filter((c) => !recent.has(c));
  if (missing.length) await sweep(missing);
  const tMs = (genesis + (r + 1) * 60) * 1000;
  const opens = [], closes = [];
  let allLater = true, dead = null, quiet = null;
  for (const c of card.coins) {
    const p = priceFor(c, tMs);
    if (p === "dead") { dead = c; break; }
    opens.push(p.open); closes.push(p.close);
    if (!p.later) allLater = false;
    if (p.quiet && !p.later) quiet = c; // no candle for the race minute and none after it yet
  }

  const key = dead ? "dead:" + dead : opens.join() + "|" + closes.join();
  const seen = firstRead.get(r);
  if (!seen || seen.key !== key) firstRead.set(r, { key, at: Date.now() });
  const twice = seen && seen.key === key && Date.now() - seen.at >= (dead ? 60000 : 20000);
  if (dead) {
    if (!twice) { log("round", r, dead, "has not traded for 30 minutes, checking again"); return true; }
    await send("void round " + r + " (" + dead + " is not trading)", (nonce) => grid.voidRound(r, { gasLimit: GAS.void, nonce }));
    return false;
  }
  // A market with no candle for the race minute is posted as flat. While it has no later candle either, a candle
  // that is merely late would look the same, so the result waits until the market trades again or three minutes
  // have passed since the race.
  if (quiet && age < 180) { log("round", r, quiet, "has no candle for the race minute and none after it yet, waiting"); return true; }
  if (!allLater && !twice && age < 600) { log("round", r, "prices not final yet"); return true; }

  const { winner, best } = winnerOf(opens, closes, card.caps);
  log("round", r, "pot", ethers.formatEther(R.total), best === 0n ? "every market flat" : "winner " + card.coins[winner]);
  await send("settle round " + r, (nonce) => grid.settle(r, opens, closes, { gasLimit: GAS.settle, nonce }));
  firstRead.delete(r); failing.delete(r);
  return false;
}

// ---------------------------------------------------------------- card
let candidates = null, candidatesAt = 0;
const dayOf = (ms) => Math.floor(ms / 86400000);

async function refreshCard() {
  const cur = nowRound();
  const sec = nowS() % 60;
  if (sec > 40) return;                                   // keep the window end and the send in the same minute
  const latest = await grid.cardFor(cur + 1400);          // the newest card, queued or in force
  const latestFrom = Number(latest.fromRound);
  if (latestFrom > cur) return;                           // one is already queued
  // A card posted now starts three rounds from now. Post when that start is CARD_EVERY rounds after the last card's
  // start (the earlier test compared against now, which made the gap eight rounds, not five).
  if (cur + 3 - latestFrom < CARD_EVERY) return;
  const endMs = Math.floor(Date.now() / 60000) * 60000;   // the usual move window ends on this minute edge
  let coins = latest.coins.map(name);

  // Once a day (UTC) the market list is rebuilt from the most traded markets that have a full day of history.
  // Compare today with the day the latest card was POSTED (three rounds before it starts). Comparing with the day it
  // starts missed midnight once cards came every five minutes: the 23:58 card already starts on the new day.
  const rotate = dayOf(Date.now()) !== dayOf((genesis + (latestFrom - 3) * 60) * 1000);
  if (rotate) {
    if (!candidates || Date.now() - candidatesAt > 30 * 60000) { candidates = await topMarkets(40); candidatesAt = Date.now(); }
    const pool = candidates.slice(0, 32);
    pool.forEach(queueLoad);                              // loads a market we do not hold, or hold with a hole
    const waiting = pool.filter((c) => loadQueue.includes(c) || !H.hist.has(c)).length;
    if (waiting > 0) { log("market list: waiting for history on", waiting, "markets"); return; }
    // Candidates that are not on the current card are not swept each minute. Bring them up to date before they are
    // judged, or a day old history would pass for a quiet market.
    const late = H.behind(pool, endMs);
    if (late.length) await sweep(late);
    const ready = candidates.filter((c) => fullDay(c, endMs));
    if (ready.length >= 25) coins = ready.slice(0, 25);
  }
  for (const c of coins) if (!fullDay(c, endMs)) { queueLoad(c); if (!H.hist.has(c)) { log("usual moves: waiting for history on", c); return; } }
  const short = coins.filter((c) => !fullDay(c, endMs));
  if (short.length) { log("usual moves: under a day of history for", short.join(","), "- keeping the current card"); return; }

  const caps = coins.map((c) => usualMove(c, endMs));
  const from = nowRound() + 3;
  log("card from round", from, "window end", new Date(endMs).toISOString(), coins.map((c, i) => c + " " + (caps[i] / 1e4).toFixed(2)).join(" | "));
  await send("set card", (nonce) => grid.setCard(from, coins.map((c) => ethers.encodeBytes32String(c)), caps, { gasLimit: GAS.card, nonce }));
}

// ---------------------------------------------------------------- loop
let cursor = Math.max(-1, nowRound() - 62); // every round at or below this is finished
let busySince = 0, ticks = 0, wantRecheck = false;

async function tick(kind) {
  if (busySince) {
    if (Date.now() - busySince > 120000) { log("tick overran two minutes, exiting for a restart"); process.exit(2); }
    return;
  }
  if (kind === "recheck" && !wantRecheck) return;
  busySince = Date.now();
  nextNonce = null;
  try {
    // Newest round whose measuring minute ended about OFFSET seconds ago. One second of slack: a timer can fire a
    // few milliseconds early, and without the slack that tick would miss its round and settle it a minute late.
    const last = Math.floor((nowS() + 1 - OFFSET - genesis) / 60) - 2;
    const open = [];
    let contiguous = true;
    for (let r = cursor + 1; r <= last; r++) {
      const R = await grid.rounds(r);
      const done = Number(R.state) !== 0 || R.total === 0n;
      if (done && contiguous) cursor = r; else if (!done) { contiguous = false; open.push(r); }
    }
    const current = await cardOf(nowRound());
    if (kind === "main" || open.length) await sweep(current.coins);
    wantRecheck = false;
    for (const r of open) {
      try { if (await settleRound(r)) wantRecheck = true; }
      catch (e) { if (!failing.has(r)) failing.set(r, Date.now()); log("round", r, "error", errText(e)); }
    }
    if (kind === "main") {
      for (let k = 0; k < 4 && loadQueue.length; k++) {
        const c = loadQueue.shift();
        try { await loadHistory(c); } catch (e) { log("history load failed for", c, errText(e)); }
      }
      try { await refreshCard(); } catch (e) { log("card error", errText(e)); }
      // Fees wait in the game until someone sends them on to the burn fund. Do that every ten minutes when there
      // is something worth the gas, so the burn fund's balance shows what the game has earned.
      if (ticks % 10 === 5) {
        try {
          const owed = await grid.treasuryOwed();
          if (owed >= PAY_MIN) { log("fees waiting", ethers.formatEther(owed), "- sending them to the burn fund"); await send("pay treasury", (nonce) => grid.payTreasury({ gasLimit: GAS.pay, nonce })); }
        } catch (e) { log("fee payout error", errText(e)); }
      }
      if (++ticks % 30 === 1 && signer) {
        const bal = await provider.getBalance(signer.address);
        if (bal < ethers.parseEther("0.02")) log("LOW BALANCE: keeper holds", ethers.formatEther(bal));
      }
      if (ticks % 60 === 0) H.prune();
      if (ticks % 3 === 0 && !loadQueue.length) saveState();
    }
  } catch (e) { log("tick error", errText(e)); }
  busySince = 0;
}

// The usual moves need a day of minutes per market. After a restart the day held before is taken back from a file,
// so cards carry on within a minute. Whatever is missing is read four markets a minute, well inside the rate limit
// (a cold start takes about seven minutes; races are settled all the while on the card already on chain).
const STATE = process.env.STATE_FILE || new URL("./state/history-" + GRID.toLowerCase() + ".json", import.meta.url);
try { const kept = H.restore(JSON.parse(fs.readFileSync(STATE, "utf8"))); log("history: took back", kept, "markets from the last run"); }
catch (e) { log("history: nothing saved from a last run, reading the day again"); }
function saveState() {
  try {
    const file = typeof STATE === "string" ? STATE : fileURLToPath(STATE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(H.dump()));
    fs.renameSync(file + ".tmp", file);
  } catch (e) { log("history: could not save", errText(e)); }
}
(await cardOf(nowRound())).coins.forEach(queueLoad);

function schedule(kind, second, after = 0) {
  const now = nowS();
  let next = Math.ceil((now - genesis - second) / 60) * 60 + genesis + second;
  if (next <= after) next += 60; // never aim at the same second twice
  setTimeout(async () => { await tick(kind); schedule(kind, second, next); }, Math.max(250, (next - now) * 1000 + 100));
}
process.on("unhandledRejection", (e) => log("unhandled", errText(e)));
if (process.argv.includes("--once")) { await sleep(Math.max(0, (OFFSET - (nowS() % 60)) * 1000)); await tick("main"); process.exit(0); }
schedule("main", OFFSET);
schedule("recheck", RECHECK);
