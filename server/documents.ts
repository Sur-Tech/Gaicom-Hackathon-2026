// Document storage, text extraction, search and AI analysis for one business.
// Files live under <uploadsDir>/<businessId>/<server-generated name>; user-supplied file
// names are never used as paths.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db";
import { AI, AIUnavailableError, type ContentBlockParam } from "./ai/client";
import { businessContext } from "./ai/writers";
import { DOC_CATEGORIES } from "../shared/platform";
import type { BusinessProfile, DocumentDetails, DocumentRecord } from "../shared/platformTypes";
import { PlatformError } from "./platform";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ALLOWED: Record<string, { mime: string; kind: "pdf" | "image" | "text" | "docx" }> = {
  ".pdf": { mime: "application/pdf", kind: "pdf" },
  ".png": { mime: "image/png", kind: "image" },
  ".jpg": { mime: "image/jpeg", kind: "image" },
  ".jpeg": { mime: "image/jpeg", kind: "image" },
  ".webp": { mime: "image/webp", kind: "image" },
  ".txt": { mime: "text/plain", kind: "text" },
  ".md": { mime: "text/markdown", kind: "text" },
  ".csv": { mime: "text/csv", kind: "text" },
  ".docx": { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "docx" },
};
export const ALLOWED_EXTENSIONS = Object.keys(ALLOWED);

/** Check the file's real bytes match its claimed type. */
function sniff(ext: string, buf: Buffer): boolean {
  const head = buf.subarray(0, 12);
  switch (ext) {
    case ".pdf": return head.subarray(0, 5).toString("latin1") === "%PDF-";
    case ".png": return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case ".jpg": case ".jpeg": return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case ".webp": return head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
    case ".docx": return head[0] === 0x50 && head[1] === 0x4b; // zip
    default: return !buf.subarray(0, 4096).includes(0); // text: no NUL bytes
  }
}

async function extractText(kind: string, buf: Buffer): Promise<string | null> {
  try {
    if (kind === "text") return buf.toString("utf8");
    if (kind === "pdf") {
      const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await pdfText(pdf, { mergePages: true });
      return text;
    }
    if (kind === "docx") {
      const mammoth = (await import("mammoth")).default;
      return (await mammoth.extractRawText({ buffer: buf })).value;
    }
  } catch (err) {
    console.warn("[documents] text extraction failed:", err instanceof Error ? err.message : err);
  }
  return null;
}

interface DocRow {
  id: string; title: string; category: string; source: "upload" | "generated"; doc_type: string | null; mime: string | null; size_bytes: number | null;
  stored_name: string | null; text_content: string | null; summary: string | null; details: string | null; analysis_status: DocumentRecord["analysisStatus"];
  expires_at: number | null; ai_draft: number; created_at: number; updated_at: number;
}

