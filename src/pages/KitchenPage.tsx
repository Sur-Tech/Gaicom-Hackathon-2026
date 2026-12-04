import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, useNow, useStream } from "../api";
import { clock, relative, STATUS_LABEL } from "../format";
import type { KitchenBoard, KitchenConfigDTO, KitchenOrder, OrderStatus } from "../../shared/types";
import type { Menu } from "../../shared/menu";

function PinPad({ onSignedIn }: { onSignedIn: () => void }) {
  const [pin, setPin] = useState("");
  const pinRef = useRef("");
  pinRef.current = pin;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      setError(null);
      try {
        await api("/api/kitchen/login", { body: { pin: value } });
        onSignedIn();
      } catch (e) {
        setError((e as Error).message);
        setPin("");
      } finally {
        setBusy(false);
      }
    },
    [onSignedIn],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < 8 ? p + e.key : p));
      if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
      if (e.key === "Enter" && pinRef.current.length >= 4) void submit(pinRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit]);

  return (
    <main className="kds" style={{ display: "grid" }}>
      <div className="card pinpad">
        <h1 style={{ fontSize: "1.5rem" }}>Kitchen display</h1>
        <p className="muted small">Enter the staff PIN</p>
        <div className="dots" aria-label={`${pin.length} digits entered`}>
          {Array.from({ length: Math.max(4, pin.length) }, (_, i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} onClick={() => setPin((p) => (p.length < 8 ? p + d : p))}>{d}</button>
          ))}
          <button onClick={() => setPin("")} aria-label="Clear">C</button>
          <button onClick={() => setPin((p) => (p.length < 8 ? p + "0" : p))}>0</button>
          <button onClick={() => void submit(pin)} disabled={busy || pin.length < 4} aria-label="Sign in" style={{ background: "var(--ink)", color: "#fff" }}>→</button>
        </div>
        <Link to="/" className="small">Back to site</Link>
      </div>
    </main>
  );
}

const ORDER_COLORS = ["#b3261e", "#1d4ed8", "#0f766e", "#7c3aed", "#b45309", "#be185d", "#15803d", "#4338ca", "#a16207", "#0e7490"];
const colorFor = (n: number) => ORDER_COLORS[n % ORDER_COLORS.length];

function Timeline({ board }: { board: KitchenBoard }) {
  const now = board.now;
  const start = now - 2 * 60_000;
  const span = 45 * 60_000;
  const x = (t: number) => `${Math.max(0, Math.min(100, ((t - start) / span) * 100))}%`;
  const w = (a: number, b: number) => `${Math.max(0.8, ((Math.min(b, start + span) - Math.max(a, start)) / span) * 100)}%`;
  const visible = (a: number, b: number) => b > start && a < start + span;
  const ticks = [0, 10, 20, 30, 40].map((m) => now + m * 60_000);

  const row = (label: string, blocks: { start: number; end: number; number: number; key: string }[]) => (
    <div className="tl-line" key={label}>
      <span className="lbl">{label}</span>
      <div className="tl-row">
      {blocks.filter((b) => visible(b.start, b.end)).map((b) => (
        <div key={b.key} className="tl-block" style={{ left: x(b.start), width: w(b.start, b.end), background: colorFor(b.number) }} title={`#${b.number} ${clock(b.start)}–${clock(b.end)}`}>
          #{b.number}
        </div>
      ))}
      <div className="tl-now" style={{ left: x(now) }} />
      </div>
    </div>
  );

  return (
    <div className="timeline" aria-label="Kitchen plan for the next 45 minutes">
      {Array.from({ length: board.config.workers }, (_, i) =>
        row(`Cook ${i + 1}`, board.prep.filter((p) => p.worker === i).map((p, j) => ({ ...p, key: `${p.orderId}-${j}` }))),
      )}
      {Array.from({ length: board.config.ovenSlots }, (_, i) =>
        row(`Oven ${i + 1}`, board.oven.filter((o) => o.slot === i).map((o, j) => ({ ...o, key: `${o.orderId}-${j}` }))),
      )}
      <div className="tl-axis" style={{ marginLeft: 58 }}>
        {ticks.map((t, i) => (
          <span key={t} style={{ left: x(t) }}>{i === 0 ? "now" : `+${i * 10}m`}</span>
        ))}
      </div>
    </div>
  );
}

