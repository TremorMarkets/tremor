// Shared helpers for the read-only endpoints (state.js, stats.js). No dependencies: the few calls the game needs are
// encoded by hand, and every function selector below was produced with ethers and is checked again by
// qa/api-selectors.mjs. Files that start with an underscore are not served as endpoints.
"use strict";

const PUBLIC_RPC = "https://rpc.elysium.kinetiq.xyz";
// The live contracts (deploy-99901.json). Environment values win, so a rehearsal deployment needs no code change.
const GRID = (process.env.GRID_ADDRESS || "0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d").toLowerCase();
const BURN = (process.env.BURN_ADDRESS || "0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B").toLowerCase();
const MULTI = "0xca11bde05977b3631167028862be2a173976ca11";

const SEL = {
  rounds: "8c65c81f", tilesOf: "3f0a85e0", paysOf: "12df533f", cardFor: "bde22ddc", jackpot: "6b31ee01",
  feeBps: "24a9d853", jackpotShareBps: "c0395821", jackpotOdds: "19eebf95", jackpotMult: "8f80a7f8", winMult: "d82cde63",
  minStake: "375b3c0a", maxPot: "0d96dcc8", paused: "5c975abb", genesis: "a7f0b3de", REFUND_AFTER: "19f2ed4d",
  burnBps: "53deb3d6", burnReserve: "bf16257a", totalSpent: "fb346eab", totalBurned: "d89135cd", token: "fc0c546a", tokenDeadline: "60762c54",
  aggregate3: "82ad56cb", blockTime: "0f28c97d", blockNumber: "42cbb15c"
};
// topic 0 of the two events that close a round
const TOPIC = {
  settled: "0x91bf01dc0254409362d49177b9e35d058fd9ad85f61282b204925b6e74275d2c",
  voided: "0x1d030e20b51999a7476e5c999d703819ed26a785c0e3cd4d2d9af6bb74a34fc8"
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rpcUrl = () => process.env.ELYSIUM_RPC || PUBLIC_RPC;

// One JSON-RPC call, to the keyed endpoint first and to the public node on the second try. A refusal for rate (-32017, 429), a network error or a server error is tried once more after a
// short wait. Anything else, such as a reverted call, is a real answer and is thrown at once.
async function rpc(method, params) {
  let last;
  for (let n = 0; n < 2; n++) {
    try {
      const r = await fetch(n === 0 ? rpcUrl() : PUBLIC_RPC, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(5000)
      });
      if (r.status === 429 || r.status === 401 || r.status === 402 || r.status === 403 || r.status >= 500) throw Object.assign(new Error("node answered " + r.status), { retry: true });
      const j = await r.json();
      if (j && j.error) {
        const limited = j.error.code === -32017 || j.error.code === 429 || /rate limit|too many|limit exceeded/i.test(String(j.error.message || ""));
        throw Object.assign(new Error("node: " + String(j.error.message || j.error.code).slice(0, 120)), { retry: limited });
      }
      return j.result;
    } catch (e) {
      last = e;
      // A network error or timeout has no flag and is tried again. A node answer carries its own verdict.
      const again = e && typeof e.retry === "boolean" ? e.retry : true;
      if (n === 0 && again) { await sleep(250 + Math.floor(Math.random() * 150)); continue; }
      break;
    }
  }
  throw last;
}

// ---------------------------------------------------------------- encoding
const w = (n) => BigInt(n).toString(16).padStart(64, "0");
const call = (to, sel, ...args) => ({ to: to.slice(2).toLowerCase(), data: sel + args.map(w).join("") });

/** aggregate3 of calls that must all succeed. Returns one hex string (no 0x) per call. */
async function multicall(calls) {
  if (!calls.length) return [];
  const tuples = calls.map((c) => {
    const len = c.data.length / 2;
    const body = c.data.padEnd(Math.ceil(len / 32) * 64, "0");
    return w("0x" + c.to) + w(0) + w(0x60) + w(len) + body;
  });
  let off = calls.length * 32;
  const offsets = tuples.map((t) => { const o = off; off += t.length / 2; return w(o); });
  const data = "0x" + SEL.aggregate3 + w(0x20) + w(calls.length) + offsets.join("") + tuples.join("");
  const out = await rpc("eth_call", [{ to: MULTI, data }, "latest"]);
  const hex = out.slice(2);
  const at = (byte) => Number(BigInt("0x" + hex.slice(byte * 2, byte * 2 + 64)));
  const arr = at(0), n = at(arr);
  if (n !== calls.length) throw new Error("multicall answered " + n + " of " + calls.length);
  const res = [];
  for (let i = 0; i < n; i++) {
    const el = arr + 32 + at(arr + 32 + i * 32);
    if (at(el) !== 1) throw new Error("a call in the multicall failed");
    const b = el + at(el + 32), len = at(b);
    res.push(hex.slice((b + 32) * 2, (b + 32 + len) * 2));
  }
  return res;
}

// ---------------------------------------------------------------- decoding
const word = (hex, i) => BigInt("0x" + hex.slice(i * 64, i * 64 + 64));
const words = (hex, from, n) => { const o = []; for (let i = 0; i < n; i++) o.push(word(hex, from + i)); return o; };
const str = (v) => v.toString();

/** rounds(r): sixteen words. Big amounts stay BigInt, small fields are numbers. */
function decodeRound(round, hex) {
  const v = words(hex, 0, 16);
  return {
    round, total: v[0], paid: v[1], fee: v[2], jackpotPaid: v[3], winner: Number(v[4]), top: Number(v[5]), state: Number(v[6]),
    paidTiles: Number(v[7]), feeBps: Number(v[8]), jackpotShareBps: Number(v[9]), jackpotOdds: Number(v[10]), jackpotMult: Number(v[11]),
    winMult: Number(v[12]), players: Number(v[13]), winOpen: v[14], winClose: v[15]
  };
}
/** The same with every big number as a decimal string, for JSON. */
const roundJson = (o) => ({
  round: o.round, total: str(o.total), paid: str(o.paid), fee: str(o.fee), jackpotPaid: str(o.jackpotPaid), winner: o.winner, top: o.top,
  state: o.state, paidTiles: o.paidTiles, feeBps: o.feeBps, jackpotShareBps: o.jackpotShareBps, jackpotOdds: o.jackpotOdds,
  jackpotMult: o.jackpotMult, winMult: o.winMult, players: o.players, winOpen: str(o.winOpen), winClose: str(o.winClose)
});
const decodeTiles = (hex) => words(hex, 0, 25);
/** cardFor(r): fromRound, 25 market names (bytes32, ASCII, right padded), 25 handicaps. */
function decodeCard(hex) {
  const coins = [];
  for (let i = 0; i < 25; i++) {
    const b = hex.slice((1 + i) * 64, (2 + i) * 64);
    let s = "";
    for (let k = 0; k < 64; k += 2) { const c = parseInt(b.slice(k, k + 2), 16); if (!c) break; s += String.fromCharCode(c); }
    coins.push(s);
  }
  return { fromRound: Number(word(hex, 0)), coins, handicaps: words(hex, 26, 25).map(str) };
}

function fail(res, e) {
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({ error: String((e && e.message) || e || "the node did not answer").slice(0, 200) });
}

module.exports = { GRID, BURN, MULTI, SEL, TOPIC, rpc, call, multicall, w, word, words, str, decodeRound, roundJson, decodeTiles, decodeCard, fail, sleep };
