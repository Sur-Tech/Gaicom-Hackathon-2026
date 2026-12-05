// A business's public page: profile, hours, ordering/call links, and the website chat assistant.
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api";
import { Icon, Spinner } from "../../components/ui";
import { WEEKDAYS, type Hours } from "../../../shared/platform";
import { localParts } from "../../../shared/time";
import { useVoiceChat } from "../../voice";
import { MicButton, SpeakerToggle, VoiceStatus } from "../../components/Voice";

interface PublicBiz {
  name: string; slug: string; categories: string[]; description: string | null; services: string | null; address: string | null; city: string | null;
  phone: string | null; email: string | null; website: string | null; hours: Hours; timezone: string; isDemo: boolean;
  features: { chat: boolean; phone: boolean; ordering: boolean; booking: boolean };
  chatWelcome: string | null; aiAvailable: boolean;
}
interface AgentState { ended: boolean; bookings: { id: string; service: string; when: string }[]; messageTaken: boolean }
const DAY: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const fmt = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

const toMin = (hm: string) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };

/** "Open now · until 10 PM" / "Closed · opens 11 AM" in the business's own time zone. */
function openStatus(hours: Hours, tz: string, now = Date.now()): { open: boolean; text: string } | null {
  let p;
  try { p = localParts(now, tz); } catch { return null; }
  const mins = p.hour * 60 + p.minute;
  const today = hours[WEEKDAYS[p.weekday]];
  const yesterday = hours[WEEKDAYS[(p.weekday + 6) % 7]];
  // Yesterday's hours that run past midnight (close earlier than open).
  if (yesterday && toMin(yesterday.close) < toMin(yesterday.open) && mins < toMin(yesterday.close)) {
    return { open: true, text: `Open now · until ${fmt(yesterday.close)}` };
  }
  if (today) {
    const o = toMin(today.open), c = toMin(today.close);
    const overnight = c < o;
    if (mins >= o && (overnight || mins < c)) return { open: true, text: `Open now · until ${fmt(today.close)}` };
    if (mins < o) return { open: false, text: `Closed · opens today at ${fmt(today.open)}` };
  }
  for (let i = 1; i <= 7; i++) {
    const d = WEEKDAYS[(p.weekday + i) % 7];
    const h = hours[d];
    if (h) return { open: false, text: `Closed · opens ${i === 1 ? "tomorrow" : DAY[d]} at ${fmt(h.open)}` };
  }
  return null;
}

