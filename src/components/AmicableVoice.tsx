// "Talk to Amicable": the floating button on every app page and its hands-free voice panel.
// Listen → send after a short silence → think → speak → listen, until "stop" / "that's all" /
// "bye Amicable" or the stop button. Actions Amicable takes (open a page, mark an order ready,
// take an item off the menu) happen right away in the app and show as a toast.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Mic, Send, Square, X } from "lucide-react";
import { api } from "../api";
import { useBiz } from "../session";
import { DEFAULT_RATE, englishVoices, pickVoice, setVoicePrefs, speakable, ttsAvailable, useHandsFree, voicePrefs, type TalkPhase } from "../voice";
import "../styles/amicable-voice.css";

interface Action { kind: string; label: string; link?: string }
interface Reply { sessionId: string; reply: string; actions?: Action[] }
interface Toast { id: number; text: string }

const LABEL: Record<TalkPhase, string> = { idle: "Ready", listening: "Listening…", thinking: "Thinking…", speaking: "Speaking" };

/** The animated orb: breathing when idle, rippling while listening, spinning while thinking, pulsing with bars while speaking. */
export function AmicableOrb({ phase, size = 64 }: { phase: TalkPhase; size?: number }) {
  return (
    <span className={`amv-orb amv-${phase}`} style={{ width: size, height: size }} aria-hidden="true">
      <span className="amv-core" />
      <span className="amv-bars">{[0, 1, 2, 3, 4].map((i) => <i key={i} />)}</span>
    </span>
  );
}

