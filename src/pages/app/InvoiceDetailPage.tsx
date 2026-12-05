import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, ErrorNote, Icon, PageHeader, Spinner, dateOnly, money, useAction, useLoad } from "../../components/ui";
import type { Invoice } from "../../../shared/platformTypes";
import { INV_TONE } from "./FinancePage";

export default function InvoiceDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { b, business } = useBiz();
  const { data: inv, error, setData } = useLoad<Invoice>(b(`/invoices/${id}`));
  const act = useAction();
  if (error) return <ErrorNote error={error} />;
  if (!inv) return <Spinner />;
  const tz = business.timezone;
  const setStatus = async (status: Invoice["status"], ask?: string) => {
    if (ask && !confirm(ask)) return;
    const r = await act.run(() => api<Invoice>(b(`/invoices/${id}/status`), { body: { status } }));
    if (r) setData(r);
  };
  const convert = async () => {
    const r = await act.run(() => api<Invoice>(b(`/invoices/${id}/convert`), { method: "POST" }));
    if (r) navigate(`/app/finance/${r.id}`);
  };
  const title = inv.kind === "quote" ? "Quote" : inv.kind === "receipt" ? "Receipt" : "Invoice";
  return (
    <>
      <PageHeader
        title={`${title} ${inv.number}`}
        icon="Receipt"
        subtitle={<>{inv.customerName} · <Badge tone={inv.overdue ? "red" : INV_TONE[inv.status]}>{inv.overdue ? "overdue" : inv.status}</Badge></>}
        actions={
          <>
            <Link className="b" to="/app/finance">Back</Link>
            <button className="b" onClick={() => window.print()}><Icon name="Printer" size={16} /> Print / PDF</button>
            {inv.kind === "invoice" && inv.status === "draft" && <button className="b" disabled={act.busy} onClick={() => setStatus("sent")}>Mark as sent</button>}
            {inv.kind === "invoice" && (inv.status === "sent" || inv.status === "draft") && <button className="b b-primary" disabled={act.busy} onClick={() => setStatus("paid", "Record this invoice as paid? Only do this once you've actually received the money.")}>Record payment received</button>}
            {inv.kind === "quote" && (inv.status === "draft" || inv.status === "sent") && (
              <>
                {inv.status === "draft" && <button className="b" disabled={act.busy} onClick={() => setStatus("sent")}>Mark as sent</button>}
                <button className="b" disabled={act.busy} onClick={() => setStatus("accepted")}>Customer accepted</button>
                <button className="b" disabled={act.busy} onClick={() => setStatus("declined")}>Declined</button>
              </>
            )}
            {inv.kind === "quote" && inv.status === "accepted" && <button className="b b-primary" disabled={act.busy} onClick={convert}>Turn into invoice</button>}
            {inv.status !== "void" && inv.status !== "paid" && <button className="b b-danger" disabled={act.busy} onClick={() => setStatus("void", `Void ${inv.number}? It stays on record but no longer counts.`)}>Void</button>}
          </>
        }
      />
      <ErrorNote error={act.error} />
      <div className="doc-paper stack">
        <div className="row between" style={{ alignItems: "flex-start" }}>
          <div><h2 style={{ fontSize: "1.3rem" }}>{business.name}</h2><div className="small muted">{[business.address, business.city].filter(Boolean).join(", ")}<br />{[business.phone, business.email].filter(Boolean).join(" · ")}</div></div>
          <div style={{ textAlign: "right" }}><b style={{ fontSize: "1.3rem", letterSpacing: "0.04em" }}>{title.toUpperCase()}</b><div className="small">{inv.number}</div><div className="small muted">Issued {dateOnly(inv.issuedAt, tz)}</div>{inv.dueAt && <div className="small muted">{inv.kind === "quote" ? "Valid until" : "Due"} {dateOnly(inv.dueAt, tz)}</div>}{inv.paidAt && <div className="small" style={{ color: "var(--c-green)" }}>Paid {dateOnly(inv.paidAt, tz)}</div>}</div>
        </div>
        <div className="small"><span className="muted">Bill to</span><br /><b>{inv.customerName}</b>{inv.customerContact && <><br />{inv.customerContact}</>}</div>
        <table className="tbl">
          <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {inv.items.map((it, i) => <tr key={i}><td>{it.description}</td><td className="num">{it.quantity}</td><td className="num">{money(it.unitCents)}</td><td className="num">{money(Math.round(it.quantity * it.unitCents))}</td></tr>)}
            <tr><td colSpan={3} className="num muted">Subtotal</td><td className="num">{money(inv.subtotalCents)}</td></tr>
            <tr><td colSpan={3} className="num muted">Tax ({inv.taxRatePct}%)</td><td className="num">{money(inv.taxCents)}</td></tr>
            <tr><td colSpan={3} className="num"><b>Total</b></td><td className="num"><b>{money(inv.totalCents)}</b></td></tr>
          </tbody>
        </table>
        {inv.notes && <p className="small" style={{ whiteSpace: "pre-wrap" }}>{inv.notes}</p>}
      </div>
    </>
  );
}
