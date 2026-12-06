// "Talk to Amicable": the floating button on every app page and its hands-free voice panel.
// Listen → send after a short silence → think → speak → listen, until "stop" / "that's all" /
// "bye Amicable" or the stop button. With the wake word on, saying "Amicable" (or "Hey
// Amicable, show me the kitchen") starts a conversation from any page, like Siri.
// Replies use a natural voice made on the server (your cloned voice, or Groq's), falling back
// to the browser's voice. Actions Amicable takes show up right away, with a toast.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Ear, EarOff, Mic, Paperclip, Send, Square, Upload, X } from "lucide-react";
import { ApiError, api, markFresh, streamLines, upload } from "../api";
import { useBiz, useSession } from "../session";
import { DEFAULT_RATE, canPlaySound, englishVoices, pickVoice, setVoicePrefs, speakable, ttsAvailable, useHandsFree, voicePrefs, SpeechRecognitionImpl, type OnPiece, type TalkPhase, type TurnTiming } from "../voice";
import "../styles/memory.css";
import "../styles/amicable-voice.css";
import { notify } from "../notify";
import { keepPersonal, loadPersonal } from "../personal";
import { SmartChips } from "./SmartChips";

interface Action { kind: string; label: string; link?: string; undo?: { kind: string; id: string; available?: boolean } }
/** Where the server's time went on a turn (model calls and each tool, in ms). */
interface ServerTiming { totalMs: number; path: "shortcut" | "model"; model: number[]; tools: { name: string; ms: number; ok: boolean }[] }
interface Reply { sessionId: string; reply: string; actions?: Action[]; carry?: string; personal?: unknown; timing?: ServerTiming }
type StreamEvent = { type: "say" | "filler"; text: string } | ({ type: "done" } & Reply) | { type: "error"; status: number; message: string };
const DEBUG_KEY = "amicable.debug";
/** The timing overlay: on in development, or after opening the app once with ?debug=voice (?debug=off hides it). */
function debugOn(): boolean {
  if (typeof window === "undefined") return false;
  const q = new URLSearchParams(window.location.search).get("debug");
  if (q === "voice") localStorage.setItem(DEBUG_KEY, "1");
  if (q === "off") localStorage.removeItem(DEBUG_KEY);
  return import.meta.env.DEV || localStorage.getItem(DEBUG_KEY) === "1";
}
interface Toast { id: number; text: string; undo?: Action["undo"] }
/** The command bar (Ctrl+K) asks Amicable through these events. */
export const ASK_EVENT = "amicable:ask";
export const LISTEN_EVENT = "amicable:listen";
const HINT_KEY = "amicable.hint.seen";
export interface VoiceStatus {
  provider: "elevenlabs" | "groq" | "browser";
  cloned: { name: string; clonedAt: number | null } | null;
  canClone: boolean;
  persona: string;
  note: string | null;
}

const LABEL: Record<TalkPhase, string> = { idle: "Ready", listening: "Listening…", thinking: "Thinking…", speaking: "Speaking" };
const WAKE_KEY = "amicable.wake";
const PREFS_EVENT = "amicable:voice-prefs";
// On unless the person switched it off.
const wakeOn = () => typeof localStorage !== "undefined" && localStorage.getItem(WAKE_KEY) !== "0";
const ACKS = ["Yeah?", "Hey, what's up?", "Yep, I'm here.", "What's up?"];
function setWake(on: boolean) {
  localStorage.setItem(WAKE_KEY, on ? "1" : "0");
  window.dispatchEvent(new Event(PREFS_EVENT));
}

/**
 * The sidebar's wake-word switch: shows whether Amicable is listening for "Hey Amicable" (a
 * pulsing dot) and turns it on or off. Same setting as the voice panel and Settings.
 */
