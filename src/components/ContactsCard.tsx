// Settings: the team & suppliers Amicable can email or call by name, and the log of the emails
// and calls it has sent. Both fill up mostly by talking to Amicable ("our cheese supplier is
// Jersey Dairy, orders@jerseydairy.com"); the forms here are for checking and fixing.
import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useBiz } from "../session";
import { Badge, Card, ErrorNote, Icon, Spinner, dateTime, useAction, useLoad } from "./ui";

type Kind = "staff" | "supplier" | "other";
interface Contact { id: string; kind: Kind; name: string; role: string | null; phone: string | null; email: string | null; notes: string | null }
interface Entry { id: string; channel: "email" | "call"; to: string; toName: string | null; subject: string | null; body: string; status: string; detail: string | null; createdAt: number }
interface OutboundResponse { entries: Entry[]; emailConnected: boolean; callsConnected: boolean; callStatusUpdates: boolean }

const KIND_LABEL: Record<Kind, string> = { staff: "Team", supplier: "Supplier", other: "Other" };
const EMPTY = { kind: "staff" as Kind, name: "", role: "", phone: "", email: "", notes: "" };

export function ContactsCard() {
  const { b, can } = useBiz();
  const { data, error, reload } = useLoad<Contact[]>(b("/contacts"));
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const act = useAction();
  const canEdit = can("manager");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { kind: form.kind, name: form.name, role: form.role || null, phone: form.phone || null, email: form.email || null, notes: form.notes || null };
    const ok = await act.run(() => (editing ? api(b(`/contacts/${editing}`), { method: "PUT", body }) : api(b("/contacts"), { body })));
    if (ok) { setForm(EMPTY); setEditing(null); reload(); }
  };
  const remove = async (c: Contact) => {
    if (!confirm(`Delete ${c.name} from your contacts?`)) return;
    if (await act.run(() => api(b(`/contacts/${c.id}`), { method: "DELETE" }))) reload();
  };
  const edit = (c: Contact) => {
    setEditing(c.id);
    setForm({ kind: c.kind, name: c.name, role: c.role ?? "", phone: c.phone ?? "", email: c.email ?? "", notes: c.notes ?? "" });
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <Card title={<span id="contacts">Staff & suppliers</span>} pad={false}>
      <ErrorNote error={error ?? act.error} />
      {!data ? <Spinner /> : data.length === 0 ? (
        <p className="ui-card-body small muted">Nobody saved yet. Tell Amicable about your team and suppliers (“our cheese supplier is Jersey Dairy, orders@jerseydairy.com”), or add them here. Then you can say “email the schedule to Sarah” or “call our cheese supplier”.</p>
      ) : (
        <div className="list">
          {data.map((c) => (
            <div key={c.id} className="list-item">
              <div className="main">
                <b>{c.name}</b>
                <span>{[c.role, c.phone, c.email].filter(Boolean).join(" · ") || "No phone or email yet"}</span>
              </div>
              <Badge tone={c.kind === "supplier" ? "blue" : c.kind === "staff" ? "violet" : "gray"}>{KIND_LABEL[c.kind]}</Badge>
              {canEdit && <button className="icon-btn" onClick={() => edit(c)} aria-label={`Edit ${c.name}`}><Icon name="Pencil" size={16} /></button>}
              {canEdit && <button className="icon-btn" onClick={() => remove(c)} aria-label={`Delete ${c.name}`}><Icon name="Trash2" size={16} /></button>}
            </div>
          ))}
        </div>
      )}
      {canEdit && (
        <form className="ui-card-body stack-sm" onSubmit={save} style={{ borderTop: "1px solid var(--c-line)" }}>
          <span className="ui-label">{editing ? "Edit contact" : "Add someone"}</span>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <select className="in" style={{ width: "auto" }} aria-label="Type" value={form.kind} onChange={set("kind")}>
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
            <input className="in grow" required placeholder="Name" aria-label="Name" value={form.name} onChange={set("name")} />
            <input className="in grow" placeholder="Role (e.g. line cook, cheese supplier)" aria-label="Role" value={form.role} onChange={set("role")} />
          </div>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <input className="in grow" type="tel" placeholder="Phone" aria-label="Phone" value={form.phone} onChange={set("phone")} />
            <input className="in grow" type="email" placeholder="Email" aria-label="Email" value={form.email} onChange={set("email")} />
          </div>
          <input className="in" placeholder="Notes (delivery days, order minimums…)" aria-label="Notes" value={form.notes} onChange={set("notes")} />
          <div className="row">
            <button className="b b-primary" disabled={act.busy}>{editing ? "Save" : "Add"}</button>
            {editing && <button type="button" className="b b-ghost" onClick={() => { setEditing(null); setForm(EMPTY); }}>Cancel</button>}
          </div>
        </form>
      )}
    </Card>
  );
}

const STATUS_TONE: Record<string, "green" | "amber" | "red" | "gray" | "blue"> = {
  sent: "green", completed: "green", queued: "gray", initiated: "gray", ringing: "blue", "in-progress": "blue",
  busy: "amber", "no-answer": "amber", canceled: "amber", failed: "red",
};

export function OutboundCard() {
  const { b, business } = useBiz();
  const { data, error } = useLoad<OutboundResponse>(b("/outbound"));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title={<span id="calls">Emails & calls by Amicable</span>} pad={false}>
      <ErrorNote error={error} />
      {!data ? <Spinner /> : (
        <>
          <p className="ui-card-body small muted" style={{ paddingBottom: 0 }}>
            Ask Amicable to email or call anyone (“Hey Amicable, call our cheese supplier to confirm tomorrow's delivery”). It shows you exactly what it will send and waits for your yes.
            {!data.emailConnected && " Email isn't connected yet (SMTP settings on the server)."}
            {!data.callsConnected && " Calling isn't connected yet (Twilio settings on the server)."}
          </p>
          {data.entries.length === 0 ? <p className="ui-card-body small muted">Nothing sent yet.</p> : (
            <div className="list">
              {data.entries.map((e) => (
                <div key={e.id} className="list-item" style={{ flexWrap: "wrap", cursor: "pointer" }} onClick={() => setOpen(open === e.id ? null : e.id)}>
                  <Icon name={e.channel === "email" ? "Mail" : "Phone"} size={16} />
                  <div className="main">
                    <b>{e.toName ?? e.to}{e.subject ? `: ${e.subject}` : ""}</b>
                    <span>{dateTime(e.createdAt, business.timezone)}{e.detail ? ` · ${e.detail}` : ""}</span>
                  </div>
                  <Badge tone={STATUS_TONE[e.status] ?? "gray"}>{e.status}</Badge>
                  {open === e.id && <pre className="small" style={{ whiteSpace: "pre-wrap", width: "100%", margin: 0 }}>{e.body}</pre>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
