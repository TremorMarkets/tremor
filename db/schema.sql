-- Tremor tables: who hosts a table, who is at it, what each table is owed and what was paid.
-- Safe to run again: every statement is "if not exists". Wei amounts are NUMERIC (whole numbers, no rounding).

create table if not exists tables (
  id         bigserial primary key,
  code       text not null,
  name       text not null,
  host       text not null,
  created_at timestamptz not null default now(),
  constraint tables_code_key unique (code),
  constraint tables_host_key unique (host),
  constraint tables_code_shape check (code ~ '^[a-z0-9]{8}$'),
  constraint tables_host_shape check (host ~ '^0x[0-9a-f]{40}$'),
  constraint tables_name_len check (char_length(name) between 3 and 24)
);
-- Names are unique whatever the case.
create unique index if not exists tables_name_lower_key on tables (lower(name));

-- A wallet is at one table for ever: the first join wins, so the wallet is the key.
create table if not exists members (
  wallet    text primary key,
  table_id  bigint not null references tables (id),
  joined_at timestamptz not null default now(),
  signature text not null,
  message   text not null,
  constraint members_wallet_shape check (wallet ~ '^0x[0-9a-f]{40}$')
);
create index if not exists members_table_idx on members (table_id);

-- One table's figures for one week (Monday 00:00 UTC). Empty until the ledger fills it.
create table if not exists statements (
  id               bigserial primary key,
  table_id         bigint not null references tables (id),
  week_start       date not null,
  credited_wei     numeric(78, 0) not null default 0,   -- fees credited to the table's members
  covered_wei      numeric(78, 0) not null default 0,   -- the part the bond covers
  kickback_wei     numeric(78, 0) not null default 0,   -- the host's share, in HYPE wei
  kickback_tokens  numeric(78, 0) not null default 0,   -- the same in token base units
  hype_spent_wei   numeric(78, 0) not null default 0,   -- price info: HYPE the burn fund spent that week
  tokens_burned    numeric(78, 0) not null default 0,   -- price info: tokens it burned that week
  scale_ppm        integer not null default 1000000,    -- purse limit factor, parts per million
  computed_at      timestamptz not null default now(),
  constraint statements_week_key unique (table_id, week_start)
);

-- One transaction hash recorded against a statement.
create table if not exists payments (
  id           bigserial primary key,
  statement_id bigint not null references statements (id),
  tx_hash      text not null,
  amount_tokens numeric(78, 0) not null,
  recorded_at  timestamptz not null default now(),
  constraint payments_tx_key unique (tx_hash),
  constraint payments_tx_shape check (tx_hash ~ '^0x[0-9a-f]{64}$')
);
create index if not exists payments_statement_idx on payments (statement_id);

-- Set by the weekly run when a table's host has had a bond under the setting for two whole weeks in a row.
-- A closed table earns nothing, takes no members and keeps its name; its members are freed.
alter table tables add column if not exists closed_at timestamptz;
