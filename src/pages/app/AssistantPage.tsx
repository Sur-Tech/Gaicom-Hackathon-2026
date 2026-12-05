import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Icon, PageHeader } from "../../components/ui";
import { MicButton, SpeakerToggle, VoiceStatus } from "../../components/Voice";
import { useVoiceChat } from "../../voice";

interface Action { kind: string; label: string; link: string }
interface Turn { role: "me" | "ai" | "error"; text: string; actions?: Action[] }

const KEY = (bid: string) => `stormdesk.assistant.${bid}`;

export default function AssistantPage() {
  const { b, business, on, aiAvailable } = useBiz();
  const [turns, setTurns] = useState<Turn[]>(() => JSON.parse(sessionStorage.getItem(KEY(business.id)) ?? "null")?.turns ?? []);
  const [sessionId, setSessionId] = useState<string | null>(() => JSON.parse(sessionStorage.getItem(KEY(business.id)) ?? "null")?.sessionId ?? null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sessionStorage.setItem(KEY(business.id), JSON.stringify({ turns: turns.slice(-40), sessionId }));
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, sessionId, business.id]);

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

  const send = async (msg: string) => {
    if (!msg.trim() || busy) return;
    setTurns((t) => [...t, { role: "me", text: msg }]);
    setText("");
    setBusy(true);
    try {
      const r = await api<{ sessionId: string; reply: string; actions: Action[] }>(b("/assistant"), { body: { sessionId, text: msg } });
      setSessionId(r.sessionId);
      setTurns((t) => [...t, { role: "ai", text: r.reply, actions: r.actions }]);
      voice.replied(r.reply);
    } catch (e) {
      setTurns((t) => [...t, { role: "error", text: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;
  const voice = useVoiceChat((said) => void sendRef.current(said));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };

  return (
    <>
      <PageHeader
        title="AI Assistant"
        icon="Bot"
        subtitle={`Knows ${business.name}'s profile and works with the tools you've turned on. It only reports what it actually did.`}
        actions={
          <>
            <SpeakerToggle voice={voice} />
            {!!turns.length && <button className="b" onClick={() => { voice.stopSpeaking(); setTurns([]); setSessionId(null); }}>New conversation</button>}
          </>
        }
      />
      <AiOffNote available={aiAvailable} />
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
                    {t.actions.map((a, j) => <Link key={j} className="b b-sm" to={a.link}><Icon name="Check" size={14} /> {a.label}</Link>)}
                  </div>
                )}
              </div>
            ),
          )}
          {busy && <div className="msg ai muted">Working on it…</div>}
        </div>
        <VoiceStatus voice={voice} />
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
      <p className="tiny faint">AI can make mistakes. Drafts and summaries are for your review; nothing is sent to customers automatically. Not legal, tax or accounting advice.</p>
    </>
  );
}
