// The SQL that tables-week.mjs and tables-pay.mjs write with, in one place so qa/tables/ledger-db-test.mjs runs the
// same statements. Each function takes `q(text, params)`, which returns { rows, rowCount } like pg does.
// Every write here is safe to repeat.

/** Open tables (not closed) and their members: [{ id, code, name, host, created (unix seconds), members: [wallet] }]. */
export async function loadOpenTables(q) {
  const t = await q("select id, code, name, host, extract(epoch from created_at)::bigint as created from tables where closed_at is null order by id", []);
  const m = await q("select wallet, table_id from members order by table_id, wallet", []);
  return t.rows.map((r) => ({ ...r, id: Number(r.id), created: Number(r.created), members: m.rows.filter((x) => Number(x.table_id) === Number(r.id)).map((x) => x.wallet) }));
}

/** One table by its code, or null. */
export async function tableByCode(q, code) {
  const r = await q("select id, code, name, host, closed_at from tables where code = $1", [code]);
  return r.rowCount ? { ...r.rows[0], id: Number(r.rows[0].id) } : null;
}

/** Write one table's week. Running it again for the same table and week replaces the figures, it never adds a row.
 *  Amounts are BigInt or decimal strings. Returns the statement's id. */
export async function upsertStatement(q, s) {
  const r = await q(
    `insert into statements (table_id, week_start, credited_wei, covered_wei, kickback_wei, kickback_tokens, hype_spent_wei, tokens_burned, scale_ppm)
     values ($1, $2::date, $3, $4, $5, $6, $7, $8, $9)
     on conflict (table_id, week_start) do update set
       credited_wei = excluded.credited_wei, covered_wei = excluded.covered_wei, kickback_wei = excluded.kickback_wei,
       kickback_tokens = excluded.kickback_tokens, hype_spent_wei = excluded.hype_spent_wei, tokens_burned = excluded.tokens_burned,
       scale_ppm = excluded.scale_ppm, computed_at = now()
     returning id`,
    [s.tableId, s.weekStart, String(s.credited), String(s.covered), String(s.kickbackHype), String(s.kickbackTokens), String(s.hypeSpent), String(s.tokensBurned), Number(s.scalePpm)]
  );
  return Number(r.rows[0].id);
}

/** Record a payment the owner made. { status: "recorded" | "already-recorded" | "no-statement", id }.
 *  A transaction hash is recorded once, whatever the table or week. */
export async function insertPayment(q, { code, weekStart, txHash, amountTokens }) {
  const st = await q("select s.id from statements s join tables t on t.id = s.table_id where t.code = $1 and s.week_start = $2::date", [code, weekStart]);
  if (!st.rowCount) return { status: "no-statement", id: null };
  const hash = String(txHash).toLowerCase();
  const ins = await q("insert into payments (statement_id, tx_hash, amount_tokens) values ($1, $2, $3) on conflict (tx_hash) do nothing returning id", [st.rows[0].id, hash, String(amountTokens)]);
  if (ins.rowCount) return { status: "recorded", id: Number(ins.rows[0].id) };
  const old = await q("select id from payments where tx_hash = $1", [hash]);
  return { status: "already-recorded", id: Number(old.rows[0].id) };
}

/** Close a table: set closed_at once and free its members, in one statement. Returns how many members were freed
 *  (0 when the table was already closed, so a repeat does nothing). */
export async function closeTable(q, tableId) {
  const r = await q(
    `with c as (update tables set closed_at = now() where id = $1 and closed_at is null returning id),
          d as (delete from members where table_id in (select id from c) returning wallet)
     select (select count(*) from c)::int as closed, (select count(*) from d)::int as freed`,
    [tableId]
  );
  return { closed: r.rows[0].closed === 1, freed: r.rows[0].freed };
}