function Ticket({ order, menu, first, now, onAction, busy }: {
  order: KitchenOrder;
  menu: Menu | null;
  first: boolean;
  now: number;
  onAction: (o: KitchenOrder, to: OrderStatus) => void;
  busy: boolean;
}) {
  const p = order.plan;
  const late = p && order.quotedAt ? p.readyAt > order.quotedAt : false;
  const toppingLabel = (id: string) => menu?.toppings.find((t) => t.id === id)?.label ?? id;
  const statusPill: Record<string, string> = { scheduled: "pill-gray", preparing: "pill-blue", baking: "pill-amber", ready: "pill-green" };

  return (
    <article className={`card ticket st-${order.status} ${first && order.status === "scheduled" ? "next-up" : ""}`} aria-label={`Order ${order.number}`}>
      <div className="ticket-top">
        <span className="ticket-num">#{order.number}</span>
        <span className="ticket-name">{order.customerName}</span>
        <span className={`pill ${statusPill[order.status] ?? "pill-gray"}`}>{STATUS_LABEL[order.status]}</span>
        <span className={`pill ${order.source === "phone" ? "pill-red" : "pill-gray"}`}>{order.source === "phone" ? "☏ Phone" : "⌘ Web"}</span>
        {first && order.status === "scheduled" && <span className="pill" style={{ background: "var(--gold)", color: "#3d2a00" }}>START NEXT</span>}
        {p?.batchedWithNumber && <span className="pill pill-blue" title="Same pizza as the previous order on this station — make them back to back">Batch with #{p.batchedWithNumber}</span>}
        {late && <span className="pill pill-red">Running late</span>}
      </div>

      <ul className="ticket-items">
        {order.lines.map((l, i) => {
          const tops = l.kind === "pizza" ? l.toppings.filter((t) => !l.extraToppings.includes(t)) : [];
          return (
            <li key={i}>
              <span className="q">{l.quantity}×</span>
              <span>
                {l.label}
                {tops.length > 0 && <span className="tops">{tops.map(toppingLabel).join(", ")}</span>}
                {l.notes && <span className="inote">⚑ {l.notes}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {order.notes && <span className="onote">Order note: {order.notes}</span>}

      <div className="times">
        {order.status === "scheduled" ? (
          <div><small>Start</small><b>{p ? relative(p.prepStartAt, now) : "—"}</b></div>
        ) : (
          <div><small>Started</small><b>{clock(order.startedAt)}</b></div>
        )}
        <div><small>Oven</small><b>{order.status === "baking" ? `in since ${clock(order.bakeStartedAt)}` : p?.ovenInAt ? clock(p.ovenInAt) : order.usesOven ? "—" : "no oven"}</b></div>
        <div className={late ? "late" : ""}><small>Plan ready</small><b>{p ? clock(p.readyAt) : "—"}</b></div>
        <div className="promise"><small>Promised</small><b>{clock(order.quotedAt)}</b></div>
      </div>

      <div className="actions">
        {order.status === "scheduled" && <button className="btn btn-blue" disabled={busy} onClick={() => onAction(order, "preparing")}>Start</button>}
        {order.status === "preparing" && order.usesOven && <button className="btn btn-amber" disabled={busy} onClick={() => onAction(order, "baking")}>Into oven</button>}
        {order.status === "preparing" && !order.usesOven && <button className="btn btn-green" disabled={busy} onClick={() => onAction(order, "ready")}>Ready</button>}
        {order.status === "baking" && <button className="btn btn-green" disabled={busy} onClick={() => onAction(order, "ready")}>Ready</button>}
        {order.status === "preparing" && <button className="btn btn-ghost" disabled={busy} onClick={() => onAction(order, "scheduled")}>Undo start</button>}
        <span style={{ flex: 1 }} />
        <button className="btn-link" disabled={busy} onClick={() => onAction(order, "cancelled")}>Cancel order</button>
      </div>
    </article>
  );
}

function Board({ onSignedOut }: { onSignedOut: () => void }) {
  const [board, setBoard] = useState<KitchenBoard | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const now = useNow(1000);
  const stream = useStream<KitchenBoard>("/api/kitchen/stream", "board", setBoard);

  useEffect(() => {
    api<Menu>("/api/menu").then(setMenu).catch(() => undefined);
    // If the session expired, the stream fails: check and bounce to the PIN pad.
    if (stream === "reconnecting") {
      api<{ signedIn: boolean }>("/api/kitchen/session").then((s) => !s.signedIn && onSignedOut()).catch(() => undefined);
    }
  }, [stream, onSignedOut]);

  const act = async (order: KitchenOrder, to: OrderStatus) => {
    let reason: string | null = null;
    if (to === "cancelled") {
      reason = window.prompt(`Cancel order #${order.number} for ${order.customerName}? Enter a reason:`, "Customer request");
      if (reason === null) return;
    }
    setBusyId(order.id);
    setError(null);
    try {
      await api(`/api/kitchen/orders/${order.id}/status`, { body: { status: to, reason, expectedVersion: order.version } });
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) onSignedOut();
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const setConfig = async (patch: Partial<KitchenConfigDTO>) => {
    setError(null);
    try {
      await api("/api/kitchen/config", { method: "PUT", body: patch });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const logout = async () => {
    await api("/api/kitchen/logout", { method: "POST" }).catch(() => undefined);
    onSignedOut();
  };

  if (!board) return <main className="kds"><div className="kds-head"><span className="clock">Kitchen</span><span>Connecting…</span></div></main>;

  const cfg = board.config;
  const paceText = board.paceSamples < 3 ? "learning" : board.paceFactor > 1.05 ? "running slow" : board.paceFactor < 0.95 ? "running fast" : "on plan";

  return (
    <main className="kds">
      <header className="kds-head">
        <span className="clock">{new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
        <div className="stat"><small>Quoting now</small><b>{board.currentWaitMin !== null ? `${board.currentWaitMin} min` : "closed"}</b></div>
        <div className="stat"><small>In queue</small><b>{board.active.length}</b></div>
        <div className="stat"><small>Pace</small><b>{board.paceFactor.toFixed(2)}× <span style={{ fontSize: "0.75rem", fontWeight: 500 }}>{paceText}</span></b></div>
        <div className="ctl" aria-label="Cooks on the line">
          <button onClick={() => void setConfig({ workers: Math.max(0, cfg.workers - 1) })} aria-label="One fewer cook">−</button>
          <span>{cfg.workers} cook{cfg.workers === 1 ? "" : "s"}</span>
          <button onClick={() => void setConfig({ workers: Math.min(12, cfg.workers + 1) })} aria-label="One more cook">+</button>
        </div>
        <div className="ctl" aria-label="Oven capacity">
          <button onClick={() => void setConfig({ ovenSlots: Math.max(0, cfg.ovenSlots - 1) })} aria-label="One fewer oven slot">−</button>
          <span>{cfg.ovenSlots} oven slots</span>
          <button onClick={() => void setConfig({ ovenSlots: Math.min(24, cfg.ovenSlots + 1) })} aria-label="One more oven slot">+</button>
        </div>
        <span className="spacer" />
        <span className="small" style={{ color: stream === "live" ? "#86efac" : "#fcd34d" }}><span className="dot" /> {stream === "live" ? "Live" : "Reconnecting"}</span>
        <button className="btn btn-ghost" style={{ color: "#f6efe6", borderColor: "#463d37", minHeight: 38 }} onClick={() => void logout()}>Lock</button>
      </header>

      {error && <div className="alert alert-error" role="alert" style={{ margin: "12px 20px 0" }}>{error}</div>}
      {cfg.workers === 0 && <div className="alert alert-warn" style={{ margin: "12px 20px 0" }}>No cooks on the line: new orders can't be quoted or accepted until you add one.</div>}

      <div className="kds-body">
        <section className="queue" aria-label="Orders in recommended start order">
          <div className="queue-title">
            <h2>Make line · recommended order</h2>
            <span className="small muted">Promised times stay fixed unless the plan slips by 3+ min</span>
          </div>
          {board.active.length === 0 ? (
            <div className="empty">No active orders. New website and phone orders appear here instantly.</div>
          ) : (
            board.active.map((o) => (
              <Ticket key={o.id} order={o} menu={menu} now={now} busy={busyId === o.id}
                first={o.id === board.active.find((x) => x.status === "scheduled")?.id} onAction={act} />
            ))
          )}
        </section>

        <aside className="side">
          <section className="card panel">
            <h3>Pickup shelf <span className="faint small">{board.ready.length} waiting</span></h3>
            {board.ready.length === 0 ? (
              <p className="small faint">Nothing waiting for pickup.</p>
            ) : (
              <div className="shelf">
                {board.ready.map((o) => (
                  <div key={o.id} className="shelf-row">
                    <b>#{o.number}</b>
                    <span style={{ flex: 1 }}>
                      {o.customerName}
                      <span className="tiny faint" style={{ display: "block" }}>ready {relative(o.readyAt, now)}</span>
                    </span>
                    <button className="btn btn-dark" disabled={busyId === o.id} onClick={() => void act(o, "completed")}>Picked up</button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card panel">
            <h3>Line plan <span className="faint small">next 45 min</span></h3>
            <Timeline board={board} />
            <p className="tiny faint">Each oven slot holds one pizza or tray. Bake times differ by size and crust; the plan never overfills the oven.</p>
          </section>

          {board.recent.length > 0 && (
            <section className="card panel">
              <h3>Recently finished</h3>
              <div className="small" style={{ display: "grid", gap: 4 }}>
                {board.recent.map((o) => (
                  <div key={o.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span>#{o.number} {o.customerName}</span>
                    <span className={o.status === "cancelled" ? "" : "faint"} style={o.status === "cancelled" ? { color: "var(--red)" } : undefined}>
                      {o.status === "cancelled" ? "cancelled" : `picked up ${clock(o.completedAt)}`}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
    </main>
  );
}

export default function KitchenPage() {
  const [state, setState] = useState<"checking" | "out" | "in" | "unconfigured">("checking");

  useEffect(() => {
    api<{ signedIn: boolean; pinConfigured: boolean }>("/api/kitchen/session")
      .then((s) => setState(s.signedIn ? "in" : s.pinConfigured ? "out" : "unconfigured"))
      .catch(() => setState("out"));
  }, []);

  if (state === "checking") return <main className="kds" />;
  if (state === "unconfigured") {
    return (
      <main className="kds" style={{ display: "grid" }}>
        <div className="card pinpad">
          <h1 style={{ fontSize: "1.4rem" }}>Kitchen display is locked</h1>
          <p className="muted">Set <code>KITCHEN_PIN</code> in the server's <code>.env</code> file and restart the server.</p>
        </div>
      </main>
    );
  }
  if (state === "out") return <PinPad onSignedIn={() => setState("in")} />;
  return <Board onSignedOut={() => setState("out")} />;
}
