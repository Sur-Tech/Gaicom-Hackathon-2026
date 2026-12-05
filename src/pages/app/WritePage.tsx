// AI writer: emails/messages, marketing content, upsell ideas. Output is always a draft to copy.
import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Card, ErrorNote, Field, PageHeader, copyText, useAction } from "../../components/ui";

const PURPOSES = ["reply to a customer", "follow-up", "new customer welcome", "payment reminder", "apology / service recovery", "rewrite my text professionally", "other"];
const FORMATS = ["social media posts", "promotion idea", "advertisement", "marketing email", "product or service descriptions"];
type Kind = "email" | "marketing" | "upsell";

export default function WritePage() {
  const { kind: k } = useParams();
  const navigate = useNavigate();
  const { b, on, aiAvailable } = useBiz();
  const kinds = ([["email", "Emails & messages", "email_assistant"], ["marketing", "Marketing", "marketing"], ["upsell", "Upsell ideas", "upsell"]] as [Kind, string, string][]).filter((x) => on(x[2]));
  const kind: Kind = kinds.some((x) => x[0] === k) ? (k as Kind) : kinds[0]?.[0] ?? "email";
  const [out, setOut] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();

  const [email, setEmail] = useState({ purpose: PURPOSES[0], recipient: "", tone: "", context: "" });
  const [mkt, setMkt] = useState({ format: FORMATS[0], goal: "", channel: "", useData: true });
  const [focus, setFocus] = useState("");

  const go = async (e: FormEvent) => {
    e.preventDefault();
    const body = kind === "email" ? email : kind === "marketing" ? mkt : { focus };
    const r = await run(() => api<{ text: string }>(b(`/write/${kind}`), { body }));
    if (r) setOut(r.text);
  };

  return (
    <>
      <PageHeader title="AI Writer" icon="Mail" subtitle="Drafts you can edit and copy. Nothing is sent automatically." />
      <div className="tabs" role="tablist">
        {kinds.map(([id, label]) => <button key={id} role="tab" aria-selected={kind === id} onClick={() => { setOut(null); navigate(`/app/write/${id}`); }}>{label}</button>)}
      </div>
      <AiOffNote available={aiAvailable} />
      <div className="grid-2" style={{ alignItems: "start" }}>
        <Card>
          <form className="stack" onSubmit={go}>
            {kind === "email" && (
              <>
                <Field label="What kind of message?">
                  <select className="in" value={email.purpose} onChange={(e) => setEmail({ ...email, purpose: e.target.value })}>{PURPOSES.map((p) => <option key={p}>{p}</option>)}</select>
                </Field>
                <div className="form-grid">
                  <Field label="To (optional)"><input className="in" value={email.recipient} onChange={(e) => setEmail({ ...email, recipient: e.target.value })} placeholder="e.g. Denise Park" /></Field>
                  <Field label="Tone (optional)"><input className="in" value={email.tone} onChange={(e) => setEmail({ ...email, tone: e.target.value })} placeholder="Uses your default tone" /></Field>
                </div>
                <Field label={email.purpose === "rewrite my text professionally" ? "Your text" : "What's it about?"} help="Paste the customer's message or describe the situation.">
                  <textarea className="in" rows={7} required minLength={3} value={email.context} onChange={(e) => setEmail({ ...email, context: e.target.value })} />
                </Field>
              </>
            )}
            {kind === "marketing" && (
              <>
                <Field label="What do you need?">
                  <select className="in" value={mkt.format} onChange={(e) => setMkt({ ...mkt, format: e.target.value })}>{FORMATS.map((p) => <option key={p}>{p}</option>)}</select>
                </Field>
                <Field label="Goal" help="e.g. Fill slow Tuesday nights · Announce our new fall listings · Promote catering for the holidays">
                  <textarea className="in" rows={4} required minLength={3} value={mkt.goal} onChange={(e) => setMkt({ ...mkt, goal: e.target.value })} />
                </Field>
                <Field label="Channel (optional)"><input className="in" value={mkt.channel} onChange={(e) => setMkt({ ...mkt, channel: e.target.value })} placeholder="Instagram, Facebook, flyer, email…" /></Field>
                <label className="check"><input type="checkbox" checked={mkt.useData} onChange={(e) => setMkt({ ...mkt, useData: e.target.checked })} /> <span>Use my real sales and booking patterns (no invented numbers)</span></label>
              </>
            )}
            {kind === "upsell" && (
              <Field label="Focus (optional)" help="Ideas are based on your menu or services and your real recent activity.">
                <input className="in" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="e.g. raise average order size on weekdays" />
              </Field>
            )}
            <ErrorNote error={error} />
            <div className="row"><button className="b b-primary" disabled={busy || !aiAvailable}>{busy ? "Writing…" : out ? "Write again" : "Write it"}</button></div>
          </form>
        </Card>
        <Card title="Draft" actions={out ? <button className="b b-sm" onClick={async () => { setCopied(await copyText(out)); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy"}</button> : undefined}>
          {out ? <Markdown text={out} /> : <p className="muted small">Your draft appears here. Review it before you send or post it.</p>}
        </Card>
      </div>
    </>
  );
}
