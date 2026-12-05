import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { AiOffNote, Card, ErrorNote, Field, Note, PageHeader, useAction } from "../../components/ui";
import type { DocumentRecord } from "../../../shared/platformTypes";

const TYPES: { id: string; label: string; hint: string }[] = [
  { id: "letter", label: "Business letter", hint: "e.g. A letter to our landlord asking to renew the lease for 2 more years at the same rent." },
  { id: "proposal", label: "Proposal", hint: "e.g. A catering proposal for a 60-person office lunch on Jan 15, pizza and salads, delivered at noon." },
  { id: "agreement", label: "Service agreement (draft)", hint: "e.g. A simple agreement for weekly lawn care, $45 per visit, April to October, 14-day payment terms." },
  { id: "form", label: "Business form", hint: "e.g. A new client intake form for a home-cleaning service." },
  { id: "policy", label: "Policy or procedure", hint: "e.g. A one-page closing checklist for kitchen staff." },
  { id: "other", label: "Other document", hint: "Describe what you need." },
];

export default function DocumentNewPage() {
  const { b, aiAvailable } = useBiz();
  const navigate = useNavigate();
  const [docType, setDocType] = useState("letter");
  const [instructions, setInstructions] = useState("");
  const { busy, error, run } = useAction();
  const t = TYPES.find((x) => x.id === docType)!;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const doc = await run(() => api<DocumentRecord>(b("/documents/generate"), { body: { docType, instructions } }));
    if (doc) navigate(`/app/documents/${doc.id}`);
  };
  return (
    <>
      <PageHeader title="Draft a document" icon="Sparkles" subtitle="Describe what you need. The AI writes a first draft using your business details, and saves it to Documents." actions={<Link className="b" to="/app/documents">Back</Link>} />
      <AiOffNote available={aiAvailable} />
      <Card>
        <form className="stack" onSubmit={submit}>
          <div className="chips" role="group" aria-label="Document type">
            {TYPES.map((x) => <button type="button" key={x.id} className="chip" aria-pressed={docType === x.id} onClick={() => setDocType(x.id)}>{x.label}</button>)}
          </div>
          <Field label="What should it say?" help="Include names, dates, amounts and anything specific. Missing details become [placeholders].">
            <textarea className="in" rows={6} required minLength={5} placeholder={t.hint} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </Field>
          {docType === "agreement" && <Note tone="warn">Agreements are plain-English drafts. They are not legal advice and are not reviewed for enforceability — have a qualified professional review before signing.</Note>}
          <ErrorNote error={error} />
          <div className="row"><button className="b b-primary" disabled={busy || !aiAvailable || instructions.trim().length < 5}>{busy ? "Writing…" : "Write draft"}</button></div>
        </form>
      </Card>
    </>
  );
}
