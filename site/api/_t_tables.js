// /api/tables
//   GET   The open tables (a closed table is left out), newest first, at most 100:
//         { open: true, bondTokens, tables: [{ code, name, host, created_at, members, bond, bond_wei, earning }] }
//         `bond` is what the host has locked in the bond contract, in whole tokens; `earning` is bond >= bondTokens.
//   POST  Open a table. Body { name, host, time, signature }: the host's own signature (personal_sign) of
//         openMessage({ name, host, chain, time }) in _tables.js. Answers 201 { open: true, table: {...} }.
//         400 bad input, 401 bad or old signature, 403 bond too small, 409 host has a table / name taken.
// When TABLE_BOND_ADDRESS is not set tables are not open: GET answers { open: false }, POST answers 503.
"use strict";
const T = require("./_tables");
const db = require("./_db");

async function list(res) {
  const { rows } = await db.query(
    "select t.code, t.name, t.host, t.created_at, (select count(*) from members m where m.table_id = t.id)::int as members from tables t where t.closed_at is null order by t.created_at desc, t.id desc limit 100");
  // The bonds are read from the chain in one go. A read that fails shows as an unknown bond that is not earning.
  const out = rows.map((r) => ({ ...r, bond: null, bond_wei: null, earning: false }));
  const bonds = await T.bondsOf(out.map((r) => r.host));
  out.forEach((r, i) => { const b = bonds[i]; if (b !== null && b !== undefined) { r.bond = T.whole(b); r.bond_wei = b.toString(); r.earning = T.earning(b); } });
  return T.send(res, 200, { open: true, bondTokens: T.bondTokens(), tables: out }, "public, s-maxage=15");
}

async function open(req, res) {
  const b = T.readBody(req, res);
  if (!b) return;
  const name = T.cleanName(b.name);
  if (!name) return T.bad(res, 400, "name must be 3 to 24 letters, digits and spaces");
  if (typeof b.host !== "string" || !T.ADDR.test(b.host)) return T.bad(res, 400, "host must be a wallet address");
  const time = T.cleanTime(b.time);
  if (time === null) return T.bad(res, 400, "time must be unix seconds");
  if (typeof b.signature !== "string" || !T.SIG.test(b.signature)) return T.bad(res, 400, "signature must be a 65 byte hex signature");
  const host = b.host.toLowerCase();
  if (!T.freshTime(time)) return T.bad(res, 401, "the signed time is more than 10 minutes from the server's clock");
  const message = T.openMessage({ name, host, time });
  if (!T.signedBy(message, b.signature, host)) return T.bad(res, 401, "the signature is not the host's signature of the open message");

  const had = await db.query("select 1 from tables where host = $1", [host]);
  if (had.rowCount) return T.bad(res, 409, "this wallet already has a table");
  const taken = await db.query("select 1 from tables where lower(name) = lower($1)", [name]);
  if (taken.rowCount) return T.bad(res, 409, "that name is taken");

  const bond = await T.bondOf(host);
  if (bond < T.bondWeiNeeded()) return T.bad(res, 403, "the host's bond is under " + T.bondTokens() + " tokens");

  for (let n = 0; n < 5; n++) {
    try {
      const { rows } = await db.query("insert into tables (code, name, host) values ($1, $2, $3) returning code, name, host, created_at", [T.newCode(), name, host]);
      return T.send(res, 201, { open: true, table: { ...rows[0], members: 0, bond: T.whole(bond), bond_wei: bond.toString(), earning: T.earning(bond) } });
    } catch (e) {
      const k = T.clash(e);
      if (!k) throw e;
      if (/code/.test(k)) continue; // the code was taken a moment ago: draw another
      return T.bad(res, 409, /host/.test(k) ? "this wallet already has a table" : "that name is taken");
    }
  }
  return T.bad(res, 503, "could not make a table code, try again");
}

module.exports = async (req, res) => {
  try {
    if (T.gate(req, res, ["GET", "POST"])) return;
    return req.method === "GET" ? await list(res) : await open(req, res);
  } catch (e) { return T.fail(res, e); }
};
