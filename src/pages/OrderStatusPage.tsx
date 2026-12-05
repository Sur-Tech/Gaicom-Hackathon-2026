import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useNow, useStream } from "../api";
import { clock, minutesUntil, money, STATUS_LABEL } from "../format";
import type { PublicOrder } from "../../shared/types";

const STEPS = [
  { label: "Received", statuses: ["confirmed", "scheduled"] },
  { label: "Preparing", statuses: ["preparing"] },
  { label: "In the oven", statuses: ["baking"] },
  { label: "Ready", statuses: ["ready", "completed"] },
];

export default function OrderStatusPage() {
  const { id, slug = "" } = useParams();
  const [params] = useSearchParams();
  const token = params.get("t") ?? "";
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const now = useNow(10_000);
  const status = useStream<PublicOrder>(id && token ? `/api/public/${slug}/orders/${id}/stream?token=${encodeURIComponent(token)}` : null, "order", setOrder);

  if (!id || !token) return <main className="page"><div className="alert alert-error">This order link is incomplete.</div></main>;
  if (!order) {
    return (
      <main className="page">
        <p className="muted">{status === "reconnecting" ? "We can't find that order, or we're offline. Check the link and your connection." : "Loading your order…"}</p>
      </main>
    );
  }

  const stepIdx = STEPS.findIndex((s) => s.statuses.includes(order.status));
  const lastRevision = order.etaRevisions[order.etaRevisions.length - 1];
  const mins = minutesUntil(order.quotedAt, now);
  const done = order.status === "ready" || order.status === "completed";

  return (
    <main className="page">
      <div className="status-wrap">
        <section className="card status-hero" aria-live="polite">
          <div className="num">Order #{order.number} · {order.customerName} · {order.source === "phone" ? "Phone order" : "Online order"}</div>
          {order.status === "cancelled" ? (
            <>
              <div className="big" style={{ color: "var(--red)" }}>Cancelled</div>
              <p className="muted">This order was cancelled by the restaurant. Please call us if you have questions.</p>
            </>
          ) : done ? (
            <>
              <div className="big" style={{ color: "var(--green)" }}>{order.status === "ready" ? "Ready for pickup!" : "Picked up — enjoy!"}</div>
              <p className="muted">{order.status === "ready" ? `Ready since ${clock(order.readyAt)}. Pay at the counter.` : "Thanks for your order!"}</p>
            </>
          ) : (
            <>
              <div className="muted">Estimated ready</div>
              <div className="big tabular">{clock(order.quotedAt)}</div>
              <p className="muted">{mins !== null && mins > 0 ? `About ${mins} minute${mins === 1 ? "" : "s"} from now` : "Any minute now"} · {STATUS_LABEL[order.status]}</p>
            </>
          )}
          {order.status !== "cancelled" && (
            <div className="steps" aria-label="Progress">
              {STEPS.map((s, i) => (
                <div key={s.label} className={i < stepIdx || done ? "done" : i === stepIdx ? "current" : ""}>{s.label}</div>
              ))}
            </div>
          )}
          {lastRevision && !done && order.status !== "cancelled" && (
            <div className={`alert ${lastRevision.to > lastRevision.from ? "alert-warn" : "alert-info"}`}>
              {lastRevision.to > lastRevision.from
                ? `Update: the kitchen is running a little behind. New ready time ${clock(lastRevision.to)} (was ${clock(lastRevision.from)}).`
                : `Good news: your order is ahead of schedule. New ready time ${clock(lastRevision.to)}.`}
            </div>
          )}
          <p className="tiny faint">{status === "live" ? "Live — this page updates on its own." : "Reconnecting…"}</p>
        </section>

        <section className="card" style={{ padding: 20, display: "grid", gap: 12 }}>
          <h2 style={{ fontSize: "1.1rem" }}>Your order</h2>
          {order.lines.map((l, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span>
                <b>{l.quantity}×</b> {l.label}
                {l.notes && <span className="small" style={{ color: "var(--amber)", display: "block" }}>“{l.notes}”</span>}
              </span>
              <span className="tabular">{money(l.lineTotalCents)}</span>
            </div>
          ))}
          {order.notes && <p className="small muted">Note: {order.notes}</p>}
          <div className="totals tabular">
            <div><span>Subtotal</span><span>{money(order.subtotalCents)}</span></div>
            <div><span>Tax</span><span>{money(order.taxCents)}</span></div>
            <div className="grand"><span>Total · pay at pickup</span><span>{money(order.totalCents)}</span></div>
          </div>
        </section>
        <p className="small muted" style={{ textAlign: "center" }}>
          Bookmark this page to check on your order. <Link to={`/b/${slug}/order`}>Start another order</Link>
        </p>
      </div>
    </main>
  );
}