export function WakeToggle() {
  const [on, setOn] = useState(wakeOn);
  useEffect(() => {
    const sync = () => setOn(wakeOn());
    window.addEventListener(PREFS_EVENT, sync);
    return () => window.removeEventListener(PREFS_EVENT, sync);
  }, []);
  if (!SpeechRecognitionImpl) return null;
  return (
    <button type="button" className={`sb-link sb-wake${on ? " on" : ""}`} aria-pressed={on} onClick={() => setWake(!on)}
      title={on ? "Listening for “Hey Amicable”. Click to turn the wake word off." : "Turn on the wake word, then just say “Hey Amicable”."}>
      {on ? <Mic size={17} /> : <EarOff size={17} />}
      <span className="grow">{on ? "Listening for “Hey Amicable”" : "Wake word off"}</span>
      {on && <span className="sb-wake-dot" aria-hidden="true" />}
    </button>
  );
}

/** Natural-voice audio for one piece of text from the server, or null for the browser voice. */
/** The draft (email, call message) in a reply: shown on screen, never read aloud. */
function draftOf(reply: string): string | null {
  const m = /```[a-z]*\n?([\s\S]*?)```/.exec(reply ?? "");
  return m ? m[1].trim() : null;
}

async function fetchVoice(url: string, text: string, around: { prev?: string; next?: string } = {}): Promise<Blob | null> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, ...around }) });
  if (res.status !== 200) return null;
  const blob = await res.blob();
  return blob.size > 100 ? blob : null;
}

