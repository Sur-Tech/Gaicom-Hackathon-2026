// Businesses, memberships, onboarding and the tool library state for each business.
import crypto from "node:crypto";
import { tx, type DB } from "./db";
import {
  BUSINESS_CATEGORIES, DEFAULT_HOURS, TOOLS, TOOL_BY_ID, TIMEZONES, WEEKDAYS, defaultToolConfig, toolsForCategories,
  type Hours, type Role, type ToolDef,
} from "../shared/platform";
import type { ActivityItem, BusinessProfile, BusinessSummary, NotificationItem, OnboardingStep, ToolStatus } from "../shared/platformTypes";

export class PlatformError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

interface BusinessRow {
  id: string; slug: string; name: string; categories: string; size: string | null; description: string | null; services: string | null;
  address: string | null; city: string | null; timezone: string; phone: string | null; email: string | null; website: string | null;
  hours: string; onboarding: OnboardingStep; is_demo: number; created_at: number;
}

export interface BusinessInput {
  name: string;
  categories?: string[];
  size?: string | null;
  description?: string | null;
  services?: string | null;
  address?: string | null;
  city?: string | null;
  timezone?: string;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  hours?: Hours;
}

/** Things outside the core platform that care about tool changes (e.g. the kitchen). */
export interface PlatformHooks {
  /** Extra readiness checks for a tool; return problems in plain English. */
  toolIssues?: (businessId: string, toolId: string, config: Record<string, unknown>) => string[];
  onToolConfigured?: (businessId: string, toolId: string, config: Record<string, unknown>) => void;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateHours(h: unknown): Hours {
  if (!h || typeof h !== "object") throw new PlatformError(400, "Opening hours are missing.");
  const out = {} as Hours;
  for (const d of WEEKDAYS) {
    const v = (h as Record<string, unknown>)[d];
    if (v === null || v === undefined) {
      out[d] = null;
      continue;
    }
    const { open, close } = v as { open?: string; close?: string };
    if (!open || !close || !HHMM.test(open) || !HHMM.test(close) || open >= close) {
      throw new PlatformError(400, `Opening hours for ${d} need an opening time before the closing time.`);
    }
    out[d] = { open, close };
  }
  return out;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_-]+/g, "-")
      .slice(0, 40)
      .replace(/^-|-$/g, "") || "business"
  );
}

export class Platform {
  hooks: PlatformHooks = {};

  constructor(private db: DB, private clock: () => number = Date.now, private aiAvailable: () => boolean = () => false) {}

  // ---------- businesses ----------

  private validCategories(categories: string[] | undefined): string[] {
    const ids = new Set(BUSINESS_CATEGORIES.map((c) => c.id));
    const out = [...new Set(categories ?? [])].filter((c) => ids.has(c));
    if ((categories ?? []).length && !out.length) throw new PlatformError(400, "Pick at least one business type from the list.");
    return out;
  }

