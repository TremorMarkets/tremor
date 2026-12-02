// Applies db/schema.sql to a database. The URL is read from an environment variable, never from an argument, and is
// never printed.
//   DATABASE_URL=... node db/migrate.mjs            (uses DATABASE_URL)
//   node db/migrate.mjs MY_URL_VARIABLE             (uses the variable with that name)
// DB_SCHEMA, if set, is the schema the tables go in (it is created first).
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../site/", import.meta.url));
const { Client } = require("pg");

const name = process.argv[2] || "DATABASE_URL";
const url = process.env[name];
if (!url) { console.error("migrate: environment variable " + name + " is not set"); process.exit(1); }
const schema = process.env.DB_SCHEMA || "";
if (schema && !/^[a-z_][a-z0-9_]{0,40}$/.test(schema)) { console.error("migrate: DB_SCHEMA is not a plain name"); process.exit(1); }

const c = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
try {
  await c.connect();
  if (schema) { await c.query('create schema if not exists "' + schema + '"'); await c.query('set search_path to "' + schema + '"'); }
  await c.query(fs.readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  console.log("migrate: schema applied" + (schema ? " in " + schema : ""));
} catch (e) { console.error("migrate failed:", String((e && e.message) || e).replace(/postgres(ql)?:\/\/\S+/g, "[url]")); process.exitCode = 1; }
finally { await c.end().catch(() => {}); }
