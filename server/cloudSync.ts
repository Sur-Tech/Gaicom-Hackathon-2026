// Durable storage for serverless hosting (Vercel). Each instance keeps its own SQLite file in
// /tmp, so on its own a business someone registers lives on one instance only. With SUPABASE_URL
// and SUPABASE_SERVICE_ROLE_KEY set, every real (non-demo) business is saved to Supabase Storage
// as one JSON snapshot after each change, and an instance that doesn't have it (or has an older
// copy) loads it before answering. The demo restaurant is synced the same way (so a change made
// on one instance is there on the next request), and starts over from a fresh seed once its saved
// copy is 12 hours old; the demo account itself is seeded the same everywhere and never uploaded.
// Each save also writes the business, its people and memberships to the Supabase tables
// (amicable_businesses, amicable_users, amicable_memberships, amicable_oauth_accounts).
// Last write wins: fine for one owner at a time, not for heavy concurrent editing.
import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { DB } from "./db";
import { tx } from "./db";

type Row = Record<string, unknown>;
interface Snapshot { v: 1; bid: string; ver: number; tables: Record<string, Row[]> }
/** One account: the user row, Google link, password-reset links, last business, and its businesses. */
interface UserRecord { ver: number; user: Row; oauth: Row[]; resets: Row[]; state: Row | null; businesses: string[] }

const BUCKET = "amicable";
/** How often an instance asks whether a business it already has was changed elsewhere. */
const FRESH_MS = 3000;
/** The shared demo restaurant starts over from a fresh seed once its saved copy is this old. */
export const DEMO_KEEP_MS = 12 * 60 * 60_000;

