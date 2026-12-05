import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { upload } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Icon, PageHeader, Spinner, dateOnly, useAction, useLoad } from "../../components/ui";
import { DOC_CATEGORIES } from "../../../shared/platform";
import type { DocumentRecord } from "../../../shared/platformTypes";

const ACCEPT = ".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp";

export function analysisBadge(d: DocumentRecord) {
  if (d.analysisStatus === "done") return d.details?.missing.length ? <Badge tone="amber">Missing info</Badge> : <Badge tone="green">Reviewed by AI</Badge>;
  if (d.analysisStatus === "failed") return <Badge tone="red">AI couldn't read</Badge>;
  if (d.analysisStatus === "unavailable") return <Badge tone="gray">Not analyzed (AI off)</Badge>;
  return <Badge tone="gray">Not analyzed</Badge>;
}

export default function DocumentsPage() {
  const { b, business, on } = useBiz();
  const navigate = useNavigate();
  // Amicable can open this page already filtered (?q=... or ?category=...), also while it's open.
  const [search] = useSearchParams();
  const [q, setQ] = useState(search.get("q") ?? "");
  const [cat, setCat] = useState(search.get("category") ?? "");
  useEffect(() => {
    if (search.has("q") || search.has("category")) { setQ(search.get("q") ?? ""); setCat(search.get("category") ?? ""); }
  }, [search]);
  const [upCat, setUpCat] = useState("Other");
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (cat) params.set("category", cat);
  const { data, error, reload } = useLoad<DocumentRecord[]>(b(`/documents?${params}`));
  const fileRef = useRef<HTMLInputElement>(null);
  const up = useAction();

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const doc = await up.run(() => upload<DocumentRecord>(b("/documents/upload"), f, { category: upCat }));
    if (fileRef.current) fileRef.current.value = "";
    if (doc) navigate(`/app/documents/${doc.id}?analyze=1`);
    else reload();
  };

  const tz = business.timezone;
  return (
    <>
      <PageHeader
        title="Documents"
        icon="FileText"
        subtitle="Upload contracts, permits, invoices and forms. The AI summarizes them and flags what's missing or expiring."
        actions={on("doc_generator") ? <Link className="b" to="/app/documents/new"><Icon name="Sparkles" size={16} /> Draft a document</Link> : undefined}
      />
      {(on("documents") || on("form_assistant")) && (
        <Card title={<><Icon name="Upload" /> Upload</>}>
          <div className="row">
            <select className="in" style={{ width: "auto" }} value={upCat} onChange={(e) => setUpCat(e.target.value)} aria-label="Category for the upload">
              {DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
            <input ref={fileRef} type="file" accept={ACCEPT} className="sr-only" id="doc-file" onChange={(e) => onFile(e.target.files?.[0])} />
            <label htmlFor="doc-file" className="b b-primary" aria-disabled={up.busy}>{up.busy ? "Uploading…" : "Choose a file"}</label>
            <span className="small faint">PDF, Word (.docx), text, CSV or images · up to 10 MB</span>
          </div>
          <ErrorNote error={up.error} />
        </Card>
      )}
      <div className="row">
        <input className="in grow" style={{ minWidth: 200 }} placeholder="Search titles and contents…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search documents" />
        <select className="in" style={{ width: "auto" }} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>
      <ErrorNote error={error} />
      {!data ? <Spinner /> : data.length === 0 ? (
        <Card><Empty icon="FileText" title={q || cat ? "No documents match" : "No documents yet"}>Upload your first file above.</Empty></Card>
      ) : (
        <div className="ui-card tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Document</th><th>Category</th><th>Status</th><th>Expires</th><th>Added</th></tr></thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.id} className="click" onClick={() => navigate(`/app/documents/${d.id}`)}>
                  <td>
                    <Link to={`/app/documents/${d.id}`} onClick={(e) => e.stopPropagation()}><b>{d.title}</b></Link>
                    {d.aiDraft && <> <Badge tone="violet">AI draft</Badge></>}
                    {d.summary && <div className="tiny faint" style={{ maxWidth: 520, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.summary}</div>}
                  </td>
                  <td className="small">{d.category}</td>
                  <td>{d.source === "generated" ? <Badge tone="violet">Generated</Badge> : analysisBadge(d)}</td>
                  <td className="small nowrap">{d.expiresAt ? <span style={{ color: d.expiresAt < Date.now() + 30 * 86_400_000 ? "var(--c-amber)" : undefined }}>{dateOnly(d.expiresAt, tz)}</span> : "—"}</td>
                  <td className="small nowrap">{dateOnly(d.createdAt, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
