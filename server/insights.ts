// Dashboard and Business Insights — computed only from data actually recorded for the
// business (orders, appointments, invoices, customers, conversations). Nothing here is
// estimated or invented; empty data stays empty.
import type { Services } from "./services";
import { formatCents } from "../shared/pricing";
import { localDate, localParts, startOfLocalDay } from "../shared/time";
import type { Dashboard, Insights } from "../shared/platformTypes";

const DAY = 86_400_000;
const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function buildDashboard(s: Services, bid: string, userName: string): Dashboard {
  const { platform, db } = s;
  const business = platform.getBusiness(bid);
  const ws = s.workspace(bid);
  const now = s.clock();
  const tz = business.timezone;
  const dayStart = startOfLocalDay(now, tz);
  const dayEnd = dayStart + DAY;
  const on = (id: string) => platform.isEnabled(bid, id);

  const openTasks = on("tasks") ? ws.listTasks() : [];
  const appointmentsToday = on("appointments") ? ws.listAppointments(dayStart, dayEnd) : [];
  const upcomingCount = on("appointments") ? ws.listAppointments(dayEnd, dayEnd + 7 * DAY).length : 0;
  const needsReply = on("inbox") || on("web_chat") || on("ai_receptionist") ? ws.listConversations({ status: "needs_reply", limit: 5 }) : [];
  const docsOn = on("documents") || on("doc_generator") || on("form_assistant");

  let kitchen: Dashboard["kitchen"] = null;
  if (on("kitchen_display")) {
    try {
      const board = s.orders(bid).getBoard();
      kitchen = { activeOrders: board.active.length, readyForPickup: board.ready.length, currentWaitMin: board.currentWaitMin };
    } catch {
      kitchen = { activeOrders: 0, readyForPickup: 0, currentWaitMin: null };
    }
  }

  let invoices: Dashboard["invoices"] = null;
  if (on("invoices")) {
    const f = ws.financeSummary(1);
    invoices = { outstandingCents: f.outstandingCents, overdueCount: f.overdueCount };
  }

  let leads: Dashboard["leads"] = null;
  if (on("re_leads")) {
    const rows = db.prepare("SELECT stage, COUNT(*) AS n FROM customers WHERE business_id = ? AND stage IS NOT NULL GROUP BY stage").all(bid) as { stage: string; n: number }[];
    leads = Object.fromEntries(rows.map((r) => [r.stage, r.n]));
  }

  // Headline stats from the last 7 days of real records.
  const weekAgo = now - 7 * DAY;
  const stats: Dashboard["stats"] = [];
  const newCustomers = (db.prepare("SELECT COUNT(*) AS n FROM customers WHERE business_id = ? AND created_at >= ?").get(bid, weekAgo) as { n: number }).n;
  if (on("online_ordering") || on("kitchen_display")) {
    const o = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total_cents),0) AS c FROM orders WHERE business_id = ? AND status != 'cancelled' AND created_at >= ?").get(bid, weekAgo) as { n: number; c: number };
    stats.push({ label: "Orders, last 7 days", value: String(o.n) }, { label: "Order sales, last 7 days", value: formatCents(o.c) });
  }
  if (on("appointments")) {
    const a = (db.prepare("SELECT COUNT(*) AS n FROM appointments WHERE business_id = ? AND status != 'cancelled' AND starts_at >= ? AND starts_at < ?").get(bid, weekAgo, now) as { n: number }).n;
    stats.push({ label: "Appointments, last 7 days", value: String(a) });
  }
  if (on("invoices")) {
    const p = (db.prepare("SELECT COALESCE(SUM(total_cents),0) AS c FROM invoices WHERE business_id = ? AND status = 'paid' AND paid_at >= ?").get(bid, weekAgo) as { c: number }).c;
    stats.push({ label: "Paid, last 7 days", value: formatCents(p) });
  }
  stats.push({ label: "New customers, last 7 days", value: String(newCustomers) });

  return {
    business,
    greetingName: userName.split(" ")[0] || userName,
    tasks: { open: openTasks.length, overdue: openTasks.filter((t) => t.dueAt !== null && t.dueAt < now).slice(0, 5), dueToday: openTasks.filter((t) => t.dueAt !== null && t.dueAt >= now && t.dueAt < dayEnd).slice(0, 5) },
    appointments: { today: appointmentsToday, upcomingCount },
    conversations: { needsReply },
    documents: { expiringSoon: docsOn ? s.docs.expiringSoon(bid) : [], needsAttention: docsOn ? s.docs.needsAttention(bid) : [] },
    activity: platform.activity(bid, 12),
    notifications: platform.notifications(bid, 10),
    stats: stats.slice(0, 4),
    kitchen,
    invoices,
    leads,
  };
}