export interface CloudHooks {
  /** Before the session cookie is read: make sure the signed-in user and the business asked for are here. */
  beforeRequest(req: FastifyRequest): Promise<void>;
  /** After the body is parsed: sign-in and sign-up need the account by email. */
  beforeHandler(req: FastifyRequest): Promise<void>;
  /** Before Google sign-in matches an email to an account: load that account if it exists elsewhere. */
  ensureEmail(email: string): Promise<void>;
  /** After a successful change: save the businesses it touched. */
  afterChange(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<void>;
}

export function cloudFromEnv(db: DB, onReplaced: (bid: string) => void): CloudHooks | null {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  console.info("[cloud] Supabase storage on: registered businesses persist across instances");
  return new CloudSync(db, url, key, onReplaced);
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 32);
/** The same hash Auth stores for reset links (password_resets.token_hash). */
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export class CloudSync implements CloudHooks {
  /** Version of each business this instance loaded or saved. */
  private have = new Map<string, number>();
  private checked = new Map<string, number>();
  /** The same for accounts. */
  private haveUser = new Map<string, number>();
  private checkedUser = new Map<string, number>();
  private bucketReady: Promise<void> | null = null;
  private tables: { name: string; cols: string[]; intId: boolean; byBusiness: boolean }[];

  constructor(private db: DB, private url: string, private key: string, private onReplaced: (bid: string) => void) {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as { name: string }[]).map((r) => r.name);
    this.tables = names.map((name) => {
      const info = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string; pk: number }[];
      const cols = info.map((c) => c.name);
      return { name, cols, intId: info.some((c) => c.name === "id" && c.pk === 1 && /^integer$/i.test(c.type)), byBusiness: cols.includes("business_id") };
    });
  }

  // ---------- storage ----------

  private headers(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.key}`, apikey: this.key, ...extra };
  }

  private async get<T>(path: string): Promise<T | null> {
    try {
      // Storage serves a cached copy for a few seconds after an overwrite; a unique query skips it.
      const bust = `cb=${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
      const res = await fetch(`${this.url}/storage/v1/object/${BUCKET}/${path}?${bust}`, { headers: this.headers(), signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch (err) {
      console.warn(`[cloud] read ${path} failed:`, err instanceof Error ? err.message : err);
      return null;
    }
  }

  private async put(path: string, value: unknown): Promise<void> {
    this.bucketReady ??= fetch(`${this.url}/storage/v1/bucket`, {
      method: "POST", headers: this.headers({ "Content-Type": "application/json" }), body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }),
    }).then(() => undefined, () => undefined);
    await this.bucketReady;
    const res = await fetch(`${this.url}/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST", headers: this.headers({ "Content-Type": "application/json", "x-upsert": "true", "cache-control": "no-store" }), body: JSON.stringify(value), signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`save ${path}: HTTP ${res.status}`);
  }

  private async remove(path: string): Promise<void> {
    await fetch(`${this.url}/storage/v1/object/${BUCKET}/${path}`, { method: "DELETE", headers: this.headers(), signal: AbortSignal.timeout(6000) }).catch(() => undefined);
  }

  // ---------- local database ----------

  private isDemo(bid: string): boolean {
    const r = this.db.prepare("SELECT is_demo FROM businesses WHERE id = ?").get(bid) as { is_demo: number } | undefined;
    return r?.is_demo === 1;
  }

  // ---------- database tables (what the Supabase table editor shows) ----------

  /** Upsert rows into a Supabase table. Best effort: Storage above is what instances load from. */
  private async upsert(table: string, rows: Row[], conflict: string): Promise<void> {
    if (!rows.length) return;
    try {
      const res = await fetch(`${this.url}/rest/v1/${table}?on_conflict=${conflict}`, {
        method: "POST", headers: this.headers({ "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }), body: JSON.stringify(rows), signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) console.warn(`[cloud] table ${table}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (err) {
      console.warn(`[cloud] table ${table}:`, err instanceof Error ? err.message : err);
    }
  }

  private userRow(u: Row): Row {
    return { id: u.id, email: u.email, name: u.name, password_hash: u.password_hash ?? "", created_at: u.created_at };
  }

  /** The business, its people, their Google links and memberships, as database rows. */
  private async saveTables(snap: Snapshot, biz: Row): Promise<void> {
    const users = (snap.tables.users ?? []).map((u) => this.userRow(u));
    await Promise.all([
      this.upsert("amicable_businesses", [{ id: snap.bid, slug: biz.slug, version: snap.ver, snapshot: snap, updated_at: new Date(snap.ver).toISOString() }], "id"),
      this.upsert("amicable_users", users, "id"),
    ]);
    await Promise.all([
      this.upsert("amicable_memberships", (snap.tables.memberships ?? []).map((m) => ({ user_id: m.user_id, business_id: m.business_id, role: m.role })), "user_id,business_id"),
      this.upsert("amicable_oauth_accounts", (snap.tables.oauth_accounts ?? []).map((o) => ({ provider: o.provider, subject: o.subject, user_id: o.user_id, email: o.email ?? "", created_at: o.created_at })), "provider,subject"),
    ]);
  }

  private snapshot(bid: string, ver: number): Snapshot {
    const tables: Record<string, Row[]> = {};
    const members = "SELECT user_id FROM memberships WHERE business_id = ?";
    for (const t of this.tables) {
      let rows: Row[];
      if (t.name === "sessions") continue;
      else if (t.name === "businesses") rows = this.db.prepare("SELECT * FROM businesses WHERE id = ?").all(bid) as Row[];
      else if (t.name === "users") rows = this.db.prepare(`SELECT * FROM users WHERE id IN (${members})`).all(bid) as Row[];
      else if (t.name === "oauth_accounts") rows = this.db.prepare(`SELECT * FROM oauth_accounts WHERE user_id IN (${members})`).all(bid) as Row[];
      else if (t.byBusiness) rows = this.db.prepare(`SELECT * FROM ${t.name} WHERE business_id = ?`).all(bid) as Row[];
      else if (t.cols.includes("order_id")) rows = this.db.prepare(`SELECT * FROM ${t.name} WHERE order_id IN (SELECT id FROM orders WHERE business_id = ?)`).all(bid) as Row[];
      else continue;
      tables[t.name] = rows;
    }
    return { v: 1, bid, ver, tables };
  }

  private upsertUser(u: Row): void {
    const cols = Object.keys(u);
    try {
      this.db.prepare(`INSERT INTO users (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ")}`)
        .run(...(cols.map((c) => u[c]) as never[]));
    } catch (err) {
      console.warn("[cloud] user not loaded:", err instanceof Error ? err.message : err); // e.g. the same email made twice on two instances
    }
  }

  private restore(s: Snapshot): void {
    tx(this.db, () => {
      // The account's own record (password, Google link) is the authority; a business snapshot
      // only adds members this instance has never seen, never an older password over a newer one.
      for (const u of s.tables.users ?? []) if (!this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(u.id as string)) this.upsertUser(u);
      for (const o of s.tables.oauth_accounts ?? []) {
        const cols = Object.keys(o);
        this.db.prepare(`INSERT OR IGNORE INTO oauth_accounts (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...(cols.map((c) => o[c]) as never[]));
      }
      // Removing the business removes everything it owns (ON DELETE CASCADE), then it's rebuilt.
      this.db.prepare("DELETE FROM businesses WHERE id = ?").run(s.bid);
      for (const t of this.tables) {
        if (["users", "oauth_accounts", "sessions"].includes(t.name)) continue;
        const rows = s.tables[t.name];
        if (!rows?.length) continue;
        const cols = Object.keys(rows[0]).filter((c) => t.cols.includes(c) && !(t.intId && c === "id"));
        const ins = this.db.prepare(`INSERT OR IGNORE INTO ${t.name} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
        for (const r of rows) ins.run(...(cols.map((c) => r[c] ?? null) as never[]));
      }
    });
    this.have.set(s.bid, s.ver);
    this.onReplaced(s.bid);
    console.info(`[cloud] loaded business ${s.bid.slice(0, 8)} (version ${s.ver})`);
  }

  /** Load a business if this instance lacks it or has an older version. */
  private async ensureBusiness(bid: string, force = false): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(bid)) return;
    const local = this.db.prepare("SELECT is_demo FROM businesses WHERE id = ?").get(bid) as { is_demo: number } | undefined;
    const now = Date.now();
    if (local && !force && now - (this.checked.get(bid) ?? 0) < FRESH_MS) return;
    this.checked.set(bid, now);
    const remote = await this.get<{ ver: number }>(`ver/${bid}.json`);
    if (!remote || (local && remote.ver <= (this.have.get(bid) ?? 0))) return;
    // The demo is shared by every visitor; a day-old copy gives way to this instance's fresh seed.
    if (local?.is_demo === 1 && remote.ver < now - DEMO_KEEP_MS) return;
    // Each version has its own file that is never overwritten, so it can't be read stale.
    const snap = await this.get<Snapshot>(`biz/${bid}/${remote.ver}.json`);
    if (snap && snap.v === 1 && snap.bid === bid && snap.ver === remote.ver) this.restore(snap);
  }

  /** Bring an account up to date (password, Google link, reset links), then its businesses. */
  private async ensureUser(uid: string, force = false): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(uid)) return;
    const local = this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(uid);
    const now = Date.now();
    let rec: UserRecord | null = null;
    if (!local || force || now - (this.checkedUser.get(uid) ?? 0) >= FRESH_MS) {
      this.checkedUser.set(uid, now);
      rec = await this.get<UserRecord>(`user/${uid}.json`);
      if (rec?.user && (!local || (rec.ver ?? 0) > (this.haveUser.get(uid) ?? 0))) this.restoreUser(rec);
    }
    const bids = (this.db.prepare("SELECT business_id FROM memberships WHERE user_id = ?").all(uid) as { business_id: string }[]).map((r) => r.business_id);
    for (const b of rec?.businesses ?? []) if (!bids.includes(b)) bids.push(b); // made or shared on another instance
    await Promise.all(bids.map((b) => this.ensureBusiness(b)));
    if (rec?.state) {
      try {
        this.db.prepare("INSERT INTO user_state (user_id, last_business_id, last_login_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET last_business_id = excluded.last_business_id")
          .run(uid, (rec.state.last_business_id as string | null) ?? null, (rec.state.last_login_at as number | null) ?? null);
      } catch { /* that business isn't here: harmless */ }
    }
  }

  private restoreUser(rec: UserRecord): void {
    const uid = String(rec.user.id);
    tx(this.db, () => {
      this.upsertUser(rec.user);
      for (const o of rec.oauth ?? []) {
        const cols = Object.keys(o);
        this.db.prepare(`INSERT OR IGNORE INTO oauth_accounts (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...(cols.map((c) => o[c]) as never[]));
      }
      for (const r of rec.resets ?? []) {
        this.db.prepare("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET expires_at = excluded.expires_at, used_at = excluded.used_at")
          .run(r.token_hash as string, uid, r.created_at as number, r.expires_at as number, (r.used_at as number | null) ?? null);
      }
    });
    this.haveUser.set(uid, rec.ver ?? 0);
    console.info(`[cloud] loaded account ${uid.slice(0, 8)} (version ${rec.ver})`);
  }

  /** Before a sign-in or sign-up by email (password or Google): load that account if it exists anywhere. */
  async ensureEmail(email: string): Promise<void> {
    try {
      const e = email.trim().toLowerCase();
      const local = this.db.prepare("SELECT id FROM users WHERE email = ?").get(e) as { id: string } | undefined;
      const uid = local?.id ?? (await this.get<{ uid: string }>(`email/${sha(e)}.json`))?.uid;
      if (uid) await this.ensureUser(uid, true);
    } catch (err) {
      console.warn("[cloud] couldn't look up the account:", err instanceof Error ? err.message : err);
    }
  }

  /** Save a business, its version stamp, and the indexes that find it (email, user, slug). */
  private async save(bid: string): Promise<void> {
    const ver = Math.max(Date.now(), (this.have.get(bid) ?? 0) + 1);
    const snap = this.snapshot(bid, ver);
    const biz = snap.tables.businesses?.[0];
    if (!biz) return;
    await this.put(`biz/${bid}/${ver}.json`, snap);
    await this.put(`ver/${bid}.json`, { ver });
    const previous = this.have.get(bid);
    this.have.set(bid, ver);
    // Tidy up the version before last (a moment later, so an instance reading it right now still can).
    if (previous) setTimeout(() => void this.remove(`biz/${bid}/${previous}.json`), 30_000).unref?.();
    this.checked.set(bid, Date.now());
    await Promise.all([
      this.put(`slug/${String(biz.slug)}.json`, { bid }),
      this.saveTables(snap, biz),
      ...(this.isDemo(bid) ? [] : (snap.tables.users ?? []).map((u) => this.saveUser(String(u.id)))),
    ]);
  }

  private async saveUser(uid: string): Promise<void> {
    const user = this.db.prepare("SELECT * FROM users WHERE id = ?").get(uid) as Row | undefined;
    if (!user) return;
    const businesses = (this.db.prepare("SELECT m.business_id FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = ? AND b.is_demo = 0").all(uid) as { business_id: string }[]).map((r) => r.business_id);
    const demoOnly = this.db.prepare("SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = ? AND b.is_demo = 1").get(uid);
    if (demoOnly && !businesses.length) return; // the demo account is seeded everywhere
    const oauth = this.db.prepare("SELECT * FROM oauth_accounts WHERE user_id = ?").all(uid) as Row[];
    const resets = this.db.prepare("SELECT * FROM password_resets WHERE user_id = ? AND (used_at IS NOT NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 10").all(uid, Date.now()) as Row[];
    const state = (this.db.prepare("SELECT * FROM user_state WHERE user_id = ?").get(uid) as Row | undefined) ?? null;
    const ver = Math.max(Date.now(), (this.haveUser.get(uid) ?? 0) + 1);
    const rec: UserRecord = { ver, user, oauth, resets, state, businesses };
    await this.put(`user/${uid}.json`, rec);
    await this.upsert("amicable_users", [this.userRow(user)], "id");
    await this.upsert("amicable_oauth_accounts", oauth.map((o) => ({ provider: o.provider, subject: o.subject, user_id: o.user_id, email: o.email ?? "", created_at: o.created_at })), "provider,subject");
    this.haveUser.set(uid, ver);
    this.checkedUser.set(uid, Date.now());
    await Promise.all([
      this.put(`email/${sha(String(user.email).toLowerCase())}.json`, { uid }),
      // A reset link can be opened on any instance: its hash says whose it is.
      ...resets.filter((r) => r.used_at == null).map((r) => this.put(`reset/${String(r.token_hash)}.json`, { uid })),
    ]);
  }

  // ---------- request hooks ----------

  private cookieUser(req: FastifyRequest): string | null {
    const raw = /(?:^|;\s*)sd_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (!raw?.startsWith("v1.")) return null;
    try {
      const claims = JSON.parse(Buffer.from(decodeURIComponent(raw).split(".")[1] ?? "", "base64url").toString("utf8")) as { u?: string };
      return typeof claims.u === "string" ? claims.u : null;
    } catch {
      return null;
    }
  }

  /** Rows this database connection has written so far (SQLite counts every insert, update and delete). */
  private changes(): number {
    return (this.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  }

  async beforeRequest(req: FastifyRequest): Promise<void> {
    if (!req.url.startsWith("/api/")) return;
    try {
      await this.load(req);
    } finally {
      // Counted after loading, so only this request's own writes decide whether it gets saved.
      (req as FastifyRequest & { cloudChanges?: number }).cloudChanges = this.changes();
    }
  }

  private async load(req: FastifyRequest): Promise<void> {
    try {
      const uid = this.cookieUser(req);
      if (uid) await this.ensureUser(uid);
      const b = /^\/api\/b\/([0-9a-f-]{36})\//i.exec(req.url)?.[1];
      // Right after Amicable changed something (a booking, a menu edit), the page asks for a
      // fresh check, so a copy that looked a second ago doesn't show the old list.
      if (b) await this.ensureBusiness(b, req.headers["x-amicable-fresh"] === "1");
      const slug = /^\/api\/public\/([a-z0-9-]{1,60})(?:[/?]|$)/i.exec(req.url)?.[1];
      if (slug) {
        const local = this.db.prepare("SELECT id FROM businesses WHERE slug = ?").get(slug) as { id: string } | undefined;
        const bid = local?.id ?? (await this.get<{ bid: string }>(`slug/${slug}.json`))?.bid;
        if (bid) await this.ensureBusiness(bid);
      }
    } catch (err) {
      console.warn("[cloud] couldn't load before the request:", err instanceof Error ? err.message : err);
    }
  }

  async beforeHandler(req: FastifyRequest): Promise<void> {
    if (req.method !== "POST") return;
    const path = req.url.split("?")[0];
    const body = (req.body ?? {}) as { email?: unknown; token?: unknown };
    // Sign-in, sign-up, "forgot password": the account must be here (with its latest password) first.
    if (["/api/auth/login", "/api/auth/register", "/api/auth/forgot"].includes(path) && typeof body.email === "string" && body.email.includes("@")) {
      await this.ensureEmail(body.email);
    }
    // A reset link opened on an instance that didn't send it.
    if (path === "/api/auth/reset" && typeof body.token === "string" && body.token.length <= 100) {
      try {
        const hit = await this.get<{ uid: string }>(`reset/${sha256(body.token)}.json`);
        if (hit?.uid) await this.ensureUser(hit.uid, true);
      } catch (err) {
        console.warn("[cloud] couldn't look up the reset link:", err instanceof Error ? err.message : err);
      }
    }
  }

  async afterChange(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<void> {
    if (reply.statusCode >= 400 || !req.url.startsWith("/api/")) return;
    const path = req.url.split("?")[0];
    try {
      // Google sign-in ends in a redirect (a GET): save the account it signed into or created.
      if (path === "/api/auth/google/callback") {
        const set = ([] as unknown[]).concat(reply.getHeader("set-cookie") ?? []).map(String).find((c) => c.startsWith("sd_session=v1."));
        const uid = set ? this.cookieUser({ headers: { cookie: set.split(";")[0] } } as FastifyRequest) : null;
        if (uid) {
          await this.saveUser(uid);
          const mine = this.db.prepare("SELECT business_id FROM memberships WHERE user_id = ?").all(uid) as { business_id: string }[];
          await Promise.all(mine.map((r) => this.save(r.business_id)));
        }
        return;
      }
      if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        // A regular pickup order placed itself while answering this read.
        const placed = (req as FastifyRequest & { standingPlaced?: boolean }).standingPlaced;
        const bid = placed ? /^\/api\/b\/([0-9a-f-]{36})\//i.exec(req.url)?.[1] : null;
        if (bid) await this.save(bid);
        return;
      }
      // Nothing was written (a voice clip, a question Amicable only looked things up for, a timing
      // log): nothing to save. A demo snapshot is ~600 KB, so this keeps those requests fast.
      const before = (req as FastifyRequest & { cloudChanges?: number }).cloudChanges;
      if (before !== undefined && this.changes() === before) return;
      const body = (req.body ?? {}) as { email?: unknown; token?: unknown };
      if (path === "/api/auth/forgot" && typeof body.email === "string") {
        const u = this.db.prepare("SELECT id FROM users WHERE email = ?").get(body.email.trim().toLowerCase()) as { id: string } | undefined;
        if (u) await this.saveUser(u.id);
        return;
      }
      if (path === "/api/auth/reset" && typeof body.token === "string") {
        const r = this.db.prepare("SELECT user_id FROM password_resets WHERE token_hash = ?").get(sha256(body.token)) as { user_id: string } | undefined;
        if (r) await this.saveUser(r.user_id);
        return;
      }
      const bids = new Set<string>();
      const b = /^\/api\/b\/([0-9a-f-]{36})\//i.exec(req.url)?.[1];
      if (b) bids.add(b);
      const slug = /^\/api\/public\/([a-z0-9-]{1,60})\//i.exec(req.url)?.[1];
      if (slug) {
        const r = this.db.prepare("SELECT id FROM businesses WHERE slug = ?").get(slug) as { id: string } | undefined;
        if (r) bids.add(r.id);
      }
      // Account changes (sign-up, new business): save everything this person belongs to.
      let uid = (req as FastifyRequest & { user?: { id: string } | null }).user?.id ?? null;
      if (!uid && typeof payload === "string" && payload.startsWith("{")) {
        try { uid = (JSON.parse(payload) as { user?: { id?: string } }).user?.id ?? null; } catch { /* not JSON */ }
      }
      if (!b && !slug && uid && !/^\/api\/auth\/(login|logout)/.test(req.url)) {
        for (const r of this.db.prepare("SELECT business_id FROM memberships WHERE user_id = ?").all(uid) as { business_id: string }[]) bids.add(r.business_id);
        await this.saveUser(uid);
      }
      await Promise.all([...bids].map((id) => this.save(id)));
    } catch (err) {
      console.error("[cloud] save failed:", err instanceof Error ? err.message : err);
    }
  }
}