export function AmicableVoice({ onChanged }: { onChanged: () => void }) {
  const { b, business } = useBiz();
  const nav = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const key = `amicable.voice.${business.id}`;
  const sid = useRef<string | null>(sessionStorage.getItem(key));
  const where = useRef(loc.pathname);
  where.current = loc.pathname;

  const toast = (text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  };
  const keep = (id: string) => {
    sid.current = id;
    sessionStorage.setItem(key, id);
  };

  const ask = async (text: string) => {
    let r: Reply;
    try {
      r = await api<Reply>(b("/assistant"), { body: { sessionId: sid.current, text, mode: "voice" } });
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      // The free AI tier allows only so many words a minute; say so kindly instead of reading an error.
      if (/respond properly|too many|try again/i.test(m)) return "I'm a little swamped right now. Give me about twenty seconds, then say that again.";
      if (/still working/i.test(m)) return null;
      throw e;
    }
    keep(r.sessionId);
    for (const a of r.actions ?? []) {
      if (a.kind === "navigate" && a.link) {
        nav(a.link);
        continue;
      }
      toast(a.label);
      if (a.kind === "menu" || a.kind === "order") {
        // Show the change: go to the page it happened on, or refresh it if we're already there.
        const path = a.link?.split("?")[0];
        if (path && where.current !== path) nav(a.link!);
        else if (a.kind === "menu") onChanged();
      } else onChanged();
    }
    return r.reply;
  };
  const talk = useHandsFree(ask);

  const greet = async () => {
    const r = await api<Reply>(b("/assistant/greeting"), { body: { sessionId: sid.current } });
    keep(r.sessionId);
    return r.reply;
  };

  const begin = () => {
    setOpen(true);
    if (talk.canListen && talk.phase === "idle") void talk.start(greet);
  };
  const close = () => {
    talk.stop();
    setOpen(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = typed.trim();
    if (!t) return;
    setTyped("");
    void talk.send(t);
  };

  // Escape ends the conversation.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const live = talk.phase !== "idle";
  return (
    <>
      <div className="amv-toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="amv-toast"><span className="amv-tick" aria-hidden="true">✓</span>{t.text}</div>)}
      </div>

      {open && (
        <section className="amv-panel" aria-label="Talk to Amicable">
          <header className="amv-head">
            <AmicableOrb phase={talk.phase} size={40} />
            <div className="amv-title">
              <b>Amicable</b>
              <span className={`amv-state amv-s-${talk.phase}`}>{talk.canListen ? LABEL[talk.phase] : "Typing mode"}</span>
            </div>
            <button className="icon-btn" onClick={close} aria-label="Close Amicable"><X size={16} /></button>
          </header>

          <div className="amv-captions" aria-live="polite">
            {!talk.heard && !talk.reply && (
              <p className="amv-hint">
                {talk.canListen ? <>Just talk. Try <q>How's today going?</q>, <q>Show me the kitchen</q> or <q>Take the garlic knots off the menu</q>. Say <q>that's all</q> when you're done.</> : "Ask me anything about the business, or tell me what to open or change."}
              </p>
            )}
            {talk.heard && <p className="amv-you"><span>You</span>{talk.heard}</p>}
            {talk.reply && (
              <p className="amv-ami">
                <span>Amicable</span>
                {talk.saying ? <Spoken text={talk.reply} current={talk.saying} /> : speakable(talk.reply)}
              </p>
            )}
            {talk.phase === "thinking" && <p className="amv-dots" aria-label="Thinking"><i /><i /><i /></p>}
          </div>

          {talk.error && <p className="amv-error" role="alert">{talk.error}</p>}
          {!talk.canListen && <p className="amv-note">Voice isn't supported in this browser (try Chrome or Edge), so type instead.</p>}

          <form className="amv-type" onSubmit={submit}>
            <label className="sr-only" htmlFor="amv-in">Type to Amicable</label>
            <input id="amv-in" className="in" placeholder={live ? "Or type here…" : "Type a message…"} value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={4000} />
            <button className="b b-sm" disabled={!typed.trim()} aria-label="Send"><Send size={15} /></button>
          </form>

          {talk.canListen && (
            live ? (
              <button className="amv-big stop" onClick={talk.stop}><Square size={14} /> Stop talking</button>
            ) : (
              <button className="amv-big" onClick={() => void talk.start(talk.reply ? undefined : greet)}><Mic size={15} /> Talk to Amicable</button>
            )
          )}
        </section>
      )}

      <button className={`amv-fab${open ? " open" : ""}${live ? " live" : ""}`} onClick={() => (open ? close() : begin())} aria-label={open ? "Close Amicable" : "Talk to Amicable"} aria-expanded={open}>
        <AmicableOrb phase={talk.phase} size={30} />
        <span>{open ? (live ? LABEL[talk.phase] : "Close") : "Amicable"}</span>
      </button>
    </>
  );
}

/** The reply with the sentence being spoken right now highlighted. */
function Spoken({ text, current }: { text: string; current: string }) {
  const all = speakable(text);
  const at = all.indexOf(current);
  if (at < 0) return <>{all}</>;
  return <>{all.slice(0, at)}<mark>{current}</mark>{all.slice(at + current.length)}</>;
}

/** Voice picker and speed slider, saved in this browser. Shown in Settings. */
export function VoiceSettings() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => englishVoices());
  const [prefs, setPrefs] = useState(voicePrefs);
  useEffect(() => {
    if (!ttsAvailable) return;
    const load = () => setVoices(englishVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  if (!ttsAvailable) return <p className="muted">This browser can't speak out loud, so Amicable will reply in text.</p>;
  const update = (p: { name?: string | null; rate?: number }) => {
    setVoicePrefs(p);
    setPrefs(voicePrefs());
  };
  const best = pickVoice();
  const test = () => {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance("Hey, it's Amicable. This is how I'll sound.");
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = voicePrefs().rate;
    window.speechSynthesis.speak(u);
  };
  return (
    <div className="amv-settings">
      <label>
        <span>Voice</span>
        <select className="in" value={prefs.name ?? ""} onChange={(e) => update({ name: e.target.value || null })}>
          <option value="">Best available{best && !prefs.name ? ` (${best.name})` : ""}</option>
          {voices.map((v) => <option key={v.name} value={v.name}>{v.name} · {v.lang}</option>)}
        </select>
      </label>
      <label>
        <span>Speed · {prefs.rate.toFixed(2)}×</span>
        <input type="range" min={0.7} max={1.5} step={0.05} value={prefs.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
      </label>
      <div className="amv-set-row">
        <button type="button" className="b b-sm" onClick={test}>Play a sample</button>
        {prefs.rate !== DEFAULT_RATE && <button type="button" className="b b-sm b-ghost" onClick={() => update({ rate: DEFAULT_RATE })}>Reset speed</button>}
      </div>
    </div>
  );
}
