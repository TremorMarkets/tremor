// A small helper around pg for the tables endpoints. One pool per function instance, reused between calls.
// DATABASE_URL is the connection string. DB_SCHEMA, if set, is put first on the search path so a test can run in
// its own schema. Files that start with an underscore are not served as endpoints.
"use strict";

let pool = null, poolUrl = "", poolSchema = "";

function getPool() {
  const url = process.env.DATABASE_URL || "", schema = process.env.DB_SCHEMA || "";
  if (!url) throw new Error("the database is not set up");
  if (schema && !/^[a-z_][a-z0-9_]{0,40}$/.test(schema)) throw new Error("DB_SCHEMA is not a plain name");
  if (pool && poolUrl === url && poolSchema === schema) return pool;
  if (pool) pool.end().catch(() => {});
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 5000 });
  pool.on("error", () => {}); // an idle client dropped by the server is replaced on the next call
  // The search_path query is queued ahead of anything the caller asks for on that connection.
  if (schema) pool.on("connect", (client) => { client.query('set search_path to "' + schema + '"').catch(() => {}); });
  poolUrl = url; poolSchema = schema;
  return pool;
}

/** query(text, params): parameterised SQL only. Returns the pg result (rows, rowCount). */
function query(text, params) { return getPool().query(text, params || []); }

/** Close the pool (tests, scripts). */
async function close() { if (pool) { const p = pool; pool = null; await p.end().catch(() => {}); } }

module.exports = { query, close };