const ANALYSIS_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["suggested_title", "category", "summary", "key_details", "missing_information", "action_items", "important_dates", "expiration_date", "form_sections"],
  properties: {
    suggested_title: { type: "string" },
    category: { type: "string", enum: DOC_CATEGORIES },
    summary: { type: "string", description: "2–4 plain-English sentences: what this is and what matters." },
    key_details: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "value"], properties: { label: { type: "string" }, value: { type: "string" } } }, description: "Parties, amounts, terms, IDs, deadlines — exactly as written." },
    missing_information: { type: "array", items: { type: "string" }, description: "Blank fields, missing signatures/dates, referenced attachments not included, unclear terms." },
    action_items: { type: "array", items: { type: "string" } },
    important_dates: { type: "array", items: { type: "object", additionalProperties: false, required: ["label", "date"], properties: { label: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" } } } },
    expiration_date: { type: ["string", "null"], description: "YYYY-MM-DD if the document expires or must be renewed, else null." },
    form_sections: { type: "array", items: { type: "object", additionalProperties: false, required: ["section", "explanation", "status"], properties: {
      section: { type: "string" }, explanation: { type: "string" }, status: { type: "string", enum: ["complete", "incomplete", "unclear"] },
    } }, description: "Only for forms: each section explained in plain English and whether it appears filled in. Empty array otherwise." },
  },
};

export class DocumentStore {
  constructor(private db: DB, private uploadsDir: string, private ai: AI, private clock: () => number = Date.now) {}

  private dir(bid: string): string {
    if (!/^[0-9a-f-]{36}$/.test(bid)) throw new Error("bad business id");
    const d = path.join(this.uploadsDir, bid);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  private toRecord(r: DocRow, withContent = false): DocumentRecord {
    return {
      id: r.id, title: r.title, category: r.category, source: r.source, docType: r.doc_type, mime: r.mime, sizeBytes: r.size_bytes,
      hasFile: !!r.stored_name, summary: r.summary, details: r.details ? (JSON.parse(r.details) as DocumentDetails) : null,
      analysisStatus: r.analysis_status, expiresAt: r.expires_at, aiDraft: !!r.ai_draft, createdAt: r.created_at, updatedAt: r.updated_at,
      ...(withContent ? { content: r.text_content } : {}),
    };
  }

  private row(bid: string, id: string): DocRow {
    const r = this.db.prepare("SELECT * FROM documents WHERE id = ? AND business_id = ?").get(id, bid) as DocRow | undefined;
    if (!r) throw new PlatformError(404, "Document not found.");
    return r;
  }

  get(bid: string, id: string): DocumentRecord {
    return this.toRecord(this.row(bid, id), true);
  }

  list(bid: string, opts: { q?: string; category?: string } = {}): DocumentRecord[] {
    const where = ["business_id = ?"];
    const vals: string[] = [bid];
    if (opts.category) {
      where.push("category = ?");
      vals.push(opts.category);
    }
    if (opts.q) {
      const like = `%${opts.q.replace(/[%_]/g, "").slice(0, 100)}%`;
      where.push("(title LIKE ? OR summary LIKE ? OR text_content LIKE ? OR details LIKE ?)");
      vals.push(like, like, like, like);
    }
    return (this.db.prepare(`SELECT * FROM documents WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT 300`).all(...vals) as unknown as DocRow[]).map((r) => this.toRecord(r));
  }

  expiringSoon(bid: string, withinDays = 45): DocumentRecord[] {
    const now = this.clock();
    return (this.db
      .prepare("SELECT * FROM documents WHERE business_id = ? AND expires_at IS NOT NULL AND expires_at < ? ORDER BY expires_at LIMIT 10")
      .all(bid, now + withinDays * 86_400_000) as unknown as DocRow[]).map((r) => this.toRecord(r));
  }

  needsAttention(bid: string): DocumentRecord[] {
    return (this.db
      .prepare("SELECT * FROM documents WHERE business_id = ? AND (analysis_status = 'failed' OR details LIKE '%\"missing\":[\"%') ORDER BY updated_at DESC LIMIT 5")
      .all(bid) as unknown as DocRow[]).map((r) => this.toRecord(r));
  }

  async upload(bid: string, file: { filename: string; buffer: Buffer }, opts: { category?: string | null; createdBy?: string | null }): Promise<DocumentRecord> {
    const ext = path.extname(file.filename).toLowerCase();
    const type = ALLOWED[ext];
    if (!type) throw new PlatformError(415, `That file type isn't supported. Upload ${ALLOWED_EXTENSIONS.join(", ")}.`);
    if (!file.buffer.length) throw new PlatformError(400, "That file is empty.");
    if (file.buffer.length > MAX_UPLOAD_BYTES) throw new PlatformError(413, "Files can be up to 10 MB.");
    if (!sniff(ext, file.buffer)) throw new PlatformError(415, `That file doesn't look like a real ${ext} file.`);
    const id = crypto.randomUUID();
    const stored = `${id}${ext}`;
    fs.writeFileSync(path.join(this.dir(bid), stored), file.buffer, { flag: "wx" });
    const text = await extractText(type.kind, file.buffer);
    const now = this.clock();
    const title = path.basename(file.filename, ext).replace(/[_-]+/g, " ").trim().slice(0, 160) || "Untitled document";
    const category = opts.category && DOC_CATEGORIES.includes(opts.category) ? opts.category : "Other";
    this.db
      .prepare(
        `INSERT INTO documents (id, business_id, title, category, source, mime, size_bytes, stored_name, text_content, analysis_status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'upload', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, bid, title, category, type.mime, file.buffer.length, stored, text?.slice(0, 500_000) ?? null, this.ai.available ? "none" : "unavailable", opts.createdBy ?? null, now, now);
    console.info(`[documents] stored ${ext} (${file.buffer.length} bytes) for business ${bid.slice(0, 8)}`);
    return this.get(bid, id);
  }

  /** Read and analyze a stored document with AI. mode "form" adds section-by-section help. */
  async analyze(business: BusinessProfile, id: string, mode: "document" | "form" = "document"): Promise<DocumentRecord> {
    const bid = business.id;
    const r = this.row(bid, id);
    if (!this.ai.available) throw new AIUnavailableError();
    const content: ContentBlockParam[] = [];
    const ext = r.stored_name ? path.extname(r.stored_name) : "";
    const kind = ALLOWED[ext]?.kind;
    if (r.stored_name && kind === "image") {
      // Photos and scans go to the vision model as images.
      const data = fs.readFileSync(path.join(this.dir(bid), r.stored_name)).toString("base64");
      content.push({ type: "image", source: { type: "base64", media_type: r.mime ?? "image/png", data } });
    } else if (r.text_content?.trim()) {
      // PDFs, Word files and text files are sent as the text extracted at upload.
      content.push({ type: "text", text: `<document title="${r.title.replace(/"/g, "'")}">\n${r.text_content.slice(0, 100_000)}\n</document>` });
    } else if (kind === "pdf") {
      throw new PlatformError(422, "This PDF has no selectable text (it looks like a scan). Upload it as a photo (PNG or JPG) so the AI can read it.");
    } else {
      throw new PlatformError(422, "There's no readable text in this document.");
    }
    content.push({
      type: "text",
      text: mode === "form"
        ? "This is a form the business owner needs to understand or fill in. Explain each section in plain English, say what information or attachments it asks for, and mark whether it appears complete. Also fill in the other fields."
        : "Analyze this document for the business owner.",
    });
    try {
      const out = await this.ai.extract<{
        suggested_title: string; category: string; summary: string; key_details: { label: string; value: string }[]; missing_information: string[];
        action_items: string[]; important_dates: { label: string; date: string }[]; expiration_date: string | null;
        form_sections: { section: string; explanation: string; status: "complete" | "incomplete" | "unclear" }[];
      }>(
        bid, mode === "form" ? "form_assistant" : "document_analysis",
        `You help a small business owner understand their paperwork. Be accurate and specific; quote amounts, dates and names exactly as written. Do not guess at anything not in the document; if something is unreadable, say so in missing_information. You are not giving legal advice.

Context about the business (for relevance only; do not mix these facts into the document's details):
${businessContext(business)}`,
        content,
        { name: "save_analysis", description: "Save the document analysis.", schema: ANALYSIS_SCHEMA },
        6000,
      );
      const details: DocumentDetails = {
        keyDetails: out.key_details.slice(0, 30), missing: out.missing_information.slice(0, 20), actionItems: out.action_items.slice(0, 15),
        dates: out.important_dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date)).slice(0, 15),
        ...(mode === "form" ? { formSections: out.form_sections.slice(0, 40) } : {}),
      };
      const expires = out.expiration_date && /^\d{4}-\d{2}-\d{2}$/.test(out.expiration_date) ? Date.parse(`${out.expiration_date}T12:00:00Z`) : null;
      const keepTitle = r.title !== "Untitled document" && !/^(scan|img|image|document|doc)\s*\d*$/i.test(r.title);
      this.db
        .prepare(
          `UPDATE documents SET title = ?, category = ?, summary = ?, details = ?, analysis_status = 'done', expires_at = COALESCE(?, expires_at), doc_type = ?, updated_at = ?
           WHERE id = ? AND business_id = ?`,
        )
        .run(keepTitle ? r.title : out.suggested_title.slice(0, 160), r.category === "Other" ? out.category : r.category, out.summary.slice(0, 2000),
          JSON.stringify(details), expires, mode === "form" ? "form" : r.doc_type, this.clock(), id, bid);
    } catch (err) {
      this.db.prepare("UPDATE documents SET analysis_status = 'failed', updated_at = ? WHERE id = ? AND business_id = ?").run(this.clock(), id, bid);
      throw err;
    }
    return this.get(bid, id);
  }

  createGenerated(bid: string, input: { title: string; content: string; category: string; docType: string; aiDraft: boolean; createdBy?: string | null }): DocumentRecord {
    const id = crypto.randomUUID();
    const now = this.clock();
    this.db
      .prepare(
        `INSERT INTO documents (id, business_id, title, category, source, doc_type, mime, text_content, analysis_status, ai_draft, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'generated', ?, 'text/markdown', ?, 'none', ?, ?, ?, ?)`,
      )
      .run(id, bid, input.title.slice(0, 160), DOC_CATEGORIES.includes(input.category) ? input.category : "Other", input.docType, input.content.slice(0, 200_000), input.aiDraft ? 1 : 0, input.createdBy ?? null, now, now);
    return this.get(bid, id);
  }

  update(bid: string, id: string, patch: { title?: string; category?: string; content?: string; expiresAt?: number | null }): DocumentRecord {
    const r = this.row(bid, id);
    if (patch.content !== undefined && r.source !== "generated") throw new PlatformError(400, "Uploaded files can't be edited here; upload a new version instead.");
    const title = patch.title !== undefined ? patch.title.trim().slice(0, 160) : r.title;
    if (!title) throw new PlatformError(400, "The title can't be empty.");
    const category = patch.category !== undefined ? patch.category : r.category;
    if (!DOC_CATEGORIES.includes(category)) throw new PlatformError(400, "Pick a category from the list.");
    this.db
      .prepare("UPDATE documents SET title = ?, category = ?, text_content = ?, expires_at = ?, updated_at = ? WHERE id = ? AND business_id = ?")
      .run(title, category, patch.content !== undefined ? patch.content.slice(0, 200_000) : r.text_content,
        patch.expiresAt !== undefined ? patch.expiresAt : r.expires_at, this.clock(), id, bid);
    return this.get(bid, id);
  }

  remove(bid: string, id: string): void {
    const r = this.row(bid, id);
    this.db.prepare("DELETE FROM documents WHERE id = ? AND business_id = ?").run(id, bid);
    if (r.stored_name) fs.rmSync(path.join(this.dir(bid), r.stored_name), { force: true });
  }

  file(bid: string, id: string): { path: string; mime: string; downloadName: string } {
    const r = this.row(bid, id);
    if (!r.stored_name) throw new PlatformError(404, "This document has no file.");
    const ext = path.extname(r.stored_name);
    return { path: path.join(this.dir(bid), r.stored_name), mime: r.mime ?? "application/octet-stream", downloadName: `${r.title.replace(/[^\w .-]/g, "_").slice(0, 80)}${ext}` };
  }
}