  createBusiness(ownerId: string, input: BusinessInput, opts: { isDemo?: boolean } = {}): BusinessProfile {
    const name = input.name.trim();
    if (!name) throw new PlatformError(400, "Enter your business name.");
    const tz = input.timezone && TIMEZONES.includes(input.timezone) ? input.timezone : "America/New_York";
    const categories = this.validCategories(input.categories);
    const id = crypto.randomUUID();
    const base = slugify(name);
    let slug = base;
    for (let i = 2; this.db.prepare("SELECT 1 FROM businesses WHERE slug = ?").get(slug); i++) slug = `${base}-${i}`;
    const now = this.clock();
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO businesses (id, slug, name, categories, size, description, services, address, city, timezone, phone, email, website, hours, onboarding, is_demo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, slug, name, JSON.stringify(categories), input.size ?? null, input.description ?? null, input.services ?? null,
          input.address ?? null, input.city ?? null, tz, input.phone ?? null, input.email ?? null, input.website ?? null,
          JSON.stringify(input.hours ? validateHours(input.hours) : DEFAULT_HOURS), categories.length ? "tools" : "categories", opts.isDemo ? 1 : 0, now,
        );
      this.db.prepare("INSERT INTO memberships (user_id, business_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(ownerId, id, now);
      this.logActivity(id, null, "business", `Workspace created for ${name}`);
    });
    console.info(`[platform] business created: ${slug}`);
    return this.getBusiness(id);
  }

  private toProfile(r: BusinessRow): BusinessProfile {
    return {
      id: r.id, slug: r.slug, name: r.name, categories: JSON.parse(r.categories), size: r.size, description: r.description,
      services: r.services, address: r.address, city: r.city, timezone: r.timezone, phone: r.phone, email: r.email,
      website: r.website, hours: JSON.parse(r.hours), onboarding: r.onboarding, isDemo: !!r.is_demo, createdAt: r.created_at,
    };
  }

  getBusiness(id: string): BusinessProfile {
    const r = this.db.prepare("SELECT * FROM businesses WHERE id = ?").get(id) as BusinessRow | undefined;
    if (!r) throw new PlatformError(404, "Business not found.");
    return this.toProfile(r);
  }

  getBySlug(slug: string): BusinessProfile | null {
    const r = this.db.prepare("SELECT * FROM businesses WHERE slug = ?").get(slug) as BusinessRow | undefined;
    return r ? this.toProfile(r) : null;
  }

  updateBusiness(id: string, patch: Partial<BusinessInput>): BusinessProfile {
    const cur = this.getBusiness(id);
    const next = {
      name: patch.name !== undefined ? patch.name.trim() : cur.name,
      categories: patch.categories !== undefined ? this.validCategories(patch.categories) : cur.categories,
      size: patch.size !== undefined ? patch.size : cur.size,
      description: patch.description !== undefined ? patch.description : cur.description,
      services: patch.services !== undefined ? patch.services : cur.services,
      address: patch.address !== undefined ? patch.address : cur.address,
      city: patch.city !== undefined ? patch.city : cur.city,
      timezone: patch.timezone && TIMEZONES.includes(patch.timezone) ? patch.timezone : cur.timezone,
      phone: patch.phone !== undefined ? patch.phone : cur.phone,
      email: patch.email !== undefined ? patch.email : cur.email,
      website: patch.website !== undefined ? patch.website : cur.website,
      hours: patch.hours !== undefined ? validateHours(patch.hours) : cur.hours,
    };
    if (!next.name) throw new PlatformError(400, "The business name can't be empty.");
    this.db
      .prepare(
        `UPDATE businesses SET name = ?, categories = ?, size = ?, description = ?, services = ?, address = ?, city = ?, timezone = ?,
           phone = ?, email = ?, website = ?, hours = ? WHERE id = ?`,
      )
      .run(next.name, JSON.stringify(next.categories), next.size, next.description, next.services, next.address, next.city,
        next.timezone, next.phone, next.email, next.website, JSON.stringify(next.hours), id);
    return this.getBusiness(id);
  }

  setOnboarding(id: string, step: OnboardingStep): BusinessProfile {
    this.db.prepare("UPDATE businesses SET onboarding = ? WHERE id = ?").run(step, id);
    if (step === "done") this.logActivity(id, null, "business", "Setup finished — workspace ready");
    return this.getBusiness(id);
  }

  businessesForUser(userId: string): BusinessSummary[] {
    const rows = this.db
      .prepare(
        `SELECT b.id, b.name, b.slug, b.categories, b.onboarding, m.role FROM memberships m JOIN businesses b ON b.id = m.business_id
         WHERE m.user_id = ? ORDER BY b.created_at, b.rowid`,
      )
      .all(userId) as { id: string; name: string; slug: string; categories: string; onboarding: OnboardingStep; role: Role }[];
    return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, role: r.role, categories: JSON.parse(r.categories), onboarding: r.onboarding }));
  }

  // ---------- team ----------

  team(businessId: string) {
    return this.db
      .prepare(
        `SELECT u.id, u.name, u.email, m.role, m.created_at AS joinedAt FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.business_id = ? ORDER BY m.created_at`,
      )
      .all(businessId) as { id: string; name: string; email: string; role: Role; joinedAt: number }[];
  }

  /** Add an existing account to the business. (Email invitations need an email provider.) */
  addMember(businessId: string, email: string, role: Role): void {
    if (role === "owner") throw new PlatformError(400, "Add people as a manager or staff member.");
    const user = this.db.prepare("SELECT id, name FROM users WHERE email = ?").get(email.trim().toLowerCase()) as { id: string; name: string } | undefined;
    if (!user) throw new PlatformError(404, "No account uses that email yet. Ask them to sign up first, then add them here.");
    const exists = this.db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND business_id = ?").get(user.id, businessId);
    if (exists) throw new PlatformError(409, "That person is already on your team.");
    this.db.prepare("INSERT INTO memberships (user_id, business_id, role, created_at) VALUES (?, ?, ?, ?)").run(user.id, businessId, role, this.clock());
    this.logActivity(businessId, null, "team", `${user.name} joined as ${role}`);
  }

  removeMember(businessId: string, userId: string): void {
    const row = this.db.prepare("SELECT role FROM memberships WHERE user_id = ? AND business_id = ?").get(userId, businessId) as { role: Role } | undefined;
    if (!row) throw new PlatformError(404, "That person isn't on this team.");
    if (row.role === "owner") throw new PlatformError(400, "The owner can't be removed.");
    this.db.prepare("DELETE FROM memberships WHERE user_id = ? AND business_id = ?").run(userId, businessId);
  }

  // ---------- tools ----------

  private toolRows(businessId: string) {
    const rows = this.db.prepare("SELECT tool_id, enabled, config, position FROM business_tools WHERE business_id = ?").all(businessId) as {
      tool_id: string; enabled: number; config: string; position: number;
    }[];
    return new Map(rows.map((r) => [r.tool_id, { enabled: !!r.enabled, config: JSON.parse(r.config) as Record<string, unknown>, position: r.position }]));
  }

  isEnabled(businessId: string, toolId: string): boolean {
    const r = this.db.prepare("SELECT enabled FROM business_tools WHERE business_id = ? AND tool_id = ?").get(businessId, toolId) as { enabled: number } | undefined;
    return !!r?.enabled;
  }

  toolConfig(businessId: string, toolId: string): Record<string, unknown> {
    const r = this.db.prepare("SELECT config FROM business_tools WHERE business_id = ? AND tool_id = ?").get(businessId, toolId) as { config: string } | undefined;
    const def = TOOL_BY_ID.get(toolId);
    return { ...(def ? defaultToolConfig(def) : {}), ...(r ? JSON.parse(r.config) : {}) };
  }

  private issuesFor(businessId: string, tool: ToolDef, config: Record<string, unknown>): string[] {
    const issues: string[] = [];
    if (tool.hardRequires?.includes("ai") && !this.aiAvailable()) issues.push("AI isn't configured on this server yet (GEMINI_API_KEY or GROQ_API_KEY).");
    for (const f of tool.setup) {
      const v = config[f.key];
      if (f.required && (v === undefined || v === null || (typeof v === "string" && !v.trim()))) issues.push(`Fill in "${f.label}".`);
    }
    issues.push(...(this.hooks.toolIssues?.(businessId, tool.id, config) ?? []));
    return issues;
  }

  toolStatuses(businessId: string): ToolStatus[] {
    const biz = this.getBusiness(businessId);
    const offered = new Set(toolsForCategories(biz.categories).map((t) => t.id));
    const rows = this.toolRows(businessId);
    const out: ToolStatus[] = [];
    for (const tool of TOOLS) {
      const row = rows.get(tool.id);
      const relevant = offered.has(tool.id);
      if (!relevant && !row?.enabled) continue;
      const config = { ...defaultToolConfig(tool), ...(row?.config ?? {}) };
      let state: ToolStatus["state"];
      let issues: string[] = [];
      if (tool.availability === "coming_soon") state = "coming_soon";
      else if (tool.availability === "integration") state = "integration";
      else if (!row?.enabled) state = "available";
      else {
        issues = this.issuesFor(businessId, tool, config);
        state = issues.length ? "needs_setup" : "active";
      }
      out.push({ id: tool.id, state, enabled: !!row?.enabled, config, position: row?.position ?? 999, issues, relevant });
    }
    return out;
  }

  private smartDefaults(businessId: string, toolId: string): Record<string, unknown> {
    const b = this.getBusiness(businessId);
    switch (toolId) {
      case "ai_receptionist":
        return { greeting: `Thanks for calling ${b.name}! This is the virtual assistant. How can I help you today?` };
      case "web_chat":
        return { welcome: `Hi! I'm the ${b.name} assistant. Ask me about our services, hours or availability.` };
      case "appointments":
        return b.services ? { services: b.services.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).slice(0, 12).join("\n") } : {};
      default:
        return {};
    }
  }

  enableTool(businessId: string, toolId: string, actor: string | null = null): ToolStatus {
    const tool = TOOL_BY_ID.get(toolId);
    if (!tool) throw new PlatformError(404, "That tool doesn't exist.");
    if (tool.availability === "coming_soon") throw new PlatformError(409, `${tool.name} is coming soon and can't be turned on yet.`);
    if (tool.availability === "integration") throw new PlatformError(409, `${tool.name} needs a third-party integration that isn't available yet.`);
    const existing = this.toolRows(businessId).get(toolId);
    if (existing) {
      this.db.prepare("UPDATE business_tools SET enabled = 1 WHERE business_id = ? AND tool_id = ?").run(businessId, toolId);
    } else {
      const { n } = this.db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS n FROM business_tools WHERE business_id = ?").get(businessId) as { n: number };
      const config = { ...defaultToolConfig(tool), ...this.smartDefaults(businessId, toolId) };
      this.db
        .prepare("INSERT INTO business_tools (business_id, tool_id, enabled, config, position, activated_at) VALUES (?, ?, 1, ?, ?, ?)")
        .run(businessId, toolId, JSON.stringify(config), n, this.clock());
      this.hooks.onToolConfigured?.(businessId, toolId, config);
    }
    this.logActivity(businessId, actor, "tool", `Turned on ${tool.name}`);
    return this.toolStatuses(businessId).find((t) => t.id === toolId)!;
  }

  disableTool(businessId: string, toolId: string, actor: string | null = null): void {
    const tool = TOOL_BY_ID.get(toolId);
    if (!tool) throw new PlatformError(404, "That tool doesn't exist.");
    this.db.prepare("UPDATE business_tools SET enabled = 0 WHERE business_id = ? AND tool_id = ?").run(businessId, toolId);
    this.logActivity(businessId, actor, "tool", `Turned off ${tool.name} (its data is kept)`);
  }

  configureTool(businessId: string, toolId: string, patch: Record<string, unknown>): ToolStatus {
    const tool = TOOL_BY_ID.get(toolId);
    if (!tool) throw new PlatformError(404, "That tool doesn't exist.");
    if (!this.isEnabled(businessId, toolId)) throw new PlatformError(409, `Turn on ${tool.name} first.`);
    const config = this.toolConfig(businessId, toolId);
    for (const [key, raw] of Object.entries(patch)) {
      const f = tool.setup.find((s) => s.key === key);
      if (!f) throw new PlatformError(400, `Unknown setting "${key}".`);
      if (raw === null || raw === "") {
        config[key] = f.type === "boolean" ? false : null;
        continue;
      }
      switch (f.type) {
        case "boolean":
          if (typeof raw !== "boolean") throw new PlatformError(400, `"${f.label}" must be on or off.`);
          config[key] = raw;
          break;
        case "number": {
          const n = Number(raw);
          if (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
            throw new PlatformError(400, `"${f.label}" must be a number${f.min !== undefined ? ` from ${f.min}` : ""}${f.max !== undefined ? ` to ${f.max}` : ""}.`);
          }
          config[key] = n;
          break;
        }
        case "select":
          if (!f.options?.some((o) => o.value === raw)) throw new PlatformError(400, `Pick one of the options for "${f.label}".`);
          config[key] = raw;
          break;
        default: {
          const s = String(raw);
          if (s.length > (f.type === "textarea" ? 4000 : 300)) throw new PlatformError(400, `"${f.label}" is too long.`);
          config[key] = s;
        }
      }
    }
    this.db.prepare("UPDATE business_tools SET config = ? WHERE business_id = ? AND tool_id = ?").run(JSON.stringify(config), businessId, toolId);
    this.hooks.onToolConfigured?.(businessId, toolId, config);
    return this.toolStatuses(businessId).find((t) => t.id === toolId)!;
  }

  /** Save the dashboard order of enabled tools. */
  reorderTools(businessId: string, ids: string[]): void {
    tx(this.db, () => {
      const upd = this.db.prepare("UPDATE business_tools SET position = ? WHERE business_id = ? AND tool_id = ?");
      ids.forEach((id, i) => upd.run(i, businessId, id));
    });
  }

  /** Onboarding: turn on the chosen tools in one step. */
  chooseTools(businessId: string, ids: string[], actor: string | null): ToolStatus[] {
    const biz = this.getBusiness(businessId);
    const offered = new Set(toolsForCategories(biz.categories).filter((t) => t.availability === "built").map((t) => t.id));
    const chosen = [...new Set(ids)].filter((id) => offered.has(id));
    tx(this.db, () => {
      for (const id of chosen) this.enableTool(businessId, id, actor);
      this.reorderTools(businessId, chosen);
      this.db.prepare("UPDATE businesses SET onboarding = 'setup' WHERE id = ?").run(businessId);
    });
    return this.toolStatuses(businessId);
  }

  // ---------- activity & notifications ----------

  logActivity(businessId: string, actor: string | null, kind: string, summary: string, link: string | null = null): void {
    this.db
      .prepare("INSERT INTO activity (business_id, actor, kind, summary, link, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(businessId, actor, kind, summary.slice(0, 300), link, this.clock());
  }

  activity(businessId: string, limit = 15): ActivityItem[] {
    return (this.db
      .prepare("SELECT id, actor, kind, summary, link, created_at AS createdAt FROM activity WHERE business_id = ? ORDER BY created_at DESC, id DESC LIMIT ?")
      .all(businessId, limit) as unknown as ActivityItem[]);
  }

  notify(businessId: string, kind: string, title: string, body: string | null = null, link: string | null = null): void {
    this.db
      .prepare("INSERT INTO notifications (business_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(businessId, kind, title.slice(0, 200), body?.slice(0, 500) ?? null, link, this.clock());
  }

  notifications(businessId: string, limit = 20): NotificationItem[] {
    const rows = this.db
      .prepare("SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE business_id = ? ORDER BY created_at DESC, id DESC LIMIT ?")
      .all(businessId, limit) as { id: number; kind: string; title: string; body: string | null; link: string | null; read_at: number | null; created_at: number }[];
    return rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, read: r.read_at !== null, createdAt: r.created_at }));
  }

  markNotificationsRead(businessId: string): void {
    this.db.prepare("UPDATE notifications SET read_at = ? WHERE business_id = ? AND read_at IS NULL").run(this.clock(), businessId);
  }
}
