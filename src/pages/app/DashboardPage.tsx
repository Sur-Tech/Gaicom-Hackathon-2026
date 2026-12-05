import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Badge, Card, Empty, ErrorNote, Icon, Spinner, ago, dateOnly, money, timeOnly, useAction, useLoad } from "../../components/ui";
import { BUSINESS_CATEGORIES, TOOL_BY_ID } from "../../../shared/platform";
import type { Dashboard, ToolStatus } from "../../../shared/platformTypes";

const LEAD_LABEL: Record<string, string> = { new: "New", contacted: "Contacted", showing: "Showing", offer: "Offer", closed: "Closed", lost: "Lost" };

export default function DashboardPage() {
  const { b, business, on, can, aiAvailable, reload: reloadBiz } = useBiz();
  const { data, error, reload } = useLoad<Dashboard & { tools: ToolStatus[] }>(b("/dashboard"));
  const [briefing, setBriefing] = useState<string | null>(null);
  const brief = useAction();
  const toolsAct = useAction();

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;
  const tz = business.timezone;
  const myTools = data.tools.filter((t) => t.enabled).sort((a, c) => a.position - c.position);
  const cats = business.categories.map((c) => BUSINESS_CATEGORIES.find((x) => x.id === c)?.label).filter(Boolean).join(" · ");
  const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(Date.now()));
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  const move = async (id: string, dir: -1 | 1) => {
    const ids = myTools.map((t) => t.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await toolsAct.run(() => api(b("/tools-order"), { method: "PUT", body: { ids } }));
    reload();
  };
  const remove = async (id: string) => {
    if (!confirm(`Turn off ${TOOL_BY_ID.get(id)?.name}? Its data is kept and comes back if you turn it on again.`)) return;
    await toolsAct.run(() => api(b(`/tools/${id}/disable`), { method: "POST" }));
    await reloadBiz();
    reload();
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>{greeting}, {data.greetingName}</h1>
          <p className="sub">{business.name}{cats && ` · ${cats}`}{business.city && ` · ${business.city}`}</p>
        </div>
        <div className="page-actions">
          <Link className="b b-primary" to="/app/assistant"><Icon name="Bot" size={16} /> Ask the assistant</Link>
          <Link className="b" to="/app/tools"><Icon name="Plus" size={16} /> Add tools</Link>
        </div>
      </header>

      <div className="stat-row">
        {data.stats.map((s) => <div className="stat" key={s.label}><b>{s.value}</b><span>{s.label}</span></div>)}
        {on("tasks") && <div className="stat"><b>{data.tasks.open}</b><span>Open tasks{data.tasks.overdue.length ? ` · ${data.tasks.overdue.length} overdue` : ""}</span></div>}
      </div>

      <div className="dash-grid">
        <div className="stack">
          {on("daily_briefing") && (
            <Card title={<><Icon name="Sun" /> Daily briefing</>} actions={<button className="b b-sm" disabled={brief.busy || !aiAvailable} onClick={async () => { const r = await brief.run(() => api<{ text: string }>(b("/briefing"), { method: "POST" })); if (r) setBriefing(r.text); }}>{brief.busy ? "Writing…" : briefing ? "Refresh" : "Write my briefing"}</button>}>
              <div className="stack-sm">
                <AiOffNote available={aiAvailable} />
                <ErrorNote error={brief.error} />
                {briefing ? <Markdown text={briefing} /> : <p className="muted small">A short summary of today, written by AI from your tasks, bookings, messages and documents.</p>}
              </div>
            </Card>
          )}

          {data.kitchen && (
            <Card title={<><Icon name="ChefHat" /> Kitchen right now</>} actions={<Link className="b b-sm" to="/app/kitchen">Open kitchen</Link>}>
              <div className="stat-row">
                <div><b style={{ fontSize: "1.4rem" }}>{data.kitchen.activeOrders}</b><div className="small muted">orders in progress</div></div>
                <div><b style={{ fontSize: "1.4rem" }}>{data.kitchen.readyForPickup}</b><div className="small muted">ready for pickup</div></div>
                <div><b style={{ fontSize: "1.4rem" }}>{data.kitchen.currentWaitMin ?? "—"}{data.kitchen.currentWaitMin != null && " min"}</b><div className="small muted">quote for a new order</div></div>
              </div>
            </Card>
          )}

          {(data.conversations.needsReply.length > 0 || data.tasks.overdue.length > 0 || data.tasks.dueToday.length > 0) && (
            <Card title={<><Icon name="Bell" /> Needs your attention</>} pad={false}>
              <div className="list">
                {data.conversations.needsReply.map((c) => (
                  <Link key={c.id} className="list-item" to={`/app/inbox?c=${c.id}`}>
                    <span className="lead-icon"><Icon name={c.channel === "phone" ? "Phone" : "MessageCircle"} size={16} /></span>
                    <div className="main"><b>{c.customerName ?? "Customer"} is waiting for a reply</b><span>{c.summary ?? c.lastMessage}</span></div>
                    <span className="tiny faint nowrap">{ago(c.updatedAt)}</span>
                  </Link>
                ))}
                {data.tasks.overdue.map((t) => (
                  <Link key={t.id} className="list-item" to="/app/tasks">
                    <span className="lead-icon" style={{ background: "var(--c-red-soft)", color: "var(--c-red)" }}><Icon name="Clock" size={16} /></span>
                    <div className="main"><b>{t.title}</b><span>Overdue · was due {dateOnly(t.dueAt, tz)}</span></div>
                  </Link>
                ))}
                {data.tasks.dueToday.map((t) => (
                  <Link key={t.id} className="list-item" to="/app/tasks">
                    <span className="lead-icon"><Icon name="CheckSquare" size={16} /></span>
                    <div className="main"><b>{t.title}</b><span>Due today {timeOnly(t.dueAt, tz)}</span></div>
                  </Link>
                ))}
              </div>
            </Card>
          )}

          {on("appointments") && (
            <Card title={<><Icon name="CalendarDays" /> Today's appointments</>} actions={<Link className="b b-sm" to="/app/appointments">Calendar</Link>} pad={false}>
              {data.appointments.today.length ? (
                <div className="list">
                  {data.appointments.today.map((a) => (
                    <div className="list-item" key={a.id}>
                      <b className="tabular nowrap" style={{ width: 70 }}>{timeOnly(a.startsAt, tz)}</b>
                      <div className="main"><b>{a.service}</b><span>{a.customerName}{a.contact && ` · ${a.contact}`}</span></div>
                      <Badge tone={a.status === "booked" ? "blue" : a.status === "completed" ? "green" : "gray"}>{a.status}</Badge>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="CalendarDays" title="Nothing booked today">{data.appointments.upcomingCount} in the next 7 days.</Empty>}
            </Card>
          )}

          {(data.documents.expiringSoon.length > 0 || data.documents.needsAttention.length > 0) && (
            <Card title={<><Icon name="FileText" /> Documents</>} pad={false}>
              <div className="list">
                {data.documents.expiringSoon.map((d) => (
                  <Link key={d.id} className="list-item" to={`/app/documents/${d.id}`}>
                    <span className="lead-icon" style={{ background: "var(--c-amber-soft)", color: "var(--c-amber)" }}><Icon name="AlertTriangle" size={16} /></span>
                    <div className="main"><b>{d.title}</b><span>{d.expiresAt! < Date.now() ? "Expired" : "Expires"} {dateOnly(d.expiresAt, tz)}</span></div>
                  </Link>
                ))}
                {data.documents.needsAttention.map((d) => (
                  <Link key={d.id} className="list-item" to={`/app/documents/${d.id}`}>
                    <span className="lead-icon"><Icon name="FileText" size={16} /></span>
                    <div className="main"><b>{d.title}</b><span>{d.analysisStatus === "failed" ? "AI couldn't read it — try again" : `Missing: ${d.details?.missing.slice(0, 2).join(", ")}`}</span></div>
                  </Link>
                ))}
              </div>
            </Card>
          )}

          <Card title={<><Icon name="Grid3x3" /> My tools</>} actions={<Link className="b b-sm" to="/app/tools">Tool library</Link>}>
            <ErrorNote error={toolsAct.error} />
            {myTools.length ? (
              <div className="quick-tools">
                {myTools.map((t, i) => {
                  const def = TOOL_BY_ID.get(t.id)!;
                  return (
                    <div key={t.id} className={`quick-tool${t.state === "needs_setup" ? " warn" : ""}`}>
                      <Link to={def.route && def.route !== "/app" ? def.route : "/app/tools"} style={{ color: "inherit", textDecoration: "none", display: "grid", gap: 6 }}>
                        <Icon name={def.icon} className="ic" />
                        <span>{def.name}</span>
                        {t.state === "needs_setup" && <span className="tiny" style={{ color: "var(--c-amber)" }}>Needs setup</span>}
                      </Link>
                      {can("manager") && (
                        <div className="row" style={{ gap: 2 }}>
                          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={i === 0 || toolsAct.busy} onClick={() => move(t.id, -1)} aria-label={`Move ${def.name} earlier`}><Icon name="ArrowUp" size={14} /></button>
                          <button className="icon-btn" style={{ width: 26, height: 26 }} disabled={i === myTools.length - 1 || toolsAct.busy} onClick={() => move(t.id, 1)} aria-label={`Move ${def.name} later`}><Icon name="ArrowDown" size={14} /></button>
                          <button className="icon-btn" style={{ width: 26, height: 26, marginLeft: "auto" }} disabled={toolsAct.busy} onClick={() => remove(t.id)} aria-label={`Turn off ${def.name}`}><Icon name="X" size={14} /></button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="Grid3x3" title="No tools yet"><Link to="/app/tools">Browse the tool library</Link></Empty>}
          </Card>
        </div>

        <div className="stack">
          <Card title="Your business">
            <div className="stack-sm small">
              <div><b>{business.name}</b></div>
              {business.address && <div className="muted">{business.address}{business.city && `, ${business.city}`}</div>}
              {business.phone && <div className="muted">{business.phone}</div>}
              {business.email && <div className="muted">{business.email}</div>}
              <div className="row" style={{ marginTop: 6 }}>
                <Link className="b b-sm" to="/app/settings">Edit profile</Link>
                <a className="b b-sm" href={`/b/${business.slug}`} target="_blank" rel="noreferrer">Public page ↗</a>
              </div>
            </div>
          </Card>

          {data.invoices && (
            <Card title={<><Icon name="Receipt" /> Money owed to you</>} actions={<Link className="b b-sm" to="/app/finance">Finance</Link>}>
              <b style={{ fontSize: "1.4rem" }}>{money(data.invoices.outstandingCents)}</b>
              <div className="small muted">outstanding{data.invoices.overdueCount ? ` · ${data.invoices.overdueCount} overdue` : ""}</div>
            </Card>
          )}

          {data.leads && (
            <Card title={<><Icon name="KanbanSquare" /> Lead pipeline</>} actions={<Link className="b b-sm" to="/app/leads">Open</Link>}>
              <div className="stack-sm">
                {Object.keys(LEAD_LABEL).map((k) => (
                  <div key={k} className="row between small"><span>{LEAD_LABEL[k]}</span><b className="tabular">{data.leads![k] ?? 0}</b></div>
                ))}
              </div>
            </Card>
          )}

          <Card title={<><Icon name="Bell" /> Notifications</>} pad={false} actions={data.notifications.some((n) => !n.read) ? <button className="b b-sm b-ghost" onClick={async () => { await api(b("/notifications/read"), { method: "POST" }); reload(); }}>Mark read</button> : undefined}>
            {data.notifications.length ? (
              <div className="list">
                {data.notifications.slice(0, 6).map((n) => (
                  <Link key={n.id} className="list-item" to={n.link ?? "/app"}>
                    <div className="main"><b style={{ fontWeight: n.read ? 500 : 700 }}>{n.title}</b><span>{n.body}</span></div>
                    <span className="tiny faint nowrap">{ago(n.createdAt)}</span>
                  </Link>
                ))}
              </div>
            ) : <Empty icon="Bell" title="All caught up" />}
          </Card>

          <Card title="Recent activity" pad={false}>
            {data.activity.length ? (
              <div className="list">
                {data.activity.slice(0, 10).map((a) => (
                  <div className="list-item" key={a.id}>
                    <div className="main"><b style={{ fontWeight: 550, whiteSpace: "normal" }}>{a.summary}</b><span>{a.actor ?? "System"} · {ago(a.createdAt)}</span></div>
                  </div>
                ))}
              </div>
            ) : <Empty icon="Sparkles" title="No activity yet" />}
          </Card>
        </div>
      </div>
    </>
  );
}
