import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Icon, Modal, PageHeader, Spinner, dateOnly, dateTime, money, useAction, useLoad } from "../../components/ui";
import type { Appointment, Conversation, Customer, Invoice, Task } from "../../../shared/platformTypes";
import { CustomerForm } from "./CustomersPage";
import { TaskForm } from "./TasksPage";

interface History {
  customer: Customer;
  history: { tasks: Task[]; appointments: Appointment[]; conversations: Conversation[]; invoices: Invoice[]; orders: { id: string; number: number; status: string; totalCents: number; createdAt: number }[] };
}

export default function CustomerDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { b, business, on, can } = useBiz();
  const { data, error, reload } = useLoad<History>(b(`/customers/${id}`));
  const [editing, setEditing] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const act = useAction();
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;
  const { customer: c, history: h } = data;
  const tz = business.timezone;
  const remove = async () => {
    if (!confirm(`Delete ${c.name}? Their past orders, bookings and invoices are kept but unlinked.`)) return;
    if (await act.run(() => api(b(`/customers/${c.id}`), { method: "DELETE" }))) navigate("/app/customers");
  };
  const empty = !h.tasks.length && !h.appointments.length && !h.conversations.length && !h.invoices.length && !h.orders.length;
  return (
    <>
      <PageHeader
        title={c.name}
        icon="User"
        subtitle={<>{c.stage && <Badge tone="blue">{c.stage}</Badge>} {c.leadType && <Badge>{c.leadType}</Badge>} Added {dateOnly(c.createdAt, tz)} · source: {c.source}</>}
        actions={
          <>
            <Link className="b" to={on("re_leads") ? "/app/leads" : "/app/customers"}>Back</Link>
            {on("tasks") && <button className="b" onClick={() => setAddingTask(true)}><Icon name="Plus" size={16} /> Follow-up task</button>}
            <button className="b" onClick={() => setEditing(true)}>Edit</button>
            {can("manager") && <button className="b b-danger" onClick={remove} disabled={act.busy}>Delete</button>}
          </>
        }
      />
      <ErrorNote error={act.error} />
      <div className="dash-grid">
        <div className="stack">
          {empty && <Card><Empty icon="Clock" title="No history yet">Orders, bookings, messages and invoices for {c.name} will show here.</Empty></Card>}
          {h.conversations.length > 0 && (
            <Card title={<><Icon name="MessageCircle" /> Conversations</>} pad={false}>
              <div className="list">{h.conversations.map((x) => (
                <Link key={x.id} className="list-item" to={`/app/inbox?c=${x.id}`}>
                  <div className="main"><b>{x.summary ?? x.lastMessage ?? "Conversation"}</b><span>{x.channel} · {dateTime(x.updatedAt, tz)}</span></div>
                  <Badge tone={x.status === "needs_reply" ? "amber" : x.status === "resolved" ? "green" : "gray"}>{x.status.replace("_", " ")}</Badge>
                </Link>
              ))}</div>
            </Card>
          )}
          {h.appointments.length > 0 && (
            <Card title={<><Icon name="CalendarDays" /> Appointments</>} pad={false}>
              <div className="list">{h.appointments.map((a) => (
                <div key={a.id} className="list-item"><div className="main"><b>{a.service}</b><span>{dateTime(a.startsAt, tz)}</span></div><Badge>{a.status}</Badge></div>
              ))}</div>
            </Card>
          )}
          {h.orders.length > 0 && (
            <Card title={<><Icon name="ShoppingBag" /> Orders</>} pad={false}>
              <div className="list">{h.orders.map((o) => (
                <div key={o.id} className="list-item"><div className="main"><b>Order #{o.number}</b><span>{dateTime(o.createdAt, tz)}</span></div><span className="tabular">{money(o.totalCents)}</span><Badge>{o.status}</Badge></div>
              ))}</div>
            </Card>
          )}
          {h.invoices.length > 0 && (
            <Card title={<><Icon name="Receipt" /> Invoices & quotes</>} pad={false}>
              <div className="list">{h.invoices.map((i) => (
                <Link key={i.id} className="list-item" to={`/app/finance/${i.id}`}><div className="main"><b>{i.number}</b><span>{i.kind} · {dateOnly(i.issuedAt, tz)}</span></div><span className="tabular">{money(i.totalCents)}</span><Badge>{i.status}</Badge></Link>
              ))}</div>
            </Card>
          )}
        </div>
        <div className="stack">
          <Card title="Contact">
            <div className="stack-sm small">
              {c.phone && <div><Icon name="Phone" size={14} /> {c.phone}</div>}
              {c.email && <div><Icon name="Mail" size={14} /> {c.email}</div>}
              {(c.phone || c.email) && <div className="muted">To reach them, ask Amicable: “{c.email ? "email" : "call"} {c.name.split(/\s+/)[0]} about…”</div>}
              {!c.phone && !c.email && <div className="muted">No contact details.</div>}
              <div className="muted">{c.marketingOptIn ? "Agreed to marketing messages" : "No marketing consent recorded"}</div>
              {c.tags.length > 0 && <div className="row" style={{ gap: 4 }}>{c.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}
            </div>
          </Card>
          {c.notes && <Card title="Notes"><p className="small" style={{ whiteSpace: "pre-wrap" }}>{c.notes}</p></Card>}
          {on("tasks") && (
            <Card title="Tasks" pad={false}>
              {h.tasks.length ? <div className="list">{h.tasks.map((t) => (
                <div key={t.id} className="list-item"><div className="main"><b style={{ textDecoration: t.status === "done" ? "line-through" : undefined }}>{t.title}</b><span>{t.dueAt ? `Due ${dateTime(t.dueAt, tz)}` : "No due date"}</span></div></div>
              ))}</div> : <Empty icon="CheckSquare" title="No tasks" />}
            </Card>
          )}
        </div>
      </div>
      {editing && <Modal title={`Edit ${c.name}`} onClose={() => setEditing(false)}><CustomerForm initial={c} leads={on("re_leads")} onCancel={() => setEditing(false)} onDone={() => { setEditing(false); reload(); }} /></Modal>}
      {addingTask && <Modal title={`Follow-up for ${c.name}`} onClose={() => setAddingTask(false)}><TaskForm customerId={c.id} initialTitle={`Follow up with ${c.name}`} onCancel={() => setAddingTask(false)} onDone={() => { setAddingTask(false); reload(); }} /></Modal>}
    </>
  );
}
