// Shared logic for the tables endpoints (tables.js, table.js, join.js, member.js): the settings, the bond contract
// reads, name rules, codes, the two signed messages and the checks every POST goes through. Files that start with an
// underscore are not served as endpoints. Settings are read from the environment on each call, so a test can change them.
"use strict";
const crypto = require("crypto");
const { ethers } = require("ethers");
const C = require("./_chain");

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const SIG = /^0x[0-9a-fA-F]{130}$/;
const CODE = /^[a-z0-9]{8}$/;
const MAX_BODY = 2048;          // bytes, for every POST
const TIME_WINDOW = 600;        // seconds a signed message stays valid, either side of the server's clock
const UNIT = 10n ** 18n;        // the bond token has 18 decimals

const IFACE = new ethers.Interface(["function bondOf(address) view returns (uint256)", "function noticeOf(address) view returns (uint256)"]);

// ---------------------------------------------------------------- settings
function bondAddress() {
  const a = String(process.env.TABLE_BOND_ADDRESS || "").trim();
  return ADDR.test(a) ? a.toLowerCase() : "";
}
const isOpen = () => !!bondAddress();
function chainId() { const n = Number(process.env.TABLES_CHAIN_ID || 99901); return Number.isInteger(n) && n > 0 ? n : 99901; }
/** Bond needed to open a table, in whole tokens (a decimal string). */
function bondTokens() { const v = String(process.env.TABLES_BOND_TOKENS || "1000000").trim(); return /^[0-9]{1,15}$/.test(v) && BigInt(v) > 0n ? v : "1000000"; }
const bondWeiNeeded = () => BigInt(bondTokens()) * UNIT;
const whole = (wei) => (BigInt(wei) / UNIT).toString();

// ---------------------------------------------------------------- the bond contract
async function ethCall(data) {
  const params = [{ to: bondAddress(), data }, "latest"];
  if (!process.env.TABLES_RPC) return C.rpc("eth_call", params);
  const r = await fetch(process.env.TABLES_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params }), signal: AbortSignal.timeout(5000) });
  const j = await r.json();
  if (j.error) throw new Error("node: " + String(j.error.message || j.error.code).slice(0, 120));
  return j.result;
}
async function readUint(fn, address) {
  const out = await ethCall(IFACE.encodeFunctionData(fn, [address]));
  if (typeof out !== "string" || out.length < 66) throw new Error("the bond contract did not answer");
  return BigInt(out);
}
/** What the wallet has locked and counting as bond, in token base units (BigInt). */
const bondOf = (address) => readUint("bondOf", address);
/** What the wallet has under notice, in token base units (BigInt). */
const noticeOf = (address) => readUint("noticeOf", address);
const earning = (bondWei) => BigInt(bondWei) >= bondWeiNeeded();
/** The bonds of many wallets in one read where the chain has Multicall3 (the live chain); one by one elsewhere (tests).
 *  Returns an array of BigInt, or null where a read failed. */
async function bondsOf(addresses) {
  if (!addresses.length) return [];
  if (!process.env.TABLES_RPC) {
    try {
      const out = await C.multicall(addresses.map((a) => ({ to: bondAddress().slice(2), data: IFACE.encodeFunctionData("bondOf", [a]).slice(2) })));
      return out.map((hex) => (hex && hex.length >= 64 ? BigInt("0x" + hex.slice(0, 64)) : null));
    } catch (e) { /* fall through to single reads */ }
  }
  const res = [];
  for (let i = 0; i < addresses.length; i += 20) res.push(...(await Promise.all(addresses.slice(i, i + 20).map((a) => bondOf(a).catch(() => null)))));
  return res;
}

