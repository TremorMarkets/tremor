// GET /api/table?c=<code>   One table, its members and its host's bond.
//   { open: true, table: { code, name, host, created_at, bond, bond_wei, notice, notice_wei, earning, members: [{ wallet, joined_at }] } }
//   `bond` and `notice` are whole tokens; `earning` is bond >= bondTokens. 400 bad code, 404 no such table.
// { open: false } when tables are not open.
"use strict";
const T = require("./_tables");
const db = require("./_db");

module.exports = async (req, res) => {
  try {
    if (T.gate(req, res, ["GET"])) return;
    const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
    const c = String(q.c || "");
    if (!T.CODE.test(c)) return T.send(res, 400, { error: "c must be a table code" }, "public, s-maxage=10");
    const t = await db.query("select id, code, name, host, created_at from tables where code = $1", [c]);
    if (!t.rowCount) return T.send(res, 404, { error: "no such table" }, "public, s-maxage=10");
    const row = t.rows[0];
    const m = await db.query("select wallet, joined_at from members where table_id = $1 order by joined_at, wallet", [row.id]);
    const [bond, notice] = await Promise.all([T.bondOf(row.host), T.noticeOf(row.host)]);
    return T.send(res, 200, {
      open: true,
      table: {
        code: row.code, name: row.name, host: row.host, created_at: row.created_at,
        bond: T.whole(bond), bond_wei: bond.toString(), notice: T.whole(notice), notice_wei: notice.toString(), earning: T.earning(bond),
        members: m.rows
      }
    }, "public, s-maxage=10");
  } catch (e) { return T.fail(res, e); }
};
