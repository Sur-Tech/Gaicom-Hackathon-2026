import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Badge, Card, ErrorNote, Icon, Note, PageHeader, Spinner, copyText, dateOnly, useAction, useLoad } from "../../components/ui";
import { AI_DRAFT_NOTICE, DOC_CATEGORIES } from "../../../shared/platform";
import type { DocumentRecord } from "../../../shared/platformTypes";
import { analysisBadge } from "./DocumentsPage";

export default function DocumentDetailPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { b, business, on, can, aiAvailable } = useBiz();
  const { data: doc, error, setData } = useLoad<DocumentRecord>(b(`/documents/${id}`));
  const act = useAction();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const autoRan = useRef(false);

  const analyze = async (mode: "document" | "form") => {
    const r = await act.run(() => api<DocumentRecord>(b(`/documents/${id}/analyze`), { body: { mode } }));
    if (r) setData(r);
  };

  useEffect(() => {
    if (!doc || autoRan.current || params.get("analyze") !== "1") return;
    autoRan.current = true;
    setParams({}, { replace: true });
    if (aiAvailable && doc.source === "upload" && (doc.analysisStatus === "none" || doc.analysisStatus === "unavailable")) analyze(doc.category === "Forms" && on("form_assistant") ? "form" : "document");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  if (error) return <ErrorNote error={error} />;
  if (!doc) return <Spinner />;
  const tz = business.timezone;
  const save = async (patch: Partial<{ title: string; category: string; content: string; expiresAt: number | null }>) => {
    const r = await act.run(() => api<DocumentRecord>(b(`/documents/${id}`), { method: "PUT", body: patch }));
    if (r) setData(r);
    return r;
  };
  const remove = async () => {
    if (!confirm(`Delete “${doc.title}”? This removes the file and can't be undone.`)) return;
    const r = await act.run(() => api(b(`/documents/${id}`), { method: "DELETE" }));
    if (r) navigate("/app/documents");
  };
  const d = doc.details;

  return (
    <>
      <PageHeader
        title={doc.title}
        icon="FileText"
        subtitle={<span className="row" style={{ gap: 8 }}>{doc.category} · added {dateOnly(doc.createdAt, tz)} {doc.source === "generated" ? <Badge tone="violet">AI draft</Badge> : analysisBadge(doc)}</span>}
        actions={
          <>
            <Link className="b" to="/app/documents">All documents</Link>
            {doc.hasFile && <a className="b" href={b(`/documents/${id}/file`)}><Icon name="Download" size={16} /> Download</a>}
            {can("manager") && <button className="b b-danger" onClick={remove} disabled={act.busy}>Delete</button>}
          </>
        }
      />
      <ErrorNote error={act.error} />

      <div className="dash-grid">
        <div className="stack">
          {doc.source === "upload" && (
            <Card
              title={<><Icon name="Sparkles" /> AI review</>}
              actions={
                <div className="row" style={{ gap: 6 }}>
                  <button className="b b-sm" disabled={act.busy || !aiAvailable} onClick={() => analyze("document")}>{act.busy ? "Reading…" : doc.analysisStatus === "done" ? "Re-analyze" : "Analyze"}</button>
                  {on("form_assistant") && <button className="b b-sm" disabled={act.busy || !aiAvailable} onClick={() => analyze("form")}>Explain as a form</button>}
                </div>
              }
            >
              <div className="stack">
                <AiOffNote available={aiAvailable} />
                {(doc.analysisStatus === "none" || doc.analysisStatus === "unavailable") && <p className="muted small">Not analyzed yet. The AI will summarize it, pull out key details and dates, and list anything missing.</p>}
                {!doc.content?.trim() && doc.analysisStatus !== "done" && <Note tone="warn">No readable text was found in this file (for example a scanned image without text). Try a PDF or Word version.</Note>}
                {doc.analysisStatus === "failed" && <Note tone="warn">The AI couldn't finish reading this document. Try again in a moment.</Note>}
                {doc.summary && <p>{doc.summary}</p>}
                {d && (
                  <>
                    {d.keyDetails.length > 0 && (
                      <table className="tbl"><tbody>{d.keyDetails.map((k, i) => <tr key={i}><td className="small muted" style={{ width: "38%" }}>{k.label}</td><td>{k.value}</td></tr>)}</tbody></table>
                    )}
                    {d.dates.length > 0 && (
                      <div className="stack-sm"><b className="small">Important dates</b><ul className="req-list">{d.dates.map((x, i) => <li key={i}><Icon name="CalendarDays" size={14} /> {x.label}: <b>{x.date}</b></li>)}</ul></div>
                    )}
                    {d.missing.length > 0 && (
                      <Note tone="warn"><div><b>Missing or incomplete</b><ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{d.missing.map((m, i) => <li key={i}>{m}</li>)}</ul></div></Note>
                    )}
                    {d.actionItems.length > 0 && (
                      <div className="stack-sm"><b className="small">Suggested next steps</b><ul className="req-list">{d.actionItems.map((m, i) => <li key={i}><Icon name="ArrowRight" size={14} /> {m}</li>)}</ul></div>
                    )}
                    {d.formSections && d.formSections.length > 0 && (
                      <div className="stack-sm">
                        <b className="small">Form, section by section</b>
                        {d.formSections.map((s, i) => (
                          <div key={i} className="my-tool" style={{ alignItems: "flex-start" }}>
                            <div className="grow"><b className="small">{s.section}</b><p className="small muted">{s.explanation}</p></div>
                            <Badge tone={s.status === "complete" ? "green" : s.status === "incomplete" ? "amber" : "gray"}>{s.status}</Badge>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="tiny faint">AI summaries can miss things. Check the original before relying on it. Not legal advice.</p>
                  </>
                )}
              </div>
            </Card>
          )}

          {doc.content != null && (
            <Card
              title={doc.source === "generated" ? "Document" : "Extracted text"}
              actions={
                <div className="row" style={{ gap: 6 }}>
                  <button className="b b-sm" onClick={async () => { setCopied(await copyText(doc.content ?? "")); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy"}</button>
                  {doc.source === "generated" && !editing && <button className="b b-sm" onClick={() => { setDraft(doc.content ?? ""); setEditing(true); }}>Edit</button>}
                  {doc.source === "generated" && <button className="b b-sm" onClick={() => window.print()}>Print</button>}
                </div>
              }
            >
              {doc.aiDraft && <div style={{ marginBottom: 12 }}><Note tone="warn">{AI_DRAFT_NOTICE}</Note></div>}
              {editing ? (
                <div className="stack">
                  <textarea className="in" rows={22} value={draft} onChange={(e) => setDraft(e.target.value)} style={{ fontFamily: "ui-monospace, monospace", fontSize: "0.85rem" }} />
                  <div className="row"><button className="b b-primary" disabled={act.busy} onClick={async () => { if (await save({ content: draft })) setEditing(false); }}>Save</button><button className="b" onClick={() => setEditing(false)}>Cancel</button></div>
                </div>
              ) : doc.source === "generated" ? (
                <div className="doc-paper"><Markdown text={doc.content ?? ""} /></div>
              ) : (
                <pre className="small" style={{ whiteSpace: "pre-wrap", maxHeight: 480, overflow: "auto", margin: 0, fontFamily: "inherit" }}>{doc.content || "(no text)"}</pre>
              )}
            </Card>
          )}
        </div>

        <div className="stack">
          <Card title="Details">
            <DetailsForm doc={doc} tz={tz} busy={act.busy} onSave={save} />
          </Card>
        </div>
      </div>
    </>
  );
}

function DetailsForm({ doc, tz, busy, onSave }: { doc: DocumentRecord; tz: string; busy: boolean; onSave: (p: { title: string; category: string; expiresAt: number | null }) => Promise<unknown> }) {
  const toYmd = (t: number | null) => (t ? new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(t) : "");
  const [title, setTitle] = useState(doc.title);
  const [category, setCategory] = useState(doc.category);
  const [exp, setExp] = useState(toYmd(doc.expiresAt));
  useEffect(() => { setTitle(doc.title); setCategory(doc.category); setExp(toYmd(doc.expiresAt)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [doc.updatedAt]);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); onSave({ title, category, expiresAt: exp ? Date.parse(`${exp}T12:00:00Z`) : null }); }}>
      <label className="ui-field"><span className="ui-label">Title</span><input className="in" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></label>
      <label className="ui-field"><span className="ui-label">Category</span>
        <select className="in" value={category} onChange={(e) => setCategory(e.target.value)}>{[...new Set([...DOC_CATEGORIES, doc.category])].map((c) => <option key={c}>{c}</option>)}</select>
      </label>
      <label className="ui-field"><span className="ui-label">Expires / renewal date</span><input className="in" type="date" value={exp} onChange={(e) => setExp(e.target.value)} /><span className="ui-help">You'll get a reminder 30 days before.</span></label>
      {doc.sizeBytes != null && <p className="tiny faint">{doc.mime} · {(doc.sizeBytes / 1024).toFixed(0)} KB</p>}
      <button className="b b-primary" disabled={busy}>Save details</button>
    </form>
  );
}
