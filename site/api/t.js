// One function for every tables endpoint. The hosting plan counts functions, so the five handlers live in files that
// start with an underscore (helpers, not endpoints) and this file hands each request to the right one.
// vercel.json sends /api/tables, /api/table, /api/join, /api/member and /api/table-week here with `fn` set, and the
// local preview server (qa/serve.mjs) does the same.
"use strict";
const ROUTES = {
  tables: require("./_t_tables"),
  table: require("./_t_table"),
  join: require("./_t_join"),
  member: require("./_t_member"),
  "table-week": require("./_t_week")
};
module.exports = async (req, res) => {
  const fn = String((req.query && req.query.fn) || "");
  if (!Object.prototype.hasOwnProperty.call(ROUTES, fn)) { res.setHeader("Cache-Control", "no-store"); return res.status(404).json({ error: "no such endpoint" }); }
  return ROUTES[fn](req, res);
};
module.exports.ROUTES = Object.keys(ROUTES);
