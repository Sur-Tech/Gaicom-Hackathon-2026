import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { money } from "../format";

// Minimal typings for the Web Speech API (Chrome/Edge/Safari expose it with a webkit prefix).
interface SpeechRecognitionResultLike { isFinal: boolean; 0: { transcript: string } }
interface SpeechRecognitionEventLike { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SRCtor = new () => SpeechRecognitionLike;
const SpeechRecognitionImpl: SRCtor | undefined =
  typeof window !== "undefined"
    ? ((window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: SRCtor }).webkitSpeechRecognition)
    : undefined;
const ttsAvailable = typeof window !== "undefined" && "speechSynthesis" in window;

interface CallState {
  sessionId: string;
  ended: boolean;
  customerName: string | null;
  lines: { label: string; quantity: number; lineTotalCents: number; notes: string | null }[];
  totalCents: number | null;
  problems: string[];
  lastQuote: { waitMin: number; readyClock: string } | null;
  placedOrder: { id: string; number: number; token: string; readyClock: string; waitMin: number } | null;
  bookings: { id: string; service: string; when: string }[];
  messageTaken: boolean;
}
interface PublicBiz { name: string; aiAvailable: boolean; features: { phone: boolean; ordering: boolean; booking: boolean } }
interface Bubble { who: "agent" | "caller" | "system"; text: string }
type Mic = "idle" | "listening" | "thinking" | "speaking";

function pickVoice(): SpeechSynthesisVoice | null {
  if (!ttsAvailable) return null;
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  const prefs = ["Samantha", "Google US English", "Microsoft Aria", "Microsoft Jenny", "Ava", "Allison", "Karen"];
  for (const name of prefs) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return voices.find((v) => v.lang === "en-US") ?? voices[0] ?? null;
}

