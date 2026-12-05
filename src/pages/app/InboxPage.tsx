// Customer conversations from website chat, the AI receptionist and messages left for staff.
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Icon, PageHeader, Spinner, ago, dateTime, useAction, useLoad } from "../../components/ui";
import type { Conversation } from "../../../shared/platformTypes";

type Filter = "needs_reply" | "open" | "resolved" | "all";
const STATUS_TONE = { needs_reply: "amber", open: "blue", resolved: "green" } as const;

function Thread({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { b, business, on, aiAvailable } = useBiz();
  const { data: c, error, setData } = useLoad<Conversation>(b(`/conversations/${id}`));
  const [note, setNote] = useState("");
  const act = useAction();
  if (error) return <ErrorNote error={error} />;
  if (!c) return <Spinner />;
  const tz = business.timezone;
  const addNote = async (resolve: boolean) => {
    const r = await act.run(() => api<Conversation>(b(`/conversations/${id}/notes`), { body: { content: note, resolve } }));
    if (r) { setData(r); setNote(""); onChanged(); }
  };
  const setStatus = async (status: Conversation["status"]) => {
    const r = await act.run(() => api<Conversation>(b(`/conversations/${id}`), { method: "PUT", body: { status } }));
    if (r) { setData({ ...c, ...r, messages: c.messages }); onChanged(); }
  };
  const draft = async () => {
    const r = await act.run(() => api<{ text: string }>(b(`/conversations/${id}/draft-reply`), { method: "POST" }));
    if (r) setNote(r.text);
  };
  return (
    <Card
      title={<>{c.customerId ? <Link to={`/app/customers/${c.customerId}`}>{c.customerName ?? "Customer"}</Link> : c.customerName ?? "Visitor"} <Badge tone={STATUS_TONE[c.status]}>{c.status.replace("_", " ")}</Badge></>}
      actions={c.status !== "resolved" ? <button className="b b-sm" onClick={() => setStatus("resolved")} disabled={act.busy}>Mark resolved</button> : <button className="b b-sm" onClick={() => setStatus("open")} disabled={act.busy}>Reopen</button>}
    >
      <div className="stack">
        <div className="small muted">{c.channel === "phone" ? "Phone call (simulated)" : c.channel === "chat" ? "Website chat" : "Message"}{c.contact && ` · ${c.contact}`} · started {dateTime(c.createdAt, tz)}</div>
        {c.summary && <div className="note note-info"><Icon name="Sparkles" size={16} /> <span><b>What they need:</b> {c.summary}</span></div>}
        <div className="stack-sm" style={{ maxHeight: 420, overflowY: "auto" }}>
          {(c.messages ?? []).map((m, i) => (
            <div key={i} className={`msg ${m.role === "customer" ? "ai" : m.role === "staff" ? "staff" : m.role === "system" ? "sys" : "me"}`} style={m.role === "assistant" ? { background: "#fdeced", color: "var(--c-ink)" } : undefined}>
              <div className="tiny" style={{ opacity: 0.7, marginBottom: 2 }}>{m.role === "assistant" ? "AI assistant" : m.role === "staff" ? "Staff note" : m.role === "customer" ? c.customerName ?? "Customer" : ""}</div>
              {m.content}
            </div>
          ))}
        </div>
        <label className="ui-field">
          <span className="ui-label">Staff note / your reply</span>
          <textarea className="in" rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Record what you told the customer, or draft a reply to send yourself." />
          <span className="ui-help">Saved to this conversation. Replies aren't sent automatically — email/SMS sending needs an integration that isn't connected.</span>
        </label>
        <ErrorNote error={act.error} />
        <div className="row">
          <button className="b b-primary" disabled={act.busy || !note.trim()} onClick={() => addNote(true)}>Save and resolve</button>
          <button className="b" disabled={act.busy || !note.trim()} onClick={() => addNote(false)}>Save note</button>
          {on("email_assistant") && <button className="b b-ghost" disabled={act.busy || !aiAvailable} onClick={draft}><Icon name="Sparkles" size={14} /> {act.busy ? "Working…" : "Draft a reply with AI"}</button>}
        </div>
      </div>
    </Card>
  );
}

export default function InboxPage() {
  const { b } = useBiz();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("needs_reply");
  const { data, error, reload } = useLoad<Conversation[]>(b(`/conversations${filter === "all" ? "" : `?status=${filter}`}`));
  const selected = params.get("c");
  return (
    <>
      <PageHeader title="Inbox" icon="Inbox" subtitle="Conversations from website chat and the AI receptionist. Anything the AI couldn't handle lands in “Needs reply”." />
      <div className="chips" role="group" aria-label="Filter">
        {([["needs_reply", "Needs reply"], ["open", "Open"], ["resolved", "Resolved"], ["all", "All"]] as [Filter, string][]).map(([k, l]) => <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      <ErrorNote error={error} />
      <div className="grid-2" style={{ gridTemplateColumns: "minmax(280px, 1fr) minmax(320px, 1.6fr)", alignItems: "start" }}>
        <Card pad={false}>
          {!data ? <Spinner /> : data.length === 0 ? <Empty icon="Inbox" title="Nothing here">{filter === "needs_reply" ? "No one is waiting on you." : undefined}</Empty> : (
            <div className="list">
              {data.map((c) => (
                <button key={c.id} className="list-item" onClick={() => setParams({ c: c.id })} style={selected === c.id ? { background: "var(--c-brand-soft)" } : undefined}>
                  <span className="lead-icon"><Icon name={c.channel === "phone" ? "Phone" : "MessageCircle"} size={16} /></span>
                  <div className="main"><b>{c.customerName ?? "Visitor"}</b><span>{c.summary ?? c.lastMessage ?? "—"}</span></div>
                  <span className="tiny faint nowrap">{ago(c.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </Card>
        {selected ? <Thread key={selected} id={selected} onChanged={reload} /> : <Card><Empty icon="MessageCircle" title="Pick a conversation" /></Card>}
      </div>
    </>
  );
}