/** The animated orb: breathing when idle, rippling while listening, spinning while thinking, pulsing with bars while speaking. */
export function AmicableOrb({ phase, size = 64, dozing = false }: { phase: TalkPhase; size?: number; dozing?: boolean }) {
  return (
    <span className={`amv-orb amv-${phase}${dozing ? " amv-dozing" : ""}`} style={{ width: size, height: size }} aria-hidden="true">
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
  const [wake, setWakeState] = useState(wakeOn);
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [attaching, setAttaching] = useState<string | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const key = `amicable.voice.${business.id}`;
  const sid = useRef<string | null>(sessionStorage.getItem(key));
  const where = useRef(loc.pathname);
  where.current = loc.pathname;
  const whereQuery = useRef(loc.search);
  whereQuery.current = loc.search;
  const [debug] = useState(debugOn);
  const serverTiming = useRef<ServerTiming | null>(null);
  const [timing, setTiming] = useState<{ client: TurnTiming; server: ServerTiming | null } | null>(null);
  const onTiming = (client: TurnTiming) => {
    const server = serverTiming.current;
    serverTiming.current = null;
    if (!debug) return;
    setTiming({ client, server });
    // Into the server log too, next to the server's own line for this turn.
    void api(b("/amicable/timing"), { body: { ...stages(client, server), voice: client.voice, path: server?.path ?? null, tools: server?.tools.map((t) => t.name) ?? [] } }).catch(() => undefined);
  };

  // Voice status, and stay in sync with the Settings page.
  useEffect(() => {
    const load = () => {
      setWakeState(wakeOn());
      api<VoiceStatus>(b("/voice")).then(setStatus).catch(() => setStatus(null));
    };
    load();
    window.addEventListener(PREFS_EVENT, load);
    return () => window.removeEventListener(PREFS_EVENT, load);
  }, [b]);

  const toast = (text: string, undo?: Action["undo"]) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, undo }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), undo ? 9000 : 4500);
  };
  const undoToast = async (t: Toast) => {
    setToasts((x) => x.filter((y) => y.id !== t.id));
    try {
      const r = await api<{ said: string }>(b("/amicable/undo"), { body: t.undo });
      toast(`Undone. ${r.said}`);
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't undo that.");
    }
  };
  const [hint, setHint] = useState(() => typeof localStorage !== "undefined" && !localStorage.getItem(HINT_KEY));
  const seen = () => { setHint(false); localStorage.setItem(HINT_KEY, "1"); };
  const [chipKey, setChipKey] = useState(0);
  // The server's signed snapshot of this conversation: sent back each time, so any server instance can continue it.
  const carry = useRef<string | null>(sessionStorage.getItem(`${key}.carry`));
  const keep = (id: string, c?: string) => {
    sid.current = id;
    sessionStorage.setItem(key, id);
    if (!c) return;
    carry.current = c;
    try { sessionStorage.setItem(`${key}.carry`, c); } catch { /* storage full: the in-memory copy still works */ }
  };

  /** When a failure was last said out loud, so the same apology is never said twice in a row. */
  const lastSorry = useRef(0);
  const ask = async (text: string, onPiece?: OnPiece, signal?: AbortSignal): Promise<string | null> => {
    let r: Reply | null = null;
    const started = Date.now();
    let spoke = false;
    const once = async () => {
      // Streamed: each sentence is spoken as soon as it's written; "done" carries the whole reply.
      await streamLines<StreamEvent>(b("/assistant/stream"), { sessionId: sid.current, text, mode: "voice", carry: carry.current, personal: loadPersonal(business.id) }, (ev) => {
        if (ev.type === "say" || ev.type === "filler") { spoke = true; onPiece?.(ev.text, ev.type); }
        else if (ev.type === "done") r = ev;
        else if (ev.type === "error") throw new ApiError(ev.status, ev.message);
      }, signal);
      if (!r) throw new ApiError(0, "The connection dropped. Please try again.");
    };
    try {
      try {
        await once();
      } catch (e) {
        // A hiccup (timeout, dropped connection, the AI briefly failing) before anything was said:
        // try once more, quietly, instead of apologizing.
        const status = e instanceof ApiError ? e.status : -1;
        if (signal?.aborted || spoke || ![0, 500, 502, 503, 504].includes(status) || Date.now() - started > 12_000) throw e;
        await once();
      }
      r = r as unknown as Reply;
      serverTiming.current = r.timing ?? null;
      keepPersonal(business.id, r.personal);
      // A long task finished while the owner looked elsewhere: tell them.
      if (Date.now() - started > 8000 && document.hidden) notify("amicable", "Amicable is done", r.reply.split("```")[0].slice(0, 140));
    } catch (e) {
      if (signal?.aborted) return null; // replaced by a newer message: nothing to say
      const status = e instanceof ApiError ? e.status : -1;
      if (status === 409 || status === 499) return null; // replaced by (or still finishing) another message
      if (status === 429 || status === 0 || status >= 500) {
        // Say it once; if it happens again right away, show it instead of repeating it out loud.
        const line = status === 429 ? "I'm getting a lot of requests at once. Give me a few seconds and ask again." : "Sorry, I lost that one. Could you say it again?";
        if (Date.now() - lastSorry.current < 30_000) {
          talkRef.current?.setError(e instanceof Error ? e.message : line);
          return null;
        }
        lastSorry.current = Date.now();
        return line;
      }
      throw e;
    }
    lastSorry.current = 0;
    keep(r.sessionId, r.carry);
    // Amicable changed something: the pages that show it read the newest data for a few seconds.
    if (r.actions?.some((a) => a.kind !== "navigate")) markFresh();
    for (const a of r.actions ?? []) {
      if (a.kind === "navigate" && a.link) {
        nav(a.link);
        continue;
      }
      toast(a.label, a.undo);
      if (a.kind === "appointment" && a.link) {
        // Show the booking: open Appointments on its week (or refresh it if that's already on screen).
        const [path, query = ""] = a.link.split("?");
        if (where.current !== path || whereQuery.current !== (query ? `?${query}` : "")) nav(a.link);
        onChanged();
      } else if (a.kind === "menu" || a.kind === "order") {
        // Show the change: go to the page it happened on, or refresh it if we're already there.
        const path = a.link?.split("?")[0];
        if (path && where.current !== path) nav(a.link!);
        else if (a.kind === "menu") onChanged();
      } else onChanged();
    }
    setChipKey((k) => k + 1);
    return r.reply;
  };
  const natural = !!status && status.provider !== "browser";
  const talkRef = useRef<{ setError: (m: string | null) => void } | null>(null);
  const talk = useHandsFree(ask, {
    fetchAudio: natural ? (text, around) => fetchVoice(b("/tts"), text, around) : undefined,
    wake,
    onWake: () => setOpen(true),
    ackLine: () => ACKS[Math.floor(Math.random() * ACKS.length)],
    onTiming,
  });
  talkRef.current = talk;
  // Panel opened: have the server look up the usual first questions' facts now (at most once a minute).
  const warmed = useRef(0);
  useEffect(() => {
    if (!open || Date.now() - warmed.current < 60_000) return;
    warmed.current = Date.now();
    void api(b("/amicable/warm"), { body: {} }).catch(() => undefined);
  }, [open, b]);
  // Warm the short replies in the natural voice so the wake-up answer is instant.
  useEffect(() => {
    if (!natural) return;
    for (const line of ACKS) void fetchVoice(b("/tts"), line).catch(() => null);
  }, [natural, b]);
  const [soundOk, setSoundOk] = useState(canPlaySound);
  useEffect(() => {
    if (soundOk) return;
    const ok = () => setSoundOk(true);
    window.addEventListener("pointerdown", ok, { once: true });
    window.addEventListener("keydown", ok, { once: true });
    return () => { window.removeEventListener("pointerdown", ok); window.removeEventListener("keydown", ok); };
  }, [soundOk]);

  // The spoken hello: once per conversation (this tab's session), however often the panel opens.
  const greetedKey = `${key}.greeted`;
  const greeting = useRef<Promise<string | null> | null>(null);
  const greet = (): Promise<string | null> => {
    if (sessionStorage.getItem(greetedKey) === "1") return Promise.resolve(null);
    greeting.current ??= (async () => {
      try {
        const r = await api<Reply & { already?: boolean }>(b("/assistant/greeting"), { body: { sessionId: sid.current, carry: carry.current, personal: loadPersonal(business.id) } });
        keep(r.sessionId, r.carry);
        keepPersonal(business.id, r.personal);
        sessionStorage.setItem(greetedKey, "1");
        return r.already ? null : r.reply || null;
      } finally {
        greeting.current = null;
      }
    })();
    return greeting.current;
  };

  const begin = () => {
    seen();
    setOpen(true);
    if (talk.canListen && talk.phase === "idle") void talk.start(greet);
  };
  const close = () => {
    talk.stop();
    setOpen(false);
  };
  // Attach a file: it's uploaded to Documents, then Amicable files it and sums it up out loud.
  const attach = async (file: File) => {
    setAttaching(file.name);
    try {
      const doc = await upload<{ id: string; title: string }>(b("/documents/upload"), file);
      onChanged();
      await talk.send(`I attached "${doc.title}" (document id ${doc.id}). File it and summarize it.`);
    } catch (e) {
      talk.setError(e instanceof Error ? e.message : "Couldn't upload that file.");
    } finally {
      setAttaching(null);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = typed.trim();
    if (!t) return;
    setTyped("");
    void talk.send(t);
  };

  // The command bar: typed requests go straight to Amicable, the mic starts listening.
  const sendRef = useRef(talk.send);
  sendRef.current = talk.send;
  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => {
    const onAsk = (e: Event) => { seen(); setOpen(true); void sendRef.current(String((e as CustomEvent<string>).detail ?? "")); };
    const onListen = () => beginRef.current();
    window.addEventListener(ASK_EVENT, onAsk);
    window.addEventListener(LISTEN_EVENT, onListen);
    return () => { window.removeEventListener(ASK_EVENT, onAsk); window.removeEventListener(LISTEN_EVENT, onListen); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Escape ends the conversation.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const live = talk.phase !== "idle";
  const fabText = open ? (live ? LABEL[talk.phase] : "Close") : talk.dozing ? "Say “Hey Amicable”" : "Amicable";
  return (
    <>
      <div className={`amv-glow${live ? ` on amv-g-${talk.phase}` : ""}`} aria-hidden="true"><i /><i /></div>
      <div className="amv-toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="amv-toast">
            <span className="amv-tick" aria-hidden="true">✓</span>{t.text}
            {t.undo && <button type="button" className="b b-sm b-ghost" style={{ marginLeft: 8, pointerEvents: "auto" }} onClick={() => void undoToast(t)}>Undo</button>}
          </div>
        ))}
      </div>

      {open && (
        <section className="amv-panel" aria-label="Talk to Amicable">
          <header className="amv-head">
            <AmicableOrb phase={talk.phase} size={40} dozing={talk.dozing} />
            <div className="amv-title">
              <b>Amicable</b>
              <span className={`amv-state amv-s-${talk.phase}`}>{talk.canListen ? (talk.dozing && !live ? "Listening for “Hey Amicable”" : LABEL[talk.phase]) : "Typing mode"}</span>
            </div>
            {talk.canListen && (
              <button className={`icon-btn amv-wake${wake ? " on" : ""}`} onClick={() => setWake(!wake)} aria-pressed={wake} title={wake ? "Wake word on: say “Hey Amicable” any time this tab is open" : "Turn on the wake word"} aria-label="Wake word">
                {wake ? <Ear size={16} /> : <EarOff size={16} />}
              </button>
            )}
            <button className="icon-btn" onClick={close} aria-label="Close Amicable"><X size={16} /></button>
          </header>

          <div className="amv-captions" aria-live="polite">
            {!talk.heard && !talk.reply && (
              <p className="amv-hint">
                {talk.canListen ? <>Just talk. Try <q>How's today going?</q>, <q>Add a calzone for $14 and put it on tomorrow's specials</q> or <q>Take the garlic knots off the menu</q>. Attach a file with the clip and I'll file it. Say <q>that's all</q> when you're done.{wake ? <> Any time, just say <q>Hey Amicable</q>.</> : null}</> : "Ask me anything about the business, or tell me what to open or change."}
              </p>
            )}
            {!live && <SmartChips onPick={(p) => void talk.send(p)} refreshKey={chipKey} />}
            {talk.heard && <p className="amv-you"><span>You</span>{talk.heard}</p>}
            {talk.reply && (
              <p className="amv-ami">
                <span>Amicable</span>
                {talk.saying ? <Spoken text={talk.reply} current={talk.saying} /> : speakable(talk.reply)}
              </p>
            )}
            {draftOf(talk.reply) && <pre className="amv-draft" aria-label="Draft">{draftOf(talk.reply)}</pre>}
            {talk.phase === "thinking" && <p className="amv-dots" aria-label="Thinking"><i /><i /><i /></p>}
          </div>

          {debug && timing && <TimingOverlay t={timing} />}
          {talk.error && <p className="amv-error" role="alert">{talk.error}</p>}
          {attaching && <p className="amv-note" role="status">Uploading {attaching}…</p>}
          {!talk.canListen && <p className="amv-note">Voice isn't supported in this browser (try Chrome or Edge), so type instead.</p>}

          <form className="amv-type" onSubmit={submit}>
            <label className="sr-only" htmlFor="amv-in">Type to Amicable</label>
            <button type="button" className="b b-sm b-ghost" onClick={() => fileIn.current?.click()} disabled={!!attaching} aria-label="Attach a document" title="Attach a document: Amicable files it and sums it up"><Paperclip size={15} /></button>
            <input ref={fileIn} type="file" hidden accept=".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void attach(f); }} />
            <input id="amv-in" className="in" placeholder={live ? "Or type here…" : "Type a message…"} value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={4000} />
            <button className="b b-sm" disabled={!typed.trim()} aria-label="Send"><Send size={15} /></button>
          </form>

          {talk.canListen && (
            live ? (
              <button className="amv-big stop" onClick={talk.stop}><Square size={14} /> Stop talking</button>
            ) : (
              <button className="amv-big" onClick={() => void talk.start(greet)}><Mic size={15} /> Talk to Amicable</button>
            )
          )}
        </section>
      )}

      {hint && !open && (
        <div className="first-hint" role="note">
          <span>Tap here (or press <kbd className="k">Ctrl K</kbd>) and just ask. Amicable runs the business with you.</span>
          <button type="button" onClick={seen} aria-label="Got it"><X size={14} /></button>
        </div>
      )}
      <button className={`amv-fab${open ? " open" : ""}${live ? " live" : ""}${talk.dozing && !live ? " dozing" : ""}`} onClick={() => (open ? close() : begin())} aria-label={open ? "Close Amicable" : "Talk to Amicable"} aria-expanded={open}>
        <AmicableOrb phase={talk.phase} size={30} dozing={talk.dozing} />
        <span>{fabText}</span>
        {talk.dozing && !soundOk && !live && <em className="amv-fab-tip">click anywhere once so I can talk</em>}
      </button>
    </>
  );
}

/** A turn's stages in ms: the wait for silence, the server, the network, the voice. null = didn't happen. */
export function stages(c: TurnTiming, server: ServerTiming | null) {
  const d = (a: number, b: number) => (a && b ? Math.max(0, b - a) : null);
  const round = d(c.sent, c.reply);
  return {
    endpointMs: d(c.speechEnd, c.sent),
    serverMs: server?.totalMs ?? null,
    modelMs: server?.model.reduce((x, y) => x + y, 0) ?? null,
    toolMs: server?.tools.reduce((x, y) => x + y.ms, 0) ?? null,
    networkMs: round != null && server ? Math.max(0, round - server.totalMs) : null,
    /** Sent → the first sentence (or filler) streamed back: what the voice waits on. */
    firstTextMs: d(c.sent, c.firstText || c.reply),
    firstByteMs: d(c.firstText || c.reply, c.firstByte),
    playMs: d(c.firstByte || c.firstText || c.reply, c.playing),
    totalMs: d(c.speechEnd || c.sent, c.playing),
  };
}

/** Dev-only: where the time went on the last turn. */
function TimingOverlay({ t }: { t: { client: TurnTiming; server: ServerTiming | null } }) {
  const st = stages(t.client, t.server);
  const ms = (x: number | null) => (x == null ? "–" : `${x} ms`);
  const rows: [string, number | null][] = [
    ["speech end → sent (silence wait)", st.endpointMs],
    [`server (${t.server?.path ?? "?"})`, st.serverMs],
    [`  model ${t.server?.model.length ?? 0}× ${t.server?.model.join(" + ") ?? ""}`, st.modelMs],
    ...(t.server?.tools ?? []).map((x): [string, number | null] => [`  ${x.name}${x.ok ? "" : " (failed)"}`, x.ms]),
    ["network + overhead", st.networkMs],
    ["sent → first sentence back", st.firstTextMs],
    ["first sentence → first audio byte", st.firstByteMs],
    [`→ sound starts (${t.client.voice})`, st.playMs],
    ["TOTAL speech end → sound", st.totalMs],
  ];
  return (
    <div className="amv-timing" aria-label="Turn timing (dev)">
      {rows.map(([k, v]) => <div key={k}><span>{k}</span><b>{ms(v)}</b></div>)}
    </div>
  );
}

/** The reply with the sentence being spoken right now highlighted. */
function Spoken({ text, current }: { text: string; current: string }) {
  const all = speakable(text);
  const at = all.indexOf(current);
  if (at < 0) return <>{all}</>;
  return <>{all.slice(0, at)}<mark>{current}</mark>{all.slice(at + current.length)}</>;
}

const PROVIDER: Record<VoiceStatus["provider"], string> = {
  elevenlabs: "Your own voice (cloned)",
  groq: "Natural voice (Groq Orpheus)",
  browser: "Browser voice",
};
const READ_ALOUD = "Hi, I'm Amicable, the right-hand at our restaurant. Let me tell you how today's going. We've got a few orders in the oven, two waiting on the pickup shelf, and the lunch rush is right around the corner. Honestly? That's my favorite part of the day. Want me to open the kitchen, or should we check on this week's sales first? Either way, I've got you.";

/** Amicable's voice, personality and wake word. Shown in Settings. */
export function VoiceSettings() {
  const { b } = useBiz();
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => englishVoices());
  const [prefs, setPrefs] = useState(voicePrefs);
  const [wake, setWakeState] = useState(wakeOn);
  const [persona, setPersona] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = useHandsFree(async () => null, { fetchAudio: status && status.provider !== "browser" ? (t) => fetchVoice(b("/tts"), t) : undefined });

  useEffect(() => {
    api<VoiceStatus>(b("/voice")).then((s) => { setStatus(s); setPersona(s.persona); }).catch(() => undefined);
  }, [b]);
  useEffect(() => {
    if (!ttsAvailable) return;
    const load = () => setVoices(englishVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);

  const changed = (s: VoiceStatus) => {
    setStatus(s);
    window.dispatchEvent(new Event(PREFS_EVENT));
  };
  const update = (p: { name?: string | null; rate?: number }) => {
    setVoicePrefs(p);
    setPrefs(voicePrefs());
  };
  const savePersona = async () => {
    setBusy(true);
    setMsg(null);
    try {
      changed(await api<VoiceStatus>(b("/voice/persona"), { method: "PUT", body: { persona } }));
      setMsg({ ok: true, text: "Personality saved. Amicable uses it from the next message." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't save." });
    } finally {
      setBusy(false);
    }
  };
  const best = pickVoice();

  return (
    <div className="amv-settings">
      <div className="amv-set-status">
        <span>Speaking with</span>
        <b>{status ? PROVIDER[status.provider] : "…"}</b>
        {status?.cloned && <span className="muted">{status.cloned.name}</span>}
      </div>
      {status?.note && <p className="amv-set-note">{status.note}</p>}
      <div className="amv-set-row">
        <button type="button" className="b b-sm" onClick={() => preview.preview("Hey, it's Amicable. This is how I'll sound when we talk.")}>Play a sample</button>
      </div>

      <CloneVoice status={status} onDone={changed} />

      <label>
        <span>Personality <small className="muted">(how Amicable should come across, in your words)</small></span>
        <textarea className="in" rows={3} maxLength={600} value={persona} onChange={(e) => setPersona(e.target.value)}
          placeholder="e.g. Talks like a laid-back Jersey shore pizza guy. Calls me boss. Short and funny, hypes up good days." />
      </label>
      <div className="amv-set-row">
        <button type="button" className="b b-sm" disabled={busy || persona === (status?.persona ?? "")} onClick={() => void savePersona()}>Save personality</button>
      </div>

      {SpeechRecognitionImpl && (
        <label className="mem-switch">
          <input type="checkbox" role="switch" checked={wake} onChange={(e) => { setWake(e.target.checked); setWakeState(e.target.checked); }} />
          <span className="mem-track" aria-hidden="true"><i /></span>
          <span>Wake word: say <b>“Hey Amicable”</b> any time this tab is open</span>
        </label>
      )}
      {wake && <p className="amv-set-note">While it's on, the browser listens only for “Hey Amicable” (its speech service hears the audio) and ignores everything else. Turn it off when you don't need it.</p>}
      <p className="amv-set-note"><b>Microphone:</b> Amicable asks the browser for echo cancellation, noise suppression and automatic volume. It doesn't listen while it talks (or for half a second after), except for “stop”, and it only answers close-up speech: quieter voices across the room or on another call, coughs and very short or unclear snippets are ignored. In a very loud room, speak toward the mic.</p>

      {status?.provider === "browser" && ttsAvailable && (
        <label>
          <span>Browser voice</span>
          <select className="in" value={prefs.name ?? ""} onChange={(e) => update({ name: e.target.value || null })}>
            <option value="">Best available{best && !prefs.name ? ` (${best.name})` : ""}</option>
            {voices.map((v) => <option key={v.name} value={v.name}>{v.name} · {v.lang}</option>)}
          </select>
        </label>
      )}
      <label>
        <span>Speed · {prefs.rate.toFixed(2)}×</span>
        <input type="range" min={0.7} max={1.5} step={0.05} value={prefs.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
      </label>
      {prefs.rate !== DEFAULT_RATE && <div className="amv-set-row"><button type="button" className="b b-sm b-ghost" onClick={() => update({ rate: DEFAULT_RATE })}>Reset speed</button></div>}
      {msg && <p className={msg.ok ? "amv-set-ok" : "amv-error"} role="status">{msg.text}</p>}
    </div>
  );
}

/** Record (or upload) about a minute of your voice and clone it for Amicable. */
function CloneVoice({ status, onDone }: { status: VoiceStatus | null; onDone: (s: VoiceStatus) => void }) {
  const { b } = useBiz();
  const { me } = useSession();
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const [sample, setSample] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  if (!status) return null;
  if (!status.canClone) {
    return <p className="amv-set-note">Want Amicable to talk in <b>your</b> voice? Add an <code>ELEVENLABS_API_KEY</code> to the server's <code>.env</code> and restart, and a voice recorder appears here.</p>;
  }

  const startRec = async () => {
    setMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const r = new MediaRecorder(stream);
      const parts: Blob[] = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = r.mimeType || "audio/webm";
        setSample(new File(parts, `voice-sample.${type.includes("mp4") ? "m4a" : "webm"}`, { type }));
      };
      r.start();
      setRec(r);
      setSecs(0);
      timer.current = setInterval(() => setSecs((s) => {
        if (s + 1 >= 90) { r.stop(); setRec(null); if (timer.current) clearInterval(timer.current); }
        return s + 1;
      }), 1000);
    } catch {
      setMsg({ ok: false, text: "Couldn't use the microphone. Allow it in the address bar, or upload a recording instead." });
    }
  };
  const stopRec = () => {
    rec?.stop();
    setRec(null);
    if (timer.current) clearInterval(timer.current);
  };
  const send = async () => {
    if (!sample) return;
    setBusy(true);
    setMsg(null);
    try {
      const s = await upload<VoiceStatus>(b("/voice/clone"), sample, { name: `${me?.user?.name ?? "Owner"}'s voice`, consent: consent ? "yes" : "no" });
      onDone(s);
      setSample(null);
      setMsg({ ok: true, text: "Done! Amicable now talks in your voice. Hit “Play a sample” to hear it." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Cloning didn't work." });
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm("Stop using the cloned voice and delete it?")) return;
    setBusy(true);
    try { onDone(await api<VoiceStatus>(b("/voice/clone"), { method: "DELETE" })); } finally { setBusy(false); }
  };

  return (
    <div className="amv-clone">
      <b>{status.cloned ? "Your voice is set up" : "Use your own voice"}</b>
      {!status.cloned && (
        <>
          <p className="amv-set-note">Record 30 to 90 seconds in a quiet room, reading this out loud naturally:</p>
          <blockquote className="amv-read">{READ_ALOUD}</blockquote>
        </>
      )}
      <div className="amv-set-row">
        {rec ? (
          <button type="button" className="b b-sm amv-recording" onClick={stopRec}><Square size={13} /> Stop · {secs}s</button>
        ) : (
          <button type="button" className="b b-sm" onClick={() => void startRec()} disabled={busy}><Mic size={14} /> {status.cloned ? "Re-record" : "Record"}</button>
        )}
        <button type="button" className="b b-sm b-ghost" onClick={() => fileIn.current?.click()} disabled={busy || !!rec}><Upload size={14} /> Upload a file</button>
        <input ref={fileIn} type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) setSample(f); e.target.value = ""; }} />
        {status.cloned && <button type="button" className="b b-sm b-ghost" onClick={() => void remove()} disabled={busy}>Remove</button>}
      </div>
      {sample && (
        <div className="amv-sample">
          <audio controls src={URL.createObjectURL(sample)} />
          <label className="amv-consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>This is my voice (or I have the speaker's permission), and I'm OK with it being sent to ElevenLabs to create the clone.</span>
          </label>
          <button type="button" className="amv-big" disabled={!consent || busy} onClick={() => void send()}>{busy ? "Cloning…" : "Make this Amicable's voice"}</button>
        </div>
      )}
      {msg && <p className={msg.ok ? "amv-set-ok" : "amv-error"} role="status">{msg.text}</p>}
    </div>
  );
}
