import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Brain } from "lucide-react";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Icon, PageHeader } from "../../components/ui";
import { MicButton, SpeakerToggle, VoiceStatus } from "../../components/Voice";
import { useVoiceChat } from "../../voice";
import { MemoryPanel, type MemoryView } from "../../components/MemoryPanel";
import { SmartChips } from "../../components/SmartChips";
import { keepPersonal, loadPersonal } from "../../personal";

interface Action { kind: string; label: string; link: string; undo?: { kind: string; id: string; available?: boolean }; undone?: boolean }
interface Turn { role: "me" | "ai" | "error"; text: string; actions?: Action[] }

const KEY = (bid: string) => `stormdesk.assistant.${bid}`;

export default function AssistantPage() {
  const { b, business, on, aiAvailable } = useBiz();
  const [turns, setTurns] = useState<Turn[]>(() => JSON.parse(sessionStorage.getItem(KEY(business.id)) ?? "null")?.turns ?? []);
  const [sessionId, setSessionId] = useState<string | null>(() => JSON.parse(sessionStorage.getItem(KEY(business.id)) ?? "null")?.sessionId ?? null);
  // The server's signed snapshot of this conversation, sent back each time so any server instance can continue it.
  const [carry, setCarry] = useState<string | null>(() => JSON.parse(sessionStorage.getItem(KEY(business.id)) ?? "null")?.carry ?? null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  const [showMem, setShowMem] = useState(() => params.get("memory") === "1" || localStorage.getItem("amicable.memoryPanel") !== "off");
  const [mem, setMem] = useState<MemoryView | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [learned, setLearned] = useState<string | null>(null);
  const memRef = useRef<MemoryView | null>(null);
  memRef.current = mem;

  const loadMemory = useCallback(async (announce: boolean) => {
    try {
      const next = await api<MemoryView>(b("/memory"));
      const before = new Set(memRef.current?.memories.map((m) => m.id) ?? []);
      const added = memRef.current ? next.memories.filter((m) => !before.has(m.id)) : [];
      setMem(next);
      if (announce && added.length) {
        setFresh(new Set(added.map((m) => m.id)));
        setLearned(added[0].text);
      }
    } catch {
      /* the panel shows its own errors when used; a missed refresh is harmless */
    }
  }, [b]);
  useEffect(() => { void loadMemory(false); }, [loadMemory]);
  useEffect(() => {
    if (!learned) return;
    const t = setTimeout(() => setLearned(null), 6000);
    return () => clearTimeout(t);
  }, [learned]);
  const toggleMem = () => setShowMem((v) => { localStorage.setItem("amicable.memoryPanel", v ? "off" : "on"); return !v; });

  useEffect(() => {
    try { sessionStorage.setItem(KEY(business.id), JSON.stringify({ turns: turns.slice(-40), sessionId, carry })); } catch { /* storage full */ }
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, sessionId, carry, business.id]);

  const suggestions = [
    "What needs my attention today?",
    on("tasks") && "Remind me to call our supplier tomorrow at 10am",
    on("invoices") && "Make a quote for 2 hours of consulting at $95/hour",
    on("doc_generator") && "Draft a simple service agreement for a new client",
    on("appointments") && "What's on the calendar this week?",
    on("documents") && "Do we have any documents expiring soon?",
    on("insights") && "What were our busiest days recently?",
    "Which tools should I turn on next?",
  ].filter(Boolean) as string[];

  const nav = useNavigate();
  const [chipKey, setChipKey] = useState(0);
  const undo = async (turn: number, j: number, a: Action) => {
    if (!a.undo || a.undone) return;
    try {
      const r = await api<{ said: string }>(b("/amicable/undo"), { body: a.undo });
      setTurns((t) => [...t.map((x, i) => (i === turn ? { ...x, actions: x.actions?.map((y, k) => (k === j ? { ...y, undone: true } : y)) } : x)), { role: "ai", text: `Undone. ${r.said}` }]);
    } catch (e) {
      setTurns((t) => [...t, { role: "error", text: (e as Error).message }]);
    }
  };
  // "Ctrl+K → email the dairy" lands here with ?ask=...
  const asked = params.get("ask");
  const send = async (msg: string) => {
    if (!msg.trim() || busy) return;
    setTurns((t) => [...t, { role: "me", text: msg }]);
    setText("");
    setBusy(true);
    try {
      const r = await api<{ sessionId: string; reply: string; actions: Action[]; carry?: string; personal?: unknown }>(b("/assistant"), { body: { sessionId, text: msg, mode: "text", carry, personal: loadPersonal(business.id) } });
      setSessionId(r.sessionId);
      if (r.carry) setCarry(r.carry);
      keepPersonal(business.id, r.personal);
      setTurns((t) => [...t, { role: "ai", text: r.reply, actions: r.actions }]);
      voice.replied(r.reply);
      // "Show me the kitchen": go there now (after a moment, so the reply can be read or heard).
      const go = r.actions.find((x) => x.kind === "navigate");
      if (go) setTimeout(() => nav(go.link), voice.voiceReplies ? 2500 : 900);
      // Learning happens in the background after the reply; look for new notes a little later.
      void loadMemory(true);
      setTimeout(() => void loadMemory(true), 3000);
      setTimeout(() => void loadMemory(true), 8000);
    } catch (e) {
      setTurns((t) => [...t, { role: "error", text: (e as Error).message }]);
    } finally {
      setBusy(false);
      setChipKey((k) => k + 1);
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  const askedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!asked || askedRef.current === asked || !aiAvailable) return;
    askedRef.current = asked;
    nav("/app/assistant", { replace: true });
    void sendRef.current(asked);
  }, [asked, aiAvailable, nav]);
  const voice = useVoiceChat((said) => void sendRef.current(said));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };

  return (
    <>
      <PageHeader
        title="Amicable"
        icon="Bot"
        subtitle={`Your right-hand at ${business.name}. Talk or type: it knows your business, works every page you've turned on, and only reports what it actually did.`}
        actions={
          <>
            <SpeakerToggle voice={voice} />
            <button className={`b mem-toggle${showMem ? " on" : ""}`} onClick={toggleMem} aria-pressed={showMem}>
              <Brain size={16} aria-hidden="true" /> Memory{mem ? ` (${mem.memories.length})` : ""}
            </button>
            {!!turns.length && <button className="b" onClick={() => { voice.stopSpeaking(); setTurns([]); setSessionId(null); }}>New conversation</button>}
          </>
        }
      />
      <AiOffNote available={aiAvailable} />
      <div className={`asst-wrap${showMem ? " with-mem" : ""}`}>
      <div className="chat">
        <div className="chat-log" ref={logRef} aria-live="polite">
          {!turns.length && (
            <div className="stack" style={{ padding: 8 }}>
              <p className="muted">Ask a question or tell it what to do. For example:</p>
              <div className="suggest">
                {suggestions.map((s) => <button key={s} className="chip" onClick={() => send(s)} disabled={busy || !aiAvailable}>{s}</button>)}
              </div>
            </div>
          )}
          {turns.map((t, i) =>
            t.role === "me" ? (
              <div key={i} className="msg me">{t.text}</div>
            ) : t.role === "error" ? (
              <div key={i} className="msg ai" style={{ background: "var(--c-red-soft)", color: "var(--c-red)" }}>{t.text}</div>
            ) : (
              <div key={i} className="msg ai">
                <Markdown text={t.text} />
                {!!t.actions?.length && (
                  <div className="chat-actions">
                    {t.actions.map((a, j) => (
                      <span key={j} className="row" style={{ gap: 4 }}>
                        <Link className={`b b-sm${a.undone ? " undone" : ""}`} to={a.link}><Icon name="Check" size={14} /> {a.label}</Link>
                        {a.undo && !a.undone && <button type="button" className="b b-sm b-ghost" onClick={() => void undo(i, j, a)}><Icon name="Undo2" size={14} /> Undo</button>}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ),
          )}
          {busy && <div className="msg ai muted">Working on it…</div>}
        </div>
        {learned && (
          <button className="mem-learned" onClick={() => { if (!showMem) toggleMem(); }} aria-live="polite">
            <Brain size={14} aria-hidden="true" /> <b>Learned:</b> {learned}
          </button>
        )}
        <VoiceStatus voice={voice} />
        {aiAvailable && <SmartChips onPick={(p) => void send(p)} refreshKey={chipKey} disabled={busy} />}
        <form className="chat-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="ask">Message</label>
          <textarea
            id="ask" className="in" rows={1} placeholder={aiAvailable ? (voice.canListen ? "Ask anything, or tap the mic and say it…" : "Ask anything about your business…") : "AI isn't connected on this server"} value={text} disabled={!aiAvailable}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
          />
          <MicButton voice={voice} disabled={busy || !aiAvailable} />
          <button className="b b-primary" disabled={busy || !text.trim() || !aiAvailable} aria-label="Send"><Icon name="Send" size={16} /></button>
        </form>
      </div>
      {showMem && <MemoryPanel view={mem} setView={setMem} fresh={fresh} onClose={toggleMem} />}
      </div>
      <p className="tiny faint">AI can make mistakes. Drafts and summaries are for your review; nothing is sent to customers automatically. Not legal, tax or accounting advice.</p>
    </>
  );
}