function ChatWidget({ biz }: { biz: PublicBiz }) {
  const [open, setOpen] = useState(false);
  const [sid, setSid] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<{ who: "me" | "ai" | "sys"; text: string }[]>([]);
  const [state, setState] = useState<AgentState | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [msgs, busy]);

  const start = async () => {
    setOpen(true);
    if (sid) return;
    setBusy(true);
    try {
      const r = await api<{ sessionId: string; greeting: string; state: AgentState }>(`/api/public/${biz.slug}/agent`, { body: { channel: "chat" } });
      setSid(r.sessionId);
      setState(r.state);
      setMsgs([{ who: "ai", text: r.greeting }]);
      voice.replied(r.greeting);
    } catch (e) {
      setMsgs([{ who: "sys", text: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  };
  const sendText = async (raw: string) => {
    const t = raw.trim();
    if (!t || !sid || busy || state?.ended) return;
    setText("");
    setMsgs((m) => [...m, { who: "me", text: t }]);
    setBusy(true);
    try {
      // The transcript so far, so any server instance can continue the chat.
      const history = msgs.filter((m) => m.who === "me" || m.who === "ai").slice(-20).map((m) => ({ role: m.who === "me" ? "caller" : "agent", text: m.text }));
      const r = await api<{ reply: string; state: AgentState }>(`/api/public/${biz.slug}/agent/${sid}/turn`, { body: { text: t, resume: { channel: "chat", callerNumber: null, history } } });
      setMsgs((m) => [...m, { who: "ai", text: r.reply }]);
      setState(r.state);
      voice.replied(r.reply);
    } catch (err) {
      setMsgs((m) => [...m, { who: "sys", text: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  };
  const sendRef = useRef(sendText);
  sendRef.current = sendText;
  const voice = useVoiceChat((said) => void sendRef.current(said));
  const send = (e: FormEvent) => {
    e.preventDefault();
    void sendText(text);
  };
  const close = () => {
    voice.stopListening();
    voice.stopSpeaking();
    setOpen(false);
  };
  return (
    <>
      {open && (
        <div className="chat-panel" role="dialog" aria-label={`Chat with ${biz.name}`}>
          <div className="chat">
            <div className="chat-log" ref={logRef} aria-live="polite">
              <div className="row between">
                <b>{biz.name}</b>
                <span className="row" style={{ gap: 2 }}>
                  <SpeakerToggle voice={voice} />
                  <button className="icon-btn" onClick={close} aria-label="Close chat"><Icon name="X" size={16} /></button>
                </span>
              </div>
              <p className="tiny faint" style={{ marginTop: -6 }}>AI assistant · answers from this business's info · can make mistakes</p>
              {msgs.map((m, i) => <div key={i} className={`msg ${m.who === "me" ? "me" : m.who === "ai" ? "ai" : "sys"}`}>{m.text}</div>)}
              {state?.bookings.map((b) => <div key={b.id} className="note note-ok small"><Icon name="Check" size={14} /> Booked: {b.service} · {b.when}</div>)}
              {state?.messageTaken && <div className="note note-info small">Your message was passed to the team.</div>}
              {busy && <div className="msg ai muted">…</div>}
            </div>
            <VoiceStatus voice={voice} />
            <form className="chat-form" onSubmit={send}>
              <input className="in" placeholder={state?.ended ? "Chat ended" : voice.canListen ? "Type or tap the mic…" : "Type a message…"} value={text} onChange={(e) => setText(e.target.value)} maxLength={600} disabled={!sid || state?.ended} aria-label="Message" />
              <MicButton voice={voice} disabled={!sid || busy || state?.ended} />
              <button className="b b-primary" disabled={!sid || busy || !text.trim() || state?.ended} aria-label="Send"><Icon name="Send" size={16} /></button>
            </form>
          </div>
        </div>
      )}
      <button className="b b-primary b-lg chat-bubble-btn" onClick={() => (open ? close() : start())}><Icon name="MessageCircle" /> {open ? "Close chat" : "Chat with us"}</button>
    </>
  );
}

export default function StorefrontPage() {
  const { slug = "" } = useParams();
  const [biz, setBiz] = useState<PublicBiz | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<PublicBiz>(`/api/public/${slug}`).then((b) => { setBiz(b); document.title = b.name; }).catch((e) => setError((e as Error).message));
  }, [slug]);
  if (error) return <div className="center-screen"><div className="stack" style={{ textAlign: "center" }}><h1>Not found</h1><p className="muted">{error}</p><Link to="/">Amicable home</Link></div></div>;
  if (!biz) return <Spinner />;
  const status = openStatus(biz.hours, biz.timezone);  let todayKey: string | null = null;
  try { todayKey = WEEKDAYS[localParts(Date.now(), biz.timezone).weekday]; } catch { /* unknown zone: no highlight */ }
  return (
    <div className="store">
      {biz.isDemo && <div className="demo-strip">Demo business with fictional information · built on Amicable</div>}
      <header className="store-hero">
        <div className="store-hero-inner">
          {status && <span className={`open-pill${status.open ? " is-open" : ""}`}><span className="dot" aria-hidden="true" /> {status.text}</span>}
          <h1>{biz.name}</h1>
          {biz.description && <p>{biz.description}</p>}
          <div className="row" style={{ marginTop: 18 }}>
            {biz.features.ordering && <Link className="b b-lg" to={`/b/${slug}/order`}><Icon name="ShoppingBag" /> Order for pickup</Link>}
            {biz.features.phone && <Link className="b b-lg b-on-dark" to={`/b/${slug}/call`}><Icon name="PhoneCall" /> Call our AI receptionist (demo)</Link>}
          </div>
        </div>
      </header>
      <div className="store-body">
        <div className="grid-2" style={{ alignItems: "start" }}>
          <section className="ui-card ui-card-body stack-sm">
            <h2 style={{ fontSize: "1.05rem" }}>Visit & contact</h2>
            {(biz.address || biz.city) && <div className="small"><Icon name="MapPin" size={14} /> {[biz.address, biz.city].filter(Boolean).join(", ")}</div>}
            {biz.phone && <div className="small"><Icon name="Phone" size={14} /> {biz.phone}</div>}
            {biz.email && <div className="small"><Icon name="Mail" size={14} /> <a href={`mailto:${biz.email}`}>{biz.email}</a></div>}
            <h3 className="small" style={{ marginTop: 8 }}>Hours <span className="faint">({biz.timezone})</span></h3>
            <div className="hours">
              {WEEKDAYS.map((d) => {
                const h = biz.hours[d];
                const cls = d === todayKey ? "today" : "";
                return <Fragment key={d}><span className={cls}>{DAY[d]}{d === todayKey && <span className="sr-only"> (today)</span>}</span><span className={`${cls} ${h ? "" : "faint"}`}>{h ? `${fmt(h.open)} – ${fmt(h.close)}` : "Closed"}</span></Fragment>;
              })}
            </div>
          </section>
          {biz.services && (
            <section className="ui-card ui-card-body stack-sm">
              <h2 style={{ fontSize: "1.05rem" }}>Services</h2>
              <p className="small" style={{ whiteSpace: "pre-wrap" }}>{biz.services}</p>
              {biz.features.booking && biz.features.chat && <p className="small muted">Want to book? Use the chat — it can check open times for you.</p>}
            </section>
          )}
        </div>
        <p className="tiny faint">Powered by Amicable.</p>
      </div>
      {biz.features.chat && <ChatWidget biz={biz} />}
    </div>
  );
}