// ---------------------------------------------------------------- names and codes
/** Single spaces, trimmed. */
const normalizeName = (s) => String(s == null ? "" : s).replace(/ +/g, " ").trim();
/** Returns the clean name, or null when it breaks the rules: 3 to 24 characters, letters, digits and single spaces. */
function cleanName(s) {
  if (typeof s !== "string") return null;
  const n = normalizeName(s);
  return n.length >= 3 && n.length <= 24 && /^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(n) ? n : null;
}
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
function newCode() { let c = ""; for (let i = 0; i < 8; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)]; return c; }

// ---------------------------------------------------------------- signed messages (personal_sign, EIP-191)
// One line each, joined by a newline. The site and the tests build the text with these same functions.
function openMessage({ name, host, chain, time }) {
  return ["Tremor: open a table", "Name: " + name, "Host: " + String(host).toLowerCase(), "Chain: " + (chain == null ? chainId() : chain), "Time: " + time].join("\n");
}
function joinMessage({ code, wallet, chain, time }) {
  return ["Tremor: join a table", "Table: " + code, "Wallet: " + String(wallet).toLowerCase(), "Chain: " + (chain == null ? chainId() : chain), "Time: " + time].join("\n");
}
/** The time is whole seconds, within ten minutes of this server's clock. Returns the number or null. */
function cleanTime(t) {
  const n = typeof t === "string" && /^[0-9]{1,12}$/.test(t) ? Number(t) : t;
  return Number.isInteger(n) && n > 0 ? n : null;
}
const freshTime = (t) => Math.abs(Math.floor(Date.now() / 1000) - t) <= TIME_WINDOW;
/** True when `signature` is the wallet's own signature of `message`. */
function signedBy(message, signature, address) {
  try { return ethers.verifyMessage(message, signature).toLowerCase() === String(address).toLowerCase(); } catch (e) { return false; }
}

// ---------------------------------------------------------------- the endpoints' shared steps
const send = (res, code, obj, cache) => { res.setHeader("Cache-Control", cache || "no-store"); return res.status(code).json(obj); };
const bad = (res, code, error) => send(res, code, { error });

/** Every endpoint's first step. Returns true when the request was answered here. */
function gate(req, res, methods) {
  if (!methods.includes(req.method)) { res.setHeader("Allow", methods.join(", ")); bad(res, 405, "method not allowed"); return true; }
  if (!isOpen()) {
    if (req.method === "GET") send(res, 200, { open: false }, "public, s-maxage=15");
    else send(res, 503, { open: false, error: "tables are not open yet" });
    return true;
  }
  return false;
}

/** A POST body: JSON only, at most 2 KB, an object. Returns the object, or null when the request was answered here. */
function readBody(req, res) {
  const h = req.headers || {};
  const type = String(h["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") { bad(res, 415, "send application/json"); return null; }
  let b = req.body;
  const declared = Number(h["content-length"] || 0);
  const size = typeof b === "string" ? Buffer.byteLength(b) : b && typeof b === "object" ? Buffer.byteLength(JSON.stringify(b)) : 0;
  if (declared > MAX_BODY || size > MAX_BODY) { bad(res, 413, "the body is over " + MAX_BODY + " bytes"); return null; }
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== "object" || Array.isArray(b)) { bad(res, 400, "the body must be a JSON object"); return null; }
  return b;
}

/** Postgres unique violation: the name of the constraint, or "". */
const clash = (e) => (e && e.code === "23505" ? String(e.constraint || "unique") : "");

/** Any unexpected failure (database, node): a short 503, nothing internal. */
function fail(res, e) { C.fail(res, e && /postgres|connect|ECONN|password|database|ssl/i.test(String(e.message)) ? new Error("the database did not answer") : e); }

module.exports = {
  ADDR, SIG, CODE, MAX_BODY, TIME_WINDOW, UNIT,
  bondAddress, isOpen, chainId, bondTokens, bondWeiNeeded, whole,
  bondOf, bondsOf, noticeOf, earning,
  normalizeName, cleanName, newCode,
  openMessage, joinMessage, cleanTime, freshTime, signedBy,
  send, bad, gate, readBody, clash, fail
};
