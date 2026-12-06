import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Field, Icon, Modal, Note, PageHeader, Spinner, timeOnly, useAction, useLoad } from "../../components/ui";
import { addDays, localDate, weekdayOf, zonedToEpoch } from "../../../shared/time";
import { WEEKDAYS } from "../../../shared/platform";
import type { Appointment } from "../../../shared/platformTypes";

const TONE = { booked: "blue", completed: "green", cancelled: "gray", no_show: "red" } as const;

function BookForm({ services, defaultDuration, onDone, onCancel }: { services: string[]; defaultDuration: number; onDone: (date: string) => void; onCancel: () => void }) {
  const { b, business } = useBiz();
  const tz = business.timezone;
  const [date, setDate] = useState(localDate(Date.now(), tz));
  const [service, setService] = useState(services[0] ?? "");
  const [duration, setDuration] = useState(defaultDuration);
  const [slot, setSlot] = useState<number | null>(null);
  // Any time, any day (a meeting on a day off, before opening): typed in instead of picked.
  const [custom, setCustom] = useState("");
  const startsAt = custom ? zonedToEpoch(date, custom, tz) : slot;
  const hours = business.hours?.[WEEKDAYS[weekdayOf(date)]];
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [notes, setNotes] = useState("");
  const { data: slots, error: slotErr } = useLoad<{ slots: number[] }>(b(`/appointments/slots?date=${date}&duration=${duration}`));
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!startsAt) return;
    if (await run(() => api(b("/appointments"), { body: { customerName: name, contact: contact || null, service, startsAt, durationMin: duration, notes: notes || null } }))) onDone(date);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="form-grid">
        <Field label="Service" required>
          {services.length ? <select className="in" value={service} onChange={(e) => setService(e.target.value)}>{services.map((s) => <option key={s}>{s}</option>)}</select>
            : <input className="in" required value={service} onChange={(e) => setService(e.target.value)} />}
        </Field>
        <Field label="Length (minutes)"><input className="in" type="number" min={5} max={480} step={5} value={duration} onChange={(e) => { setDuration(Number(e.target.value) || defaultDuration); setSlot(null); }} /></Field>
        <Field label="Date"><input className="in" type="date" value={date} onChange={(e) => { if (e.target.value) { setDate(e.target.value); setSlot(null); } }} /></Field>
      </div>
      <div className="stack-sm">
        <span className="ui-label">Open times ({tz})</span>
        <ErrorNote error={slotErr} />
        {!slots ? <Spinner /> : slots.slots.length === 0 ? <p className="small muted">{hours ? "No open times left that day." : "You're normally closed that day."} Pick any time below to book it anyway.</p> : (
          <div className="chips">{slots.slots.map((t) => <button type="button" key={t} className="chip" aria-pressed={!custom && slot === t} onClick={() => { setSlot(t); setCustom(""); }}>{timeOnly(t, tz)}</button>)}</div>
        )}
      </div>
      <div className="form-grid">
        <Field label="Or any time" help={!hours ? "A day you're normally closed: that's fine, it still gets booked." : undefined}>
          <input className="in" type="time" step={300} value={custom} onChange={(e) => setCustom(e.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Customer name" required><input className="in" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Phone or email"><input className="in" value={contact} onChange={(e) => setContact(e.target.value)} /></Field>
      </div>
      <Field label="Notes"><textarea className="in" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy || !startsAt || !name.trim() || !service.trim()}>{busy ? "Booking…" : "Book"}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function AppointmentsPage() {
  const { b, business, tools } = useBiz();
  const tz = business.timezone;
  // ?date=YYYY-MM-DD (Amicable links here after a booking): show the week with that day in it.
  const [params, setParams] = useSearchParams();
  const want = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : null;
  const weekFor = (d: string | null) => {
    const today = localDate(Date.now(), tz);
    return d && (d < today || d > addDays(today, 6)) ? d : today;
  };
  const [start, setStart] = useState(() => weekFor(want));
  useEffect(() => { if (want) setStart(weekFor(want)); }, [want]); // eslint-disable-line react-hooks/exhaustive-deps
  const from = zonedToEpoch(start, "00:00", tz);
  const to = zonedToEpoch(addDays(start, 7), "00:00", tz);
  const { data, error, reload } = useLoad<Appointment[]>(b(`/appointments?from=${from}&to=${to}`));
  const [booking, setBooking] = useState(false);
  const act = useAction();
  const cfg = tools.find((t) => t.id === "appointments")?.config ?? {};
  const services = String(cfg.services ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const setStatus = async (a: Appointment, status: Appointment["status"]) => {
    await act.run(() => api(b(`/appointments/${a.id}`), { method: "PUT", body: { status } }));
    reload();
  };
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const label = (d: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(`${d}T12:00:00Z`));
  return (
    <>
      <PageHeader title="Appointments" icon="CalendarDays" subtitle="Bookings from your team, Amicable, the AI receptionist and website chat. Customers only get open times; you can book any day." actions={<button className="b b-primary" onClick={() => setBooking(true)}><Icon name="Plus" size={16} /> Book appointment</button>} />
      {!services.length && <Note tone="warn">Add the services customers can book in <Link to="/app/tools">AI Tools → Appointments</Link> so the AI receptionist and chat can book them.</Note>}
      <div className="row">
        <button className="b" onClick={() => setStart(addDays(start, -7))} aria-label="Previous week"><Icon name="ChevronLeft" size={16} /></button>
        <button className="b" onClick={() => setStart(localDate(Date.now(), tz))}>Today</button>
        <button className="b" onClick={() => setStart(addDays(start, 7))} aria-label="Next week"><Icon name="ChevronRight" size={16} /></button>
        <b>{label(start)} – {label(addDays(start, 6))}</b>
      </div>
      <ErrorNote error={error ?? act.error} />
      {!data ? <Spinner /> : (
        <div className="stack">
          {days.map((d) => {
            const list = data.filter((a) => localDate(a.startsAt, tz) === d);
            return (
              <Card key={d} title={label(d)} pad={false}>
                {list.length ? (
                  <div className="list">
                    {list.map((a) => (
                      <div key={a.id} className="list-item appt-row">
                        <b className="appt-time">{timeOnly(a.startsAt, tz)}–{timeOnly(a.endsAt, tz)}</b>
                        <div className="main">
                          <b>{a.service} · {a.customerId ? <Link to={`/app/customers/${a.customerId}`}>{a.customerName}</Link> : a.customerName}</b>
                          <span>{[a.contact, a.source !== "manual" && `booked via ${a.source}`, a.notes].filter(Boolean).join(" · ")}</span>
                        </div>
                        <Badge tone={TONE[a.status]}>{a.status.replace("_", " ")}</Badge>
                        {a.status === "booked" && (
                          <select className="in" style={{ width: "auto", minHeight: 30, fontSize: "0.82rem" }} value="" onChange={(e) => e.target.value && setStatus(a, e.target.value as Appointment["status"])} aria-label={`Update ${a.customerName}'s appointment`}>
                            <option value="">Update…</option><option value="completed">Completed</option><option value="no_show">No-show</option><option value="cancelled">Cancel</option>
                          </select>
                        )}
                      </div>
                    ))}
                  </div>
                ) : <div className="ui-card-body small faint">No appointments</div>}
              </Card>
            );
          })}
          {data.length === 0 && <Empty icon="CalendarDays" title="Nothing booked this week" />}
        </div>
      )}
      {booking && <Modal title="Book appointment" onClose={() => setBooking(false)} wide><BookForm services={services} defaultDuration={Number(cfg.durationMin) || 60} onCancel={() => setBooking(false)} onDone={(d) => { setBooking(false); setParams({ date: d }); setStart(weekFor(d)); reload(); }} /></Modal>}
    </>
  );
}
