// Invoices, quotes, receipts and expenses. Records only — no payment processing.
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Field, Icon, Modal, Note, PageHeader, Spinner, dateOnly, money, useAction, useLoad } from "../../components/ui";
import { EXPENSE_CATEGORIES } from "../../../shared/platform";
import type { Expense, Invoice } from "../../../shared/platformTypes";

type Tab = "invoice" | "quote" | "receipt" | "expenses";
interface Summary { months: { month: string; revenueCents: number; expensesCents: number }[]; expensesByCategory90d: { category: string; cents: number }[]; outstandingCents: number; outstandingCount: number; overdueCount: number }

export const INV_TONE: Record<Invoice["status"], "gray" | "blue" | "green" | "red" | "amber"> = { draft: "gray", sent: "blue", paid: "green", void: "gray", accepted: "green", declined: "red" };

export function InvoiceForm({ kind, onDone, onCancel }: { kind: "invoice" | "quote" | "receipt"; onDone: (i: Invoice) => void; onCancel: () => void }) {
  const { b, tools } = useBiz();
  const cfg = tools.find((t) => t.id === "invoices")?.config ?? {};
  const [customerName, setCustomerName] = useState("");
  const [contact, setContact] = useState("");
  const [items, setItems] = useState([{ description: "", quantity: "1", unit: "" }]);
  const [tax, setTax] = useState(String(cfg.taxRatePct ?? 0));
  const [dueIn, setDueIn] = useState(String(cfg.paymentTermsDays ?? 14));
  const [notes, setNotes] = useState("");
  const { busy, error, run } = useAction();
  const parsed = items.map((i) => ({ description: i.description.trim(), quantity: Number(i.quantity) || 0, unitCents: Math.round((Number(i.unit) || 0) * 100) }));
  const subtotal = parsed.reduce((s, i) => s + Math.round(i.quantity * i.unitCents), 0);
  const taxCents = Math.round((subtotal * (Number(tax) || 0)) / 100);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      kind, customerName, customerContact: contact || null, items: parsed.filter((i) => i.description && i.quantity > 0),
      taxRatePct: Number(tax) || 0, dueInDays: kind === "receipt" ? null : Number(dueIn) || 0, notes: notes || null,
    };
    const r = await run(() => api<Invoice>(b("/invoices"), { body }));
    if (r) onDone(r);
  };
  const setItem = (i: number, k: "description" | "quantity" | "unit", v: string) => setItems(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <form className="stack" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Customer" required><input className="in" required value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></Field>
        <Field label="Email or phone"><input className="in" value={contact} onChange={(e) => setContact(e.target.value)} /></Field>
      </div>
      <div className="stack-sm">
        <span className="ui-label">Line items</span>
        {items.map((it, i) => (
          <div key={i} className="row" style={{ flexWrap: "nowrap" }}>
            <input className="in grow" placeholder="Description" value={it.description} onChange={(e) => setItem(i, "description", e.target.value)} aria-label={`Item ${i + 1} description`} required={i === 0} />
            <input className="in" style={{ width: 80 }} type="number" min={0} step="any" value={it.quantity} onChange={(e) => setItem(i, "quantity", e.target.value)} aria-label={`Item ${i + 1} quantity`} />
            <input className="in" style={{ width: 110 }} type="number" min={0} step="0.01" placeholder="Price $" value={it.unit} onChange={(e) => setItem(i, "unit", e.target.value)} aria-label={`Item ${i + 1} unit price`} />
            <button type="button" className="icon-btn" disabled={items.length === 1} onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label={`Remove item ${i + 1}`}><Icon name="X" size={16} /></button>
          </div>
        ))}
        <div><button type="button" className="b b-sm" onClick={() => setItems([...items, { description: "", quantity: "1", unit: "" }])} disabled={items.length >= 50}><Icon name="Plus" size={14} /> Add line</button></div>
      </div>
      <div className="form-grid">
        <Field label="Tax rate (%)"><input className="in" type="number" min={0} max={30} step="0.001" value={tax} onChange={(e) => setTax(e.target.value)} /></Field>
        {kind !== "receipt" && <Field label={kind === "quote" ? "Valid for (days)" : "Due in (days)"}><input className="in" type="number" min={0} max={365} value={dueIn} onChange={(e) => setDueIn(e.target.value)} /></Field>}
      </div>
      <Field label="Notes"><textarea className="in" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === "invoice" && cfg.paymentInstructions ? "Uses your saved payment instructions" : ""} /></Field>
      <div className="row between"><span className="small muted">Subtotal {money(subtotal)} · tax {money(taxCents)}</span><b>Total {money(subtotal + taxCents)}</b></div>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy}>{busy ? "Saving…" : `Create ${kind}`}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

function ExpenseForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { b, business, aiAvailable } = useBiz();
  const [f, setF] = useState({ date: new Intl.DateTimeFormat("en-CA", { timeZone: business.timezone }).format(Date.now()), amount: "", vendor: "", description: "", category: EXPENSE_CATEGORIES[0] });
  const [hint, setHint] = useState("");
  const { busy, error, run } = useAction();
  const suggest = async () => {
    const r = await run(() => api<{ category: string; vendor: string | null; amountCents: number | null; description: string | null }>(b("/expenses/suggest"), { body: { text: hint } }));
    if (r) setF({ ...f, category: r.category, vendor: r.vendor ?? f.vendor, amount: r.amountCents != null ? (r.amountCents / 100).toFixed(2) : f.amount, description: r.description ?? f.description });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { spentAt: Date.parse(`${f.date}T12:00:00Z`), amountCents: Math.round(Number(f.amount) * 100), vendor: f.vendor || null, description: f.description || null, category: f.category };
    if (await run(() => api(b("/expenses"), { body }))) onDone();
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="stack-sm">
        <span className="ui-label">Describe it and let AI fill in the form (optional)</span>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input className="in grow" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="e.g. Restaurant Depot run, flour and cheese, $212.40" />
          <button type="button" className="b" disabled={busy || hint.trim().length < 2 || !aiAvailable} onClick={suggest}><Icon name="Sparkles" size={14} /> Fill</button>
        </div>
      </div>
      <div className="form-grid">
        <Field label="Date" required><input className="in" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Amount ($)" required><input className="in" type="number" min={0.01} step="0.01" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Vendor"><input className="in" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
        <Field label="Category"><select className="in" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
      </div>
      <Field label="Description"><input className="in" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy}>{busy ? "Saving…" : "Add expense"}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function FinancePage() {
  const { b, business, on } = useBiz();
  const navigate = useNavigate();
  const tabs = ([["invoice", "Invoices", "invoices"], ["quote", "Quotes", "invoices"], ["receipt", "Receipts", "invoices"], ["expenses", "Expenses", "expenses"]] as [Tab, string, string][]).filter((t) => on(t[2]));
  const [tab, setTab] = useState<Tab>(tabs[0]?.[0] ?? "invoice");
  const [creating, setCreating] = useState(false);
  const tz = business.timezone;
  const summary = useLoad<Summary>(b("/finance/summary"));
  const invoices = useLoad<Invoice[]>(tab !== "expenses" ? b(`/invoices?kind=${tab}`) : null);
  const expenses = useLoad<Expense[]>(tab === "expenses" ? b("/expenses") : null);
  const act = useAction();
  const s = summary.data;
  const maxMonth = Math.max(1, ...(s?.months.flatMap((m) => [m.revenueCents, m.expensesCents]) ?? [1]));
  const removeExpense = async (e: Expense) => {
    if (!confirm("Delete this expense?")) return;
    await act.run(() => api(b(`/expenses/${e.id}`), { method: "DELETE" }));
    expenses.reload();
    summary.reload();
  };

  return (
    <>
      <PageHeader title="Finance" icon="Wallet" subtitle="Invoices, quotes, receipts and expenses you record here. Numbers come only from these records." actions={<button className="b b-primary" onClick={() => setCreating(true)}><Icon name="Plus" size={16} /> New {tab === "expenses" ? "expense" : tab}</button>} />
      <Note tone="info">This keeps records and drafts documents. It does not send invoices or take payments — online payments need a payment provider that isn't connected. Not tax or accounting advice.</Note>
      {s && (
        <div className="grid-2">
          <Card title="Last 6 months">
            <div className="stack-sm">
              {s.months.map((m) => (
                <div key={m.month} className="stack-sm" style={{ gap: 3 }}>
                  <div className="row between tiny"><span>{m.month}</span><span className="tabular">in {money(m.revenueCents)} · out {money(m.expensesCents)}</span></div>
                  <div className="hbar" style={{ gridTemplateColumns: "1fr" }}><div className="track"><div className="fill" style={{ width: `${(m.revenueCents / maxMonth) * 100}%` }} /></div></div>
                  <div className="hbar" style={{ gridTemplateColumns: "1fr" }}><div className="track"><div className="fill" style={{ width: `${(m.expensesCents / maxMonth) * 100}%`, background: "var(--c-accent)" }} /></div></div>
                </div>
              ))}
              <p className="tiny faint">Money in = paid invoices + completed orders. Money out = recorded expenses.</p>
            </div>
          </Card>
          <Card title="At a glance">
            <div className="stack-sm small">
              <div className="row between"><span>Outstanding invoices</span><b>{money(s.outstandingCents)} ({s.outstandingCount})</b></div>
              <div className="row between"><span>Overdue</span><b style={{ color: s.overdueCount ? "var(--c-red)" : undefined }}>{s.overdueCount}</b></div>
              <b style={{ marginTop: 8 }}>Expenses by category (90 days)</b>
              {s.expensesByCategory90d.length ? s.expensesByCategory90d.map((c) => <div key={c.category} className="row between"><span>{c.category}</span><span className="tabular">{money(c.cents)}</span></div>) : <span className="muted">No expenses recorded.</span>}
            </div>
          </Card>
        </div>
      )}
      <div className="tabs" role="tablist">{tabs.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
      <ErrorNote error={invoices.error ?? expenses.error ?? act.error} />
      {tab !== "expenses" ? (
        !invoices.data ? <Spinner /> : invoices.data.length === 0 ? <Card><Empty icon="Receipt" title={`No ${tab}s yet`} /></Card> : (
          <div className="ui-card tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Number</th><th>Customer</th><th>Issued</th><th>{tab === "quote" ? "Valid until" : "Due"}</th><th className="num">Total</th><th>Status</th></tr></thead>
              <tbody>{invoices.data.map((i) => (
                <tr key={i.id} className="click" onClick={() => navigate(`/app/finance/${i.id}`)}>
                  <td><b>{i.number}</b></td><td>{i.customerName}</td><td className="small">{dateOnly(i.issuedAt, tz)}</td><td className="small">{i.dueAt ? dateOnly(i.dueAt, tz) : "—"}</td>
                  <td className="num">{money(i.totalCents)}</td><td><Badge tone={i.overdue ? "red" : INV_TONE[i.status]}>{i.overdue ? "overdue" : i.status}</Badge></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )
      ) : !expenses.data ? <Spinner /> : expenses.data.length === 0 ? <Card><Empty icon="Wallet" title="No expenses yet" /></Card> : (
        <div className="ui-card tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Date</th><th>Vendor</th><th>Description</th><th>Category</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{expenses.data.map((e) => (
              <tr key={e.id}><td className="small nowrap">{dateOnly(e.spentAt, "UTC")}</td><td>{e.vendor ?? "—"}</td><td className="small">{e.description}</td><td className="small">{e.category}</td><td className="num">{money(e.amountCents)}</td>
                <td><button className="icon-btn" onClick={() => removeExpense(e)} aria-label="Delete expense"><Icon name="Trash2" size={15} /></button></td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {creating && (
        <Modal title={tab === "expenses" ? "Add expense" : `New ${tab}`} onClose={() => setCreating(false)} wide>
          {tab === "expenses"
            ? <ExpenseForm onCancel={() => setCreating(false)} onDone={() => { setCreating(false); expenses.reload(); summary.reload(); }} />
            : <InvoiceForm kind={tab} onCancel={() => setCreating(false)} onDone={(i) => navigate(`/app/finance/${i.id}`)} />}
        </Modal>
      )}
    </>
  );
}
