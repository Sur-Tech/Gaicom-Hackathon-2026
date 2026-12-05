import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Field, Icon, Modal, PageHeader, Spinner, dateTime, useAction, useLoad } from "../../components/ui";
import { localDate, zonedToEpoch } from "../../../shared/time";
import type { Task } from "../../../shared/platformTypes";

/** "YYYY-MM-DDTHH:mm" in the business's time zone ⇄ epoch ms. */
export function toLocalInput(t: number | null, tz: string): string {
  if (!t) return "";
  const hm = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(t);
  return `${localDate(t, tz)}T${hm}`;
}
export function fromLocalInput(v: string, tz: string): number | null {
  if (!v) return null;
  const [d, hm] = v.split("T");
  return zonedToEpoch(d, hm || "09:00", tz);
}

export function TaskForm({ initial, customerId, initialTitle, onDone, onCancel }: { initial?: Task; customerId?: string; initialTitle?: string; onDone: (t: Task) => void; onCancel: () => void }) {
  const { b, business } = useBiz();
  const tz = business.timezone;
  const [title, setTitle] = useState(initial?.title ?? initialTitle ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [due, setDue] = useState(toLocalInput(initial?.dueAt ?? null, tz));
  const [priority, setPriority] = useState<Task["priority"]>(initial?.priority ?? "normal");
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { title, notes: notes || null, dueAt: fromLocalInput(due, tz), priority };
    if (!initial && customerId) body.customerId = customerId;
    const t = await run(() => api<Task>(initial ? b(`/tasks/${initial.id}`) : b("/tasks"), { method: initial ? "PUT" : "POST", body }));
    if (t) onDone(t);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Task" required><input className="in" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <div className="form-grid">
        <Field label="Due" help={`Time zone: ${tz}`}><input className="in" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="Priority">
          <select className="in" value={priority} onChange={(e) => setPriority(e.target.value as Task["priority"])}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
        </Field>
      </div>
      <Field label="Notes"><textarea className="in" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function TasksPage() {
  const { b, business } = useBiz();
  const [search] = useSearchParams();
  const [showDone, setShowDone] = useState(search.get("done") === "1");
  useEffect(() => { if (search.get("done") === "1") setShowDone(true); }, [search]);
  const [editing, setEditing] = useState<Task | "new" | null>(null);
  const { data, error, reload } = useLoad<Task[]>(b(`/tasks${showDone ? "?done=1" : ""}`));
  const act = useAction();
  const tz = business.timezone;
  const now = Date.now();
  const setStatus = async (t: Task, status: "open" | "done") => {
    await act.run(() => api(b(`/tasks/${t.id}`), { method: "PUT", body: { status } }));
    reload();
  };
  const remove = async (t: Task) => {
    if (!confirm(`Delete “${t.title}”?`)) return;
    await act.run(() => api(b(`/tasks/${t.id}`), { method: "DELETE" }));
    reload();
  };
  const open = data?.filter((t) => t.status === "open") ?? [];
  const groups: [string, Task[]][] = [
    ["Overdue", open.filter((t) => t.dueAt && t.dueAt < now)],
    ["Upcoming", open.filter((t) => t.dueAt && t.dueAt >= now)],
    ["No due date", open.filter((t) => !t.dueAt)],
    ...(showDone ? ([["Done", data?.filter((t) => t.status === "done") ?? []]] as [string, Task[]][]) : []),
  ];
  return (
    <>
      <PageHeader title="Tasks & Reminders" icon="CheckSquare" subtitle="Your to-do list. The assistant, receptionist and document reviews add tasks here too." actions={<button className="b b-primary" onClick={() => setEditing("new")}><Icon name="Plus" size={16} /> New task</button>} />
      <label className="check small"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show completed</label>
      <ErrorNote error={error ?? act.error} />
      {!data ? <Spinner /> : data.length === 0 ? <Card><Empty icon="CheckSquare" title="Nothing to do">Add a task, or ask the assistant: “remind me to renew the permit next Friday”.</Empty></Card> : (
        groups.filter(([, l]) => l.length).map(([label, list]) => (
          <Card key={label} title={<>{label} <Badge tone={label === "Overdue" ? "red" : "gray"}>{list.length}</Badge></>} pad={false}>
            <div className="list">
              {list.map((t) => (
                <div key={t.id} className="list-item">
                  <input type="checkbox" style={{ width: 18, height: 18, accentColor: "var(--c-brand)" }} checked={t.status === "done"} onChange={() => setStatus(t, t.status === "done" ? "open" : "done")} aria-label={`Mark “${t.title}” ${t.status === "done" ? "not done" : "done"}`} />
                  <div className="main">
                    <b style={{ textDecoration: t.status === "done" ? "line-through" : undefined }}>{t.title}</b>
                    <span>
                      {t.dueAt ? `Due ${dateTime(t.dueAt, tz)}` : "No due date"}
                      {t.customerName && <> · <Link to={`/app/customers/${t.customerId}`}>{t.customerName}</Link></>}
                      {t.source !== "manual" && ` · from ${t.source}`}
                    </span>
                  </div>
                  {t.priority === "high" && <Badge tone="red">High</Badge>}
                  <button className="icon-btn" onClick={() => setEditing(t)} aria-label={`Edit ${t.title}`}><Icon name="Pencil" size={16} /></button>
                  <button className="icon-btn" onClick={() => remove(t)} aria-label={`Delete ${t.title}`}><Icon name="Trash2" size={16} /></button>
                </div>
              ))}
            </div>
          </Card>
        ))
      )}
      {editing && (
        <Modal title={editing === "new" ? "New task" : "Edit task"} onClose={() => setEditing(null)}>
          <TaskForm initial={editing === "new" ? undefined : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} />
        </Modal>
      )}
    </>
  );
}