/** Plain-text facts for the AI daily briefing (only real records). */
export function briefingFacts(s: Services, bid: string): string {
  const d = buildDashboard(s, bid, "");
  const tz = d.business.timezone;
  const clock = (t: number) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(t);
  const lines: string[] = [];
  lines.push(`Open tasks: ${d.tasks.open}. Overdue: ${d.tasks.overdue.map((t) => t.title).join("; ") || "none"}. Due today: ${d.tasks.dueToday.map((t) => t.title).join("; ") || "none"}.`);
  if (s.platform.isEnabled(bid, "appointments")) lines.push(`Appointments today: ${d.appointments.today.map((a) => `${clock(a.startsAt)} ${a.service} — ${a.customerName}`).join("; ") || "none"}. Next 7 days: ${d.appointments.upcomingCount}.`);
  lines.push(`Customers waiting for a reply: ${d.conversations.needsReply.map((c) => `${c.customerName ?? "unknown"} (${c.summary ?? "no summary"})`).join("; ") || "none"}.`);
  if (d.documents.expiringSoon.length) lines.push(`Documents expiring soon: ${d.documents.expiringSoon.map((x) => `${x.title} on ${localDate(x.expiresAt!, tz)}`).join("; ")}.`);
  if (d.kitchen) lines.push(`Kitchen: ${d.kitchen.activeOrders} active orders, ${d.kitchen.readyForPickup} waiting for pickup.`);
  if (d.invoices) lines.push(`Unpaid invoices: ${formatCents(d.invoices.outstandingCents)} outstanding, ${d.invoices.overdueCount} overdue.`);
  if (d.leads) lines.push(`Lead pipeline: ${Object.entries(d.leads).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
  lines.push(...d.stats.map((x) => `${x.label}: ${x.value}.`));
  return lines.join("\n");
}

export function buildInsights(s: Services, bid: string, rangeDays = 28): Insights {
  const { db } = s;
  const business = s.platform.getBusiness(bid);
  const tz = business.timezone;
  const now = s.clock();
  const from = startOfLocalDay(now, tz) - (rangeDays - 1) * DAY;
  type Ev = { at: number; cents: number };
  const events: Ev[] = [];
  const sources: string[] = [];
  const topMap = new Map<string, { count: number; revenueCents: number }>();
  const bump = (name: string, count: number, cents: number) => {
    const cur = topMap.get(name) ?? { count: 0, revenueCents: 0 };
    cur.count += count;
    cur.revenueCents += cents;
    topMap.set(name, cur);
  };

  const orders = db.prepare("SELECT id, created_at AS at, total_cents AS cents FROM orders WHERE business_id = ? AND status != 'cancelled' AND created_at >= ?").all(bid, from) as { id: string; at: number; cents: number }[];
  if (orders.length) {
    sources.push(`${orders.length} orders`);
    events.push(...orders);
    const items = db
      .prepare(
        `SELECT oi.name, SUM(oi.quantity) AS q, SUM(oi.line_total_cents) AS c FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.business_id = ? AND o.status != 'cancelled' AND o.created_at >= ? GROUP BY oi.name`,
      )
      .all(bid, from) as { name: string; q: number; c: number }[];
    for (const i of items) bump(i.name, i.q, i.c);
  }
  const appts = db.prepare("SELECT starts_at AS at, service FROM appointments WHERE business_id = ? AND status IN ('booked','completed') AND starts_at >= ? AND starts_at < ?").all(bid, from, now) as { at: number; service: string }[];
  if (appts.length) {
    sources.push(`${appts.length} appointments`);
    for (const a of appts) {
      events.push({ at: a.at, cents: 0 });
      bump(a.service, 1, 0);
    }
  }
  const paid = db.prepare("SELECT paid_at AS at, total_cents AS cents, items FROM invoices WHERE business_id = ? AND status = 'paid' AND paid_at >= ?").all(bid, from) as { at: number; cents: number; items: string }[];
  if (paid.length) {
    sources.push(`${paid.length} paid invoices/receipts`);
    for (const p of paid) {
      events.push({ at: p.at, cents: p.cents });
      for (const it of JSON.parse(p.items) as { description: string; quantity: number; unitCents: number }[]) bump(it.description, it.quantity, Math.round(it.quantity * it.unitCents));
    }
  }
  const chats = (db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE business_id = ? AND created_at >= ?").get(bid, from) as { n: number }).n;
  if (chats) sources.push(`${chats} customer conversations`);

  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const byWeekday = WEEKDAY_NAMES.map((day) => ({ day, count: 0 }));
  const dailyMap = new Map<string, { count: number; revenueCents: number }>();
  for (let i = 0; i < rangeDays; i++) dailyMap.set(localDate(from + i * DAY + DAY / 2, tz), { count: 0, revenueCents: 0 });
  for (const e of events) {
    const p = localParts(e.at, tz);
    byHour[p.hour].count++;
    byWeekday[p.weekday].count++;
    const d = dailyMap.get(localDate(e.at, tz));
    if (d) {
      d.count++;
      d.revenueCents += e.cents;
    }
  }
  const revenue = events.reduce((a, e) => a + e.cents, 0);
  const totals: Insights["totals"] = [
    { label: `Activity (${rangeDays} days)`, value: String(events.length) },
    { label: "Recorded revenue", value: formatCents(revenue) },
  ];
  if (orders.length) totals.push({ label: "Average order", value: formatCents(Math.round(orders.reduce((a, o) => a + o.cents, 0) / orders.length)) });
  const customers = (db.prepare("SELECT COUNT(*) AS n FROM customers WHERE business_id = ?").get(bid) as { n: number }).n;
  totals.push({ label: "Customers on file", value: String(customers) });

  return {
    rangeDays,
    hasData: events.length > 0,
    byHour: byHour.filter((h) => h.count > 0 || (h.hour >= 7 && h.hour <= 22)),
    byWeekday,
    daily: [...dailyMap.entries()].map(([date, v]) => ({ date, ...v })),
    topItems: [...topMap.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.count - a.count).slice(0, 8),
    totals,
    sources,
  };
}

/** Plain-text summary of insights for the AI advisor / upsell writer. */
export function insightFacts(i: Insights): string[] {
  if (!i.hasData) return ["No sales, orders or appointments recorded yet."];
  const peakHour = [...i.byHour].sort((a, b) => b.count - a.count)[0];
  const days = [...i.byWeekday].sort((a, b) => b.count - a.count);
  return [
    `Data covers the last ${i.rangeDays} days: ${i.sources.join(", ")}.`,
    ...i.totals.map((t) => `${t.label}: ${t.value}`),
    `Busiest hour of day: ${peakHour.hour}:00 (${peakHour.count} events). Busiest weekday: ${days[0].day} (${days[0].count}); slowest: ${days[days.length - 1].day} (${days[days.length - 1].count}).`,
    `Top items/services: ${i.topItems.map((t) => `${t.name} ×${t.count}${t.revenueCents ? ` (${formatCents(t.revenueCents)})` : ""}`).join("; ")}.`,
  ];
}
