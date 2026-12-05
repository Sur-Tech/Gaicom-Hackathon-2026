import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Field, Icon, Modal, PageHeader, Spinner, ago, useAction, useLoad } from "../../components/ui";
import { LEAD_STAGES } from "../../../shared/platform";
import type { Customer } from "../../../shared/platformTypes";

export function CustomerForm({ initial, leads, onDone, onCancel }: { initial?: Customer; leads: boolean; onDone: (c: Customer) => void; onCancel: () => void }) {
  const { b } = useBiz();
  const [f, setF] = useState({
    name: initial?.name ?? "", email: initial?.email ?? "", phone: initial?.phone ?? "", notes: initial?.notes ?? "",
    tags: initial?.tags.join(", ") ?? "", stage: initial?.stage ?? (leads ? "new" : ""), leadType: initial?.leadType ?? "", marketingOptIn: initial?.marketingOptIn ?? false,
  });
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      name: f.name, email: f.email || null, phone: f.phone || null, notes: f.notes || null,
      tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20), stage: f.stage || null, leadType: f.leadType || null, marketingOptIn: f.marketingOptIn,
    };
    const c = await run(() => api<Customer>(initial ? b(`/customers/${initial.id}`) : b("/customers"), { method: initial ? "PUT" : "POST", body }));
    if (c) onDone(c);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Name" required><input className="in" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email"><input className="in" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Phone"><input className="in" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Tags" help="Comma separated"><input className="in" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
        {leads && (
          <>
            <Field label="Pipeline stage">
              <select className="in" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>
                <option value="">Not a lead</option>
                {LEAD_STAGES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
              </select>
            </Field>
            <Field label="Looking to">
              <select className="in" value={f.leadType} onChange={(e) => setF({ ...f, leadType: e.target.value })}>
                <option value="">—</option><option value="buyer">Buy</option><option value="seller">Sell</option><option value="renter">Rent</option><option value="landlord">Lease out</option>
              </select>
            </Field>
          </>
        )}
      </div>
      <Field label="Notes"><textarea className="in" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={f.marketingOptIn} onChange={(e) => setF({ ...f, marketingOptIn: e.target.checked })} /> <span>Agreed to receive marketing messages</span></label>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function CustomersPage() {
  const { b, on } = useBiz();
  const navigate = useNavigate();
  // Amicable can open this page already filtered (?q=...), also while it's open.
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  useEffect(() => { if (params.has("q")) setQ(params.get("q") ?? ""); }, [params]);
  const [adding, setAdding] = useState(false);
  const { data, error } = useLoad<Customer[]>(b(`/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`));
  const leads = on("re_leads");
  return (
    <>
      <PageHeader title="Customers" icon="Users" subtitle="Everyone who has ordered, booked, called or chatted — plus anyone you add." actions={<button className="b b-primary" onClick={() => setAdding(true)}><Icon name="Plus" size={16} /> Add customer</button>} />
      <input className="in" placeholder="Search by name, email, phone or notes…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers" />
      <ErrorNote error={error} />
      {!data ? <Spinner /> : data.length === 0 ? (
        <Card><Empty icon="Users" title={q ? "No one matches" : "No customers yet"}>Customers appear here automatically when they order, book or message you.</Empty></Card>
      ) : (
        <div className="ui-card tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Name</th><th>Contact</th>{leads && <th>Stage</th>}<th>Source</th><th>Last activity</th></tr></thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.id} className="click" onClick={() => navigate(`/app/customers/${c.id}`)}>
                  <td><b>{c.name}</b>{c.tags.length > 0 && <div className="row" style={{ gap: 4, marginTop: 3 }}>{c.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>}</td>
                  <td className="small">{c.phone}{c.phone && c.email && <br />}{c.email}</td>
                  {leads && <td>{c.stage ? <Badge tone="blue">{c.stage}</Badge> : "—"}</td>}
                  <td className="small muted">{c.source}</td>
                  <td className="small nowrap">{ago(c.lastActivityAt ?? c.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && (
        <Modal title="Add customer" onClose={() => setAdding(false)}>
          <CustomerForm leads={leads} onCancel={() => setAdding(false)} onDone={(c) => navigate(`/app/customers/${c.id}`)} />
        </Modal>
      )}
    </>
  );
}
