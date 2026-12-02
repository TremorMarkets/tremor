// POST /api/join   Join a table. Body { code, wallet, time, signature }: the wallet's own signature (personal_sign) of
// joinMessage({ code, wallet, chain, time }) in _tables.js. The first join wins, for ever.
//   201 { open: true, member: { wallet, joined_at, table: { code, name, host } } }
//   400 bad input, 401 bad or old signature, 403 the host of that table or a table whose host's bond is under the
//   setting, 404 no such table, 409 already at a table.
// 503 when tables are not open.
"use strict";
const T = require("./_tables");
const db = require("./_db");

module.exports = async (req, res) => {
  try {
    if (T.gate(req, res, ["POST"])) return;
    const b = T.readBody(req, res);
    if (!b) return;
    if (typeof b.code !== "string" || !T.CODE.test(b.code)) return T.bad(res, 400, "code must be a table code");
    if (typeof b.wallet !== "string" || !T.ADDR.test(b.wallet)) return T.bad(res, 400, "wallet must be a wallet address");
    const time = T.cleanTime(b.time);
    if (time === null) return T.bad(res, 400, "time must be unix seconds");
    if (typeof b.signature !== "string" || !T.SIG.test(b.signature)) return T.bad(res, 400, "signature must be a 65 byte hex signature");
    const wallet = b.wallet.toLowerCase();
    if (!T.freshTime(time)) return T.bad(res, 401, "the signed time is more than 10 minutes from the server's clock");
    const message = T.joinMessage({ code: b.code, wallet, time });
    if (!T.signedBy(message, b.signature, wallet)) return T.bad(res, 401, "the signature is not the wallet's signature of the join message");

    const t = await db.query("select id, code, name, host, closed_at from tables where code = $1", [b.code]);
    if (!t.rowCount) return T.bad(res, 404, "no such table");
    const table = t.rows[0];
    if (table.closed_at) return T.bad(res, 403, "this table is closed");
    if (table.host === wallet) return T.bad(res, 403, "the host of a table is not a member of it");
    // A table takes members only while its host's bond is at least the setting (the spec, "When a table takes members").
    const bond = await T.bondOf(table.host);
    if (!T.earning(bond)) return T.bad(res, 403, "this table is not taking members: its host's bond is under " + T.bondTokens() + " tokens");
    // The wallet is the key, so two joins at once cannot both win.
    const ins = await db.query("insert into members (wallet, table_id, signature, message) values ($1, $2, $3, $4) on conflict (wallet) do nothing returning wallet, joined_at",
      [wallet, table.id, b.signature, message]);
    if (!ins.rowCount) return T.bad(res, 409, "this wallet is already at a table");
    return T.send(res, 201, { open: true, member: { ...ins.rows[0], table: { code: table.code, name: table.name, host: table.host } } });
  } catch (e) { return T.fail(res, e); }
};
