// GET /api/member?a=<address>   Which table a wallet is at, and which table it hosts.
//   { open: true, address, member: { joined_at, table: { code, name, host } } | null, hosts: { code, name, created_at } | null }
// { open: false } when tables are not open.
"use strict";
const T = require("./_tables");
const db = require("./_db");

module.exports = async (req, res) => {
  try {
    if (T.gate(req, res, ["GET"])) return;
    const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
    const a = String(q.a || "");
    if (!T.ADDR.test(a)) return T.send(res, 400, { error: "a must be a wallet address" }, "public, s-maxage=10");
    const w = a.toLowerCase();
    const m = await db.query("select m.joined_at, t.code, t.name, t.host from members m join tables t on t.id = m.table_id where m.wallet = $1", [w]);
    const h = await db.query("select code, name, created_at from tables where host = $1", [w]);
    const r = m.rows[0];
    return T.send(res, 200, {
      open: true, address: w,
      member: r ? { joined_at: r.joined_at, table: { code: r.code, name: r.name, host: r.host } } : null,
      hosts: h.rows[0] || null
    }, "public, s-maxage=10");
  } catch (e) { return T.fail(res, e); }
};
