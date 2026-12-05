// Team & suppliers: the people a business works with who aren't customers. Amicable reads
// them to email or call someone by name or role ("our cheese supplier", "Sarah"), and asks the
// owner to fill them in when they're missing (see setupGaps).
import crypto from "node:crypto";
import type { DB } from "./db";
import { PlatformError } from "./platform";

export type ContactKind = "staff" | "supplier" | "other";
export const CONTACT_KINDS: ContactKind[] = ["staff", "supplier", "other"];

export interface Contact {
  id: string;
  kind: ContactKind;
  name: string;
  role: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ContactInput {
  kind: ContactKind;
  name: string;
  role?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
}

interface Row { id: string; kind: ContactKind; name: string; role: string | null; phone: string | null; email: string | null; notes: string | null; created_at: number; updated_at: number }
const toContact = (r: Row): Contact => ({ id: r.id, kind: r.kind, name: r.name, role: r.role, phone: r.phone, email: r.email, notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at });

const clean = (v: string | null | undefined, max: number) => {
  const t = String(v ?? "").trim().slice(0, max);
  return t || null;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);
/** Words that don't help tell one contact from another ("our cheese supplier" → "cheese"). */
const FILLER = new Set(["our", "my", "the", "a", "an", "to", "for", "from", "guy", "person", "people", "company", "vendor", "supplier", "suppliers", "employee", "staff"]);

export class Contacts {
  constructor(private db: DB, private clock: () => number = Date.now) {}

  list(bid: string, opts: { kind?: ContactKind; q?: string } = {}): Contact[] {
    const rows = this.db
      .prepare(`SELECT * FROM contacts WHERE business_id = ?${opts.kind ? " AND kind = ?" : ""} ORDER BY kind, name COLLATE NOCASE`)
      .all(...(opts.kind ? [bid, opts.kind] : [bid])) as unknown as Row[];
    const all = rows.map(toContact);
    return opts.q?.trim() ? this.rank(all, opts.q) : all;
  }

  get(bid: string, id: string): Contact {
    const r = this.db.prepare("SELECT * FROM contacts WHERE business_id = ? AND id = ?").get(bid, id) as Row | undefined;
    if (!r) throw new PlatformError(404, "Contact not found.");
    return toContact(r);
  }

  /**
   * Best matches for how a person refers to someone: a name ("Sarah"), a role ("cheese
   * supplier", "our flour vendor") or words in the notes. Best first; no match → [].
   */
  find(bid: string, query: string, opts: { kind?: ContactKind; need?: "email" | "phone" } = {}): Contact[] {
    let list = this.list(bid, { kind: opts.kind });
    if (opts.need) list = list.filter((c) => (opts.need === "email" ? c.email : c.phone));
    return this.rank(list, query);
  }

  private rank(list: Contact[], query: string): Contact[] {
    const q = query.toLowerCase().trim();
    if (!q) return list;
    const want = words(q).filter((w) => !FILLER.has(w));
    const wantSupplier = /\b(supplier|vendor|distributor|wholesal)/.test(q);
    const wantStaff = /\b(staff|employee|cook|server|manager|driver|crew)\b/.test(q);
    const scored = list.map((c) => {
      const name = c.name.toLowerCase();
      let score = 0;
      if (name === q) score += 100;
      else if (q.includes(name) || name.includes(q)) score += 40;
      const nameWords = words(c.name);
      const roleWords = words(c.role ?? "");
      const noteWords = words(c.notes ?? "");
      for (const w of want) {
        if (nameWords.includes(w)) score += 20;
        else if (roleWords.some((r) => r === w || r.startsWith(w) || w.startsWith(r))) score += 15;
        else if (noteWords.includes(w)) score += 5;
      }
      if (score > 0 && wantSupplier && c.kind === "supplier") score += 3;
      if (score > 0 && wantStaff && c.kind === "staff") score += 3;
      return { c, score };
    });
    return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.c);
  }

  create(bid: string, input: ContactInput): Contact {
    const v = this.validate(input);
    const id = crypto.randomUUID();
    const now = this.clock();
    this.db
      .prepare("INSERT INTO contacts (id, business_id, kind, name, role, phone, email, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, bid, v.kind, v.name, v.role, v.phone, v.email, v.notes, now, now);
    return this.get(bid, id);
  }

  update(bid: string, id: string, patch: Partial<ContactInput>): Contact {
    const cur = this.get(bid, id);
    const v = this.validate({ ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, x]) => x !== undefined)) } as ContactInput);
    this.db
      .prepare("UPDATE contacts SET kind = ?, name = ?, role = ?, phone = ?, email = ?, notes = ?, updated_at = ? WHERE business_id = ? AND id = ?")
      .run(v.kind, v.name, v.role, v.phone, v.email, v.notes, this.clock(), bid, id);
    return this.get(bid, id);
  }

  remove(bid: string, id: string): void {
    this.get(bid, id);
    this.db.prepare("DELETE FROM contacts WHERE business_id = ? AND id = ?").run(bid, id);
  }

  private validate(input: ContactInput) {
    if (!CONTACT_KINDS.includes(input.kind)) throw new PlatformError(400, "A contact is staff, a supplier or other.");
    const name = clean(input.name, 80);
    if (!name) throw new PlatformError(400, "A contact needs a name.");
    const email = clean(input.email, 120)?.toLowerCase() ?? null;
    if (email && !EMAIL.test(email)) throw new PlatformError(400, `"${email}" isn't an email address.`);
    const phone = clean(input.phone, 30);
    if (phone && phone.replace(/\D/g, "").length < 7) throw new PlatformError(400, `"${phone}" isn't a phone number.`);
    return { kind: input.kind, name, role: clean(input.role, 80), phone, email, notes: clean(input.notes, 1000) };
  }
}