export default function PhonePage() {
  const { slug = "" } = useParams();
  const [biz, setBiz] = useState<PublicBiz | null>(null);
  const [bizError, setBizError] = useState<string | null>(null);
  useEffect(() => {
    api<PublicBiz>(`/api/public/${slug}`).then((b) => { setBiz(b); document.title = `Call ${b.name} · AI receptionist`; }).catch((e) => setBizError((e as Error).message));
  }, [slug]);
  const [callerNumber, setCallerNumber] = useState("(555) 014-2277");
  const [call, setCall] = useState<CallState | null>(null);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [mic, setMic] = useState<Mic>("idle");
  const [interim, setInterim] = useState("");
  const [text, setText] = useState("");
  const [handsFree, setHandsFree] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const callRef = useRef<CallState | null>(null);
  const handsFreeRef = useRef(handsFree);
  const transcriptRef = useRef<HTMLDivElement>(null);
  callRef.current = call;
  handsFreeRef.current = handsFree;

  useEffect(() => {
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight, behavior: "smooth" });
  }, [bubbles, mic]);

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  useEffect(() => {
    if (ttsAvailable) window.speechSynthesis.onvoiceschanged = () => undefined; // warm the voice list
    return () => {
      recRef.current?.abort();
      if (ttsAvailable) window.speechSynthesis.cancel();
    };
  }, []);

  const live = !!call && !call.ended;

  const stopListening = () => {
    recRef.current?.abort();
    recRef.current = null;
  };

  const listen = useCallback(() => {
    if (!SpeechRecognitionImpl || !callRef.current || callRef.current.ended) {
      setMic("idle");
      return;
    }
    if (ttsAvailable) window.speechSynthesis.cancel();
    stopListening();
    const rec = new SpeechRecognitionImpl();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      let partial = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else partial += r[0].transcript;
      }
      setInterim(finalText + partial);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setError("Microphone access was blocked. Allow the microphone for this site, or type below.");
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        setError(`Speech recognition error: ${e.error}. You can type instead.`);
      }
    };
    rec.onend = () => {
      recRef.current = null;
      setInterim("");
      const said = finalText.trim();
      if (said) void sendRef.current(said);
      else setMic((m) => (m === "listening" ? "idle" : m));
    };
    recRef.current = rec;
    setMic("listening");
    try {
      rec.start();
    } catch {
      setMic("idle");
    }
  }, []);

  const speak = useCallback(
    (line: string, after?: () => void) => {
      const done = () => {
        if (after) after();
        else if (handsFreeRef.current && callRef.current && !callRef.current.ended) listen();
        else setMic("idle");
      };
      if (!ttsAvailable) {
        done();
        return;
      }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(line);
      const v = pickVoice();
      if (v) u.voice = v;
      u.rate = 1.04;
      u.onend = done;
      u.onerror = () => setMic("idle");
      setMic("speaking");
      window.speechSynthesis.speak(u);
    },
    [listen],
  );

  const endUi = useCallback((reason: string) => {
    stopListening();
    setMic("idle");
    setStartedAt(null);
    setBubbles((b) => [...b, { who: "system", text: reason }]);
  }, []);

  const send = useCallback(
    async (said: string) => {
      const c = callRef.current;
      if (!c || c.ended) return;
      stopListening();
      setBubbles((b) => [...b, { who: "caller", text: said }]);
      setMic("thinking");
      setError(null);
      try {
        const res = await api<{ reply: string; state: CallState }>(`/api/public/${slug}/agent/${c.sessionId}/turn`, { body: { text: said } });
        setCall(res.state);
        callRef.current = res.state;
        setBubbles((b) => [...b, { who: "agent", text: res.reply }]);
        if (res.state.ended) speak(res.reply, () => endUi("The receptionist ended the call."));
        else speak(res.reply);
      } catch (e) {
        setMic("idle");
        setError((e as ApiError).message);
      }
    },
    [speak, endUi, slug],
  );
  const sendRef = useRef(send);
  sendRef.current = send;

  const startCall = async () => {
    setError(null);
    setBubbles([]);
    try {
      const res = await api<{ sessionId: string; greeting: string; state: CallState }>(`/api/public/${slug}/agent`, { body: { channel: "phone", callerNumber } });
      setCall(res.state);
      callRef.current = res.state;
      setStartedAt(Date.now());
      setElapsed(0);
      setBubbles([{ who: "system", text: "Call connected" }, { who: "agent", text: res.greeting }]);
      speak(res.greeting);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const hangUp = async () => {
    const c = callRef.current;
    if (ttsAvailable) window.speechSynthesis.cancel();
    if (!c) return;
    try {
      const state = await api<CallState>(`/api/public/${slug}/agent/${c.sessionId}/end`, { method: "POST" });
      setCall(state);
    } catch {
      setCall({ ...c, ended: true });
    }
    endUi("You hung up.");
  };

  const micClick = () => {
    if (!live) return;
    if (mic === "listening") {
      recRef.current?.stop(); // finish now and send what we heard
      return;
    }
    if (mic === "thinking") return;
    listen(); // also interrupts the agent if it is speaking
  };

  const mm = String(Math.floor(elapsed / 60)).padStart(1, "0");
  const ss = String(elapsed % 60).padStart(2, "0");
  const micLabel = mic === "listening" ? "Listening… tap to send" : mic === "speaking" ? "Tap to interrupt" : mic === "thinking" ? "…" : "Tap to talk";

  if (bizError) return <main className="page"><div className="alert alert-error">{bizError}</div></main>;
  if (biz && !biz.features.phone) return <main className="page"><div className="alert alert-info">This business hasn't turned on the AI phone receptionist.</div></main>;
  return (
    <main className="page wide">
      <Link to={`/b/${slug}`} className="small">← {biz?.name ?? "Back"}</Link>
      <p className="hint" style={{ margin: "6px 0 12px" }}>Simulated phone call in your browser — no real phone line is connected.{biz && !biz.aiAvailable && " AI isn't connected on this server, so the receptionist can only take a message."}</p>
      <div className="phone-layout">
        <section className="card handset" aria-label="Phone">
          <div className="who">
            <small>{live ? `On call · ${mm}:${ss}` : call?.ended ? "Call ended" : "Ready to call"}</small>
            <b>{biz?.name ?? "…"}</b>
            <small>AI receptionist · browser phone simulator</small>
          </div>

          {!live && (
            <div className="field">
              <label htmlFor="cid" style={{ color: "#d9cfc5" }}>Your caller ID (sent like a real phone line would)</label>
              <input id="cid" className="input" value={callerNumber} onChange={(e) => setCallerNumber(e.target.value)} maxLength={20} />
            </div>
          )}

          <button className={`mic ${mic === "listening" ? "listening" : mic === "speaking" ? "speaking" : ""}`} onClick={micClick}
            disabled={!live || mic === "thinking" || !SpeechRecognitionImpl} aria-label={micLabel}>
            {mic === "thinking" ? "Thinking…" : mic === "listening" ? "Listening" : mic === "speaking" ? "Speaking" : "Talk"}
          </button>
          <div className="interim" aria-live="polite">{interim || (live ? micLabel : "")}</div>

          <div className="callbtns">
            {!live ? (
              <button className="btn btn-green btn-lg" onClick={() => void startCall()}>Call</button>
            ) : (
              <button className="btn btn-primary btn-lg" onClick={() => void hangUp()}>Hang up</button>
            )}
          </div>

          <label className="check">
            <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} />
            <span>Hands-free: listen automatically after the receptionist speaks</span>
          </label>
          {!SpeechRecognitionImpl && <p className="hint">This browser has no speech recognition — use Chrome or Edge for voice, or type below.</p>}
          {!ttsAvailable && <p className="hint">This browser can't speak replies aloud; they appear in the transcript.</p>}
          <p className="hint">Tip: use headphones so the mic doesn't hear the receptionist.</p>
        </section>

        <section className="card" style={{ display: "grid" }}>
          <div className="transcript" ref={transcriptRef} aria-live="polite" aria-label="Call transcript">
            {bubbles.length === 0 && <p className="faint" style={{ margin: "auto", textAlign: "center" }}>Press <b>Call</b> and talk like you would on the phone.<br />{biz?.features.ordering ? "Try: “Hi, can I get a large pepperoni and a Caesar salad?”" : biz?.features.booking ? "Try: “Do you have anything open Saturday morning?”" : "Try asking about hours or leaving a message."}</p>}
            {bubbles.map((b, i) => (
              <div key={i} className={`bubble ${b.who}`}>{b.text}</div>
            ))}
            {mic === "thinking" && <div className="typing">Receptionist is checking…</div>}
          </div>
          <form className="textline" style={{ padding: "0 16px 16px" }} onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() && live && mic !== "thinking") {
              void send(text.trim());
              setText("");
            }
          }}>
            <input className="input" placeholder={live ? "…or type what you'd say" : "Start a call first"} value={text} onChange={(e) => setText(e.target.value)} disabled={!live} maxLength={500} />
            <button className="btn btn-dark" disabled={!live || !text.trim() || mic === "thinking"}>Send</button>
          </form>
          {error && <div className="alert alert-error" role="alert" style={{ margin: "0 16px 16px" }}>{error}</div>}
        </section>

        <aside className="card panel captured" aria-label="What the receptionist has captured">
          <h3>Captured by the receptionist</h3>
          {!call || (!call.lines.length && !call.placedOrder) ? (
            !call?.bookings.length && !call?.messageTaken && (
              <p className="small faint">
                {biz?.features.ordering
                  ? "The order draft appears here as the receptionist records it. Prices come from the server."
                  : biz?.features.booking
                    ? "Bookings and messages appear here as the receptionist records them."
                    : "Messages for the team appear here as the receptionist takes them."}
              </p>
            )
          ) : (
            <>
              <div className="small"><span className="faint">Name:</span> <b>{call.customerName ?? "—"}</b></div>
              <div style={{ display: "grid", gap: 6 }}>
                {call.lines.map((l, i) => (
                  <div key={i} className="small" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span><b>{l.quantity}×</b> {l.label}{l.notes && <span style={{ color: "var(--amber)", display: "block" }}>“{l.notes}”</span>}</span>
                    <span className="tabular">{money(l.lineTotalCents)}</span>
                  </div>
                ))}
              </div>
              {call.problems.length > 0 && <div className="alert alert-warn small">{call.problems.join(" ")}</div>}
              {call.totalCents !== null && <div className="totals"><div className="grand"><span>Total with tax</span><span className="tabular">{money(call.totalCents)}</span></div></div>}
            </>
          )}
          {call?.lastQuote && !call.placedOrder && (
            <div className="small"><span className="faint">Quoted:</span> ready ~{call.lastQuote.readyClock} ({call.lastQuote.waitMin} min)</div>
          )}
          {call?.placedOrder ? (
            <div className="alert alert-info" style={{ display: "grid", gap: 6 }}>
              <b>Order #{call.placedOrder.number} placed</b>
              <span className="small">Ready around {call.placedOrder.readyClock}. It's now in the same kitchen queue as website orders.</span>
              <span className="small">
                <Link to={`/b/${slug}/order/${call.placedOrder.id}?t=${encodeURIComponent(call.placedOrder.token)}`} target="_blank">Customer tracking page</Link>
                {" · "}
                <Link to="/app/kitchen" target="_blank">Kitchen display</Link>
              </span>
            </div>
          ) : (
            call && biz?.features.ordering && <p className="tiny faint">Nothing is sent to the kitchen until the caller confirms the read-back.</p>
          )}
          {call?.bookings.map((bk) => (
            <div key={bk.id} className="alert alert-info small"><b>Booked:</b> {bk.service} · {bk.when}</div>
          ))}
          {call?.messageTaken && <div className="alert alert-info small">Message passed to the team — it's in their Inbox.</div>}
        </aside>
      </div>
    </main>
  );
}
