// SQLite persistence via Node's built-in node:sqlite (no native build, no server).
// Calls are synchronous, and the server is one process, so each transaction below runs
// to completion before any other request touches the database.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { DEMO_MENU, type Menu, type MenuItem } from "../shared/menu";

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_items (
  id      TEXT PRIMARY KEY,
  kind    TEXT NOT NULL CHECK (kind IN ('pizza','side','drink','dessert')),
  name    TEXT NOT NULL,
  data    TEXT NOT NULL,            -- JSON: prices, toppings, timings
  active  INTEGER NOT NULL DEFAULT 1,
  sort    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id            INTEGER PRIMARY KEY,
  phone         TEXT NOT NULL UNIQUE,
  name          TEXT,
  sms_opt_in    INTEGER NOT NULL DEFAULT 0,
  opt_in_at     INTEGER,
  opted_out_at  INTEGER,
  created_at    INTEGER NOT NULL,
  last_order_at INTEGER
);

CREATE TABLE IF NOT EXISTS orders (
  id               TEXT PRIMARY KEY,
  number           INTEGER NOT NULL UNIQUE,
  idempotency_key  TEXT NOT NULL UNIQUE,
  payload_hash     TEXT NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('web','phone')),
  call_id          TEXT,
  customer_id      INTEGER REFERENCES customers(id),
  customer_name    TEXT NOT NULL,
  phone            TEXT,
  notes            TEXT,
  status           TEXT NOT NULL CHECK (status IN ('confirmed','scheduled','preparing','baking','ready','completed','cancelled')),
  subtotal_cents   INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents        INTEGER NOT NULL CHECK (tax_cents >= 0),
  total_cents      INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at       INTEGER NOT NULL,
  promised_at      INTEGER,          -- promise made at order time (never changes)
  quoted_at        INTEGER,          -- current customer-facing ready time
  quote_mode       TEXT,
  est_start_at     INTEGER,
  est_oven_at      INTEGER,
  est_ready_at     INTEGER,
  sequence         INTEGER,
  late_by_min      REAL,
  batched_with     TEXT,
  base_prep_min    REAL,             -- planned prep at pace 1.0 (for pace learning)
  actual_prep_min  REAL,
  started_at       INTEGER,
  bake_started_at  INTEGER,
  ready_at         INTEGER,
  completed_at     INTEGER,
  cancelled_at     INTEGER,
  cancel_reason    TEXT,
  access_token     TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_call    ON orders(call_id);

CREATE TABLE IF NOT EXISTS order_items (
  id               INTEGER PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no          INTEGER NOT NULL,
  menu_item_id     TEXT NOT NULL,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  size             TEXT,
  crust            TEXT,
  toppings         TEXT NOT NULL,     -- JSON array
  extra_toppings   TEXT NOT NULL,     -- JSON array
  quantity         INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
  notes            TEXT,
  label            TEXT NOT NULL,
  UNIQUE (order_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id          INTEGER PRIMARY KEY,
  order_id    TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at          INTEGER NOT NULL,
  type        TEXT NOT NULL,          -- created | status | eta_revised
  from_status TEXT,
  to_status   TEXT,
  actor       TEXT,
  detail      TEXT                    -- JSON
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id, at);

CREATE TABLE IF NOT EXISTS sms_messages (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  campaign    TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL,          -- mocked | sent | failed
  created_at  INTEGER NOT NULL
);
`;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  seedMenuIfEmpty(db);
  return db;
}

/** Run `fn` in a write transaction; rolls back on any error. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getSetting<T>(db: DB, key: string): T | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}

export function setSetting(db: DB, key: string, value: unknown): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    JSON.stringify(value),
  );
}

function seedMenuIfEmpty(db: DB): void {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM menu_items").get() as { n: number };
  if (n > 0) return;
  tx(db, () => {
    const { items, ...meta } = DEMO_MENU;
    setSetting(db, "menu_meta", meta);
    const ins = db.prepare("INSERT INTO menu_items (id, kind, name, data, active, sort) VALUES (?, ?, ?, ?, 1, ?)");
    items.forEach((item, i) => ins.run(item.id, item.kind, item.name, JSON.stringify(item), i));
  });
}

export function loadMenu(db: DB): Menu {
  const meta = getSetting<Omit<Menu, "items">>(db, "menu_meta");
  if (!meta) throw new Error("Menu metadata missing");
  const rows = db.prepare("SELECT data FROM menu_items WHERE active = 1 ORDER BY sort").all() as { data: string }[];
  return { ...meta, items: rows.map((r) => JSON.parse(r.data) as MenuItem) };
}
