// SQLite persistence via Node's built-in node:sqlite (no native build, no server).
// Calls are synchronous and the server is one process, so each transaction runs to
// completion before any other request touches the database.
//
// Multi-tenant rule: every business-owned table has a NOT NULL business_id, and every
// query on it filters by business_id. Route-level membership checks decide which
// business_id a request may use (see server/auth.ts).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA foreign_keys = ON;

-- ---------- accounts ----------
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Sign-in providers linked to an account ("google" + Google's stable account id, "sub").
-- A separate table, so database files made before Google sign-in need no migration.
CREATE TABLE IF NOT EXISTS oauth_accounts (
  provider    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS idx_oauth_user ON oauth_accounts(user_id);

-- Password reset links. Only a SHA-256 hash of each token is stored; a token works once,
-- expires after 20 minutes, and asking for a new one cancels the old ones (expires_at = now).
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id, created_at);

-- Wrong-password count per email, kept in the database so a restart doesn't reset it.
-- Keyed by email (not user), so unknown emails are counted and locked exactly like real ones.
CREATE TABLE IF NOT EXISTS login_failures (
  email         TEXT PRIMARY KEY COLLATE NOCASE,
  count         INTEGER NOT NULL,
  first_at      INTEGER NOT NULL,
  locked_until  INTEGER
);

-- Small per-account facts that outlive a session. New tables (rather than new columns on
-- users), so database files made before them need no migration.
CREATE TABLE IF NOT EXISTS user_state (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_business_id  TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  last_login_at     INTEGER
);

CREATE TABLE IF NOT EXISTS businesses (
  id            TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  categories    TEXT NOT NULL,          -- JSON array of category ids
  size          TEXT,
  description   TEXT,
  services      TEXT,                   -- free text: what they offer, price ranges
  address       TEXT,
  city          TEXT,
  timezone      TEXT NOT NULL,
  phone         TEXT,
  email         TEXT,
  website       TEXT,
  hours         TEXT NOT NULL,          -- JSON Hours
  onboarding    TEXT NOT NULL DEFAULT 'categories',  -- categories | tools | setup | done
  is_demo       INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('owner','manager','staff')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, business_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_business ON memberships(business_id);

CREATE TABLE IF NOT EXISTS business_tools (
  business_id  TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  tool_id      TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  config       TEXT NOT NULL DEFAULT '{}',
  position     INTEGER NOT NULL DEFAULT 0,
  activated_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, tool_id)
);

CREATE TABLE IF NOT EXISTS business_settings (
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  PRIMARY KEY (business_id, key)
);

-- ---------- workspace ----------
CREATE TABLE IF NOT EXISTS customers (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  email         TEXT,
  phone         TEXT,                   -- E.164 when known
  notes         TEXT,
  tags          TEXT NOT NULL DEFAULT '[]',
  source        TEXT NOT NULL DEFAULT 'manual',   -- manual | web_order | phone | chat | import
  stage         TEXT,                   -- lead pipeline stage (real estate), null otherwise
  lead_type     TEXT,                   -- buyer | seller | renter (real estate)
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  opt_in_at     INTEGER,
  opted_out_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_activity_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_phone ON customers(business_id, phone);
CREATE INDEX IF NOT EXISTS idx_customers_business ON customers(business_id, updated_at);

CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  notes         TEXT,
  due_at        INTEGER,
  priority      TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
  source        TEXT NOT NULL DEFAULT 'manual',   -- manual | assistant | receptionist | chat | document
  created_by    TEXT,
  created_at    INTEGER NOT NULL,
  completed_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tasks_business ON tasks(business_id, status, due_at);

CREATE TABLE IF NOT EXISTS appointments (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  contact       TEXT,
  service       TEXT NOT NULL,
  starts_at     INTEGER NOT NULL,
  ends_at       INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','completed','cancelled','no_show')),
  notes         TEXT,
  source        TEXT NOT NULL DEFAULT 'manual',
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_appts_business ON appointments(business_id, starts_at);

CREATE TABLE IF NOT EXISTS conversations (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel       TEXT NOT NULL CHECK (channel IN ('chat','phone','message')),
  customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  contact       TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','needs_reply','resolved')),
  summary       TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conv_business ON conversations(business_id, status, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY,
  business_id     TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('customer','assistant','staff','system')),
  content         TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'Other',
  source        TEXT NOT NULL CHECK (source IN ('upload','generated')),
  doc_type      TEXT,                   -- letter | proposal | agreement | form | email | marketing | ...
  mime          TEXT,
  size_bytes    INTEGER,
  stored_name   TEXT,                   -- file name under data/uploads/<business_id>/ (server-generated)
  text_content  TEXT,                   -- extracted or generated text (markdown for generated)
  summary       TEXT,
  details       TEXT,                   -- JSON: key details, missing info, form guidance
  analysis_status TEXT NOT NULL DEFAULT 'none',  -- none | done | failed | unavailable
  expires_at    INTEGER,
  ai_draft      INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_business ON documents(business_id, updated_at);

CREATE TABLE IF NOT EXISTS invoices (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('invoice','quote','receipt')),
  number        TEXT NOT NULL,
  customer_id   TEXT REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_contact TEXT,
  items         TEXT NOT NULL,          -- JSON [{description, quantity, unitCents}]
  subtotal_cents INTEGER NOT NULL,
  tax_rate_pct  REAL NOT NULL,
  tax_cents     INTEGER NOT NULL,
  total_cents   INTEGER NOT NULL,
  status        TEXT NOT NULL,          -- draft | sent | paid | void | accepted | declined
  issued_at     INTEGER NOT NULL,
  due_at        INTEGER,
  paid_at       INTEGER,
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (business_id, kind, number)
);
CREATE INDEX IF NOT EXISTS idx_invoices_business ON invoices(business_id, issued_at);

CREATE TABLE IF NOT EXISTS expenses (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  spent_at      INTEGER NOT NULL,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents >= 0),
  vendor        TEXT,
  description   TEXT,
  category      TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_business ON expenses(business_id, spent_at);

CREATE TABLE IF NOT EXISTS listings (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  address       TEXT NOT NULL,
  price_cents   INTEGER,
  beds          REAL,
  baths         REAL,
  sqft          INTEGER,
  features      TEXT,
  description   TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('coming_soon','active','pending','sold','off_market')),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id            INTEGER PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT,
  link          TEXT,
  read_at       INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_business ON notifications(business_id, created_at);

CREATE TABLE IF NOT EXISTS activity (
  id            INTEGER PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  actor         TEXT,                   -- user name, "AI receptionist", "Website chat", ...
  kind          TEXT NOT NULL,
  summary       TEXT NOT NULL,
  link          TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_business ON activity(business_id, created_at);

CREATE TABLE IF NOT EXISTS ai_usage (
  id            INTEGER PRIMARY KEY,
  business_id   TEXT REFERENCES businesses(id) ON DELETE CASCADE,
  feature       TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);

-- ---------- AI memory ----------
-- What the assistant has learned about one person at one business (never shared across
-- businesses or teammates). New tables, so older database files need no migration.
CREATE TABLE IF NOT EXISTS ai_memories (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('preference','fact','style')),
  text          TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('learned','told')),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_owner ON ai_memories(business_id, user_id, updated_at);

CREATE TABLE IF NOT EXISTS ai_memory_settings (
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning      INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (business_id, user_id)
);

-- ---------- team & suppliers ----------
-- People the business works with who aren't customers: employees and vendors. Amicable uses
-- them to email/call by name ("call our cheese supplier", "email the schedule to Sarah").
CREATE TABLE IF NOT EXISTS contacts (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('staff','supplier','other')),
  name          TEXT NOT NULL,
  role          TEXT,                   -- "line cook", "cheese supplier", "accountant"
  phone         TEXT,
  email         TEXT,
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_business ON contacts(business_id, kind, name);

-- Every email Amicable sent and every call it placed, with the full text (so it can be repeated
-- later) and the provider's id and latest status (Twilio reports call progress to a webhook).
CREATE TABLE IF NOT EXISTS outbound_log (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  channel       TEXT NOT NULL CHECK (channel IN ('email','call')),
  to_address    TEXT NOT NULL,          -- email address or E.164 phone number
  to_name       TEXT,
  subject       TEXT,                   -- email only
  body          TEXT NOT NULL,          -- the email text, or exactly what the call said
  status        TEXT NOT NULL,          -- sent | failed | queued | ringing | in-progress | completed | busy | no-answer | canceled
  provider_id   TEXT,                   -- SMTP message id or Twilio call SID
  detail        TEXT,                   -- error text, or call duration
  actor         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbound_business ON outbound_log(business_id, created_at);
CREATE INDEX IF NOT EXISTS idx_outbound_provider ON outbound_log(provider_id);

-- Regular (standing) pickup orders: "a large pepperoni for John every Friday at 6 PM". Each
-- pickup day the order goes to the kitchen on its own a little before the pickup time.
CREATE TABLE IF NOT EXISTS standing_orders (
  id               TEXT PRIMARY KEY,
  business_id      TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_name    TEXT NOT NULL,
  phone            TEXT,
  lines_json       TEXT NOT NULL,
  summary          TEXT NOT NULL,
  weekdays         TEXT NOT NULL,             -- "0,4": 0 = Monday … 6 = Sunday
  pickup_time      TEXT NOT NULL,             -- "18:00", the business's local time
  notes            TEXT,
  active           INTEGER NOT NULL DEFAULT 1,
  last_placed_for  TEXT,                      -- local date of the last pickup sent to the kitchen
  last_order_number INTEGER,
  created_by       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_standing_business ON standing_orders(business_id, active);

-- ---------- restaurant pack ----------
CREATE TABLE IF NOT EXISTS orders (
  id               TEXT PRIMARY KEY,
  business_id      TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number           INTEGER NOT NULL,
  idempotency_key  TEXT NOT NULL,
  payload_hash     TEXT NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('web','phone')),
  call_id          TEXT,
  customer_id      TEXT REFERENCES customers(id) ON DELETE SET NULL,
  customer_name    TEXT NOT NULL,
  phone            TEXT,
  notes            TEXT,
  status           TEXT NOT NULL CHECK (status IN ('confirmed','scheduled','preparing','baking','ready','completed','cancelled')),
  subtotal_cents   INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents        INTEGER NOT NULL CHECK (tax_cents >= 0),
  total_cents      INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at       INTEGER NOT NULL,
  promised_at      INTEGER,
  quoted_at        INTEGER,
  quote_mode       TEXT,
  est_start_at     INTEGER,
  est_oven_at      INTEGER,
  est_ready_at     INTEGER,
  sequence         INTEGER,
  late_by_min      REAL,
  batched_with     TEXT,
  base_prep_min    REAL,
  actual_prep_min  REAL,
  started_at       INTEGER,
  bake_started_at  INTEGER,
  ready_at         INTEGER,
  completed_at     INTEGER,
  cancelled_at     INTEGER,
  cancel_reason    TEXT,
  access_token     TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  UNIQUE (business_id, number),
  UNIQUE (business_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(business_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(business_id, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id               INTEGER PRIMARY KEY,
  order_id         TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no          INTEGER NOT NULL,
  menu_item_id     TEXT NOT NULL,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  size             TEXT,
  crust            TEXT,
  toppings         TEXT NOT NULL,
  extra_toppings   TEXT NOT NULL,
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
  type        TEXT NOT NULL,
  from_status TEXT,
  to_status   TEXT,
  actor       TEXT,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id, at);
`;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
  if (legacy) {
    throw new Error(
      `${file} was created by the single-restaurant version (tag restaurant-v1) and is not compatible. ` +
        "Point DATABASE_FILE at a new file; the old file is left untouched.",
    );
  }
  db.exec(SCHEMA);
  return db;
}

/** Run `fn` in a write transaction; rolls back on any error. Nested calls join the outer one. */
let depth = 0;
export function tx<T>(db: DB, fn: () => T): T {
  if (depth > 0) return fn();
  db.exec("BEGIN IMMEDIATE");
  depth++;
  try {
    const out = fn();
    depth--;
    db.exec("COMMIT");
    return out;
  } catch (err) {
    depth--;
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getSetting<T>(db: DB, businessId: string, key: string): T | null {
  const row = db.prepare("SELECT value FROM business_settings WHERE business_id = ? AND key = ?").get(businessId, key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}

export function setSetting(db: DB, businessId: string, key: string, value: unknown): void {
  db.prepare(
    "INSERT INTO business_settings (business_id, key, value) VALUES (?, ?, ?) ON CONFLICT(business_id, key) DO UPDATE SET value = excluded.value",
  ).run(businessId, key, JSON.stringify(value));
}
