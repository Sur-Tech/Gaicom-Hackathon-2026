// Durable storage for serverless hosting (Vercel). Each instance keeps its own SQLite file in
// /tmp, so on its own a business someone registers lives on one instance only. With SUPABASE_URL
// and SUPABASE_SERVICE_ROLE_KEY set, every real (non-demo) business is saved to Supabase Storage
// as one JSON snapshot after each change, and an instance that doesn't have it (or has an older
// copy) loads it before answering. The demo business is never synced: it's seeded the same
// everywhere. Last write wins: fine for one owner at a time, not for heavy concurrent editing.
import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { DB } from "./db";
import { tx } from "./db";

type Row = Record<string, unknown>;
interface Snapshot { v: 1; bid: string; ver: number; tables: Record<string, Row[]> }
interface UserIndex { user: Row; oauth: Row[]; businesses: string[] }

const BUCKET = "amicable";
/** How often an instance asks whether a business it already has was changed elsewhere. */
const FRESH_MS = 3000;

export interface CloudHooks {
  /** Before the session cookie is read: make sure the signed-in user and the business asked for are here. */
  beforeRequest(req: FastifyRequest): Promise<void>;
  /** After the body is parsed: sign-in and sign-up need the account by email. */
  beforeHandler(req: FastifyRequest): Promise<void>;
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

export class CloudSync implements CloudHooks {
  /** Version of each business this instance loaded or saved. */
  private have = new Map<string, number>();
  private checked = new Map<string, number>();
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
    return !r || r.is_demo === 1;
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
      for (const u of s.tables.users ?? []) this.upsertUser(u);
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
    if (local?.is_demo === 1) return;
    const now = Date.now();
    if (local && !force && now - (this.checked.get(bid) ?? 0) < FRESH_MS) return;
    this.checked.set(bid, now);
    const remote = await this.get<{ ver: number }>(`ver/${bid}.json`);
    if (!remote || (local && remote.ver <= (this.have.get(bid) ?? 0))) return;
    // Each version has its own file that is never overwritten, so it can't be read stale.
    const snap = await this.get<Snapshot>(`biz/${bid}/${remote.ver}.json`);
    if (snap && snap.v === 1 && snap.bid === bid && snap.ver === remote.ver) this.restore(snap);
  }

  private async ensureUser(uid: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(uid)) return;
    const local = this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(uid);
    const idx = local ? null : await this.get<UserIndex>(`user/${uid}.json`);
    if (idx?.user) this.upsertUser(idx.user);
    const bids = idx?.businesses ?? (this.db.prepare("SELECT business_id FROM memberships WHERE user_id = ?").all(uid) as { business_id: string }[]).map((r) => r.business_id);
    // A business shared with this user on another instance: the index lists it.
    if (local) {
      const remoteIdx = await this.cachedIndex(uid);
      for (const b of remoteIdx?.businesses ?? []) if (!bids.includes(b)) bids.push(b);
    }
    await Promise.all(bids.map((b) => this.ensureBusiness(b)));
  }

  private indexChecked = new Map<string, { at: number; idx: UserIndex | null }>();
  private async cachedIndex(uid: string): Promise<UserIndex | null> {
    const c = this.indexChecked.get(uid);
    if (c && Date.now() - c.at < 15_000) return c.idx;
    const idx = await this.get<UserIndex>(`user/${uid}.json`);
    this.indexChecked.set(uid, { at: Date.now(), idx });
    return idx;
  }

  /** Save a business, its version stamp, and the indexes that find it (email, user, slug). */
  private async save(bid: string): Promise<void> {
    if (this.isDemo(bid)) return;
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
      ...(snap.tables.users ?? []).map((u) => this.saveUser(String(u.id))),
    ]);
  }

  private async saveUser(uid: string): Promise<void> {
    const user = this.db.prepare("SELECT * FROM users WHERE id = ?").get(uid) as Row | undefined;
    if (!user) return;
    const businesses = (this.db.prepare("SELECT m.business_id FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = ? AND b.is_demo = 0").all(uid) as { business_id: string }[]).map((r) => r.business_id);
    const demoOnly = this.db.prepare("SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = ? AND b.is_demo = 1").get(uid);
    if (demoOnly && !businesses.length) return; // the demo account is seeded everywhere
    const oauth = this.db.prepare("SELECT * FROM oauth_accounts WHERE user_id = ?").all(uid) as Row[];
    const idx: UserIndex = { user, oauth, businesses };
    await this.put(`user/${uid}.json`, idx);
    await this.put(`email/${sha(String(user.email).toLowerCase())}.json`, { uid });
    this.indexChecked.set(uid, { at: Date.now(), idx });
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

  async beforeRequest(req: FastifyRequest): Promise<void> {
    if (!req.url.startsWith("/api/")) return;
    try {
      const uid = this.cookieUser(req);
      if (uid) await this.ensureUser(uid);
      const b = /^\/api\/b\/([0-9a-f-]{36})\//i.exec(req.url)?.[1];
      if (b) await this.ensureBusiness(b);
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
    if (req.method !== "POST" || !["/api/auth/login", "/api/auth/register"].includes(req.url.split("?")[0])) return;
    const email = (req.body as { email?: unknown } | null)?.email;
    if (typeof email !== "string" || !email.includes("@")) return;
    try {
      if (this.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email.trim())) return;
      const hit = await this.get<{ uid: string }>(`email/${sha(email.trim().toLowerCase())}.json`);
      if (hit?.uid) await this.ensureUser(hit.uid);
    } catch (err) {
      console.warn("[cloud] couldn't look up the account:", err instanceof Error ? err.message : err);
    }
  }

  async afterChange(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<void> {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || reply.statusCode >= 400 || !req.url.startsWith("/api/")) return;
    try {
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
