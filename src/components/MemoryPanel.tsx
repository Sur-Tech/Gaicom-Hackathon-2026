// "What Amicable remembers": the notes the assistant keeps about the signed-in person at this
// business. Everything it learned can be seen, deleted, added to, or switched off here.
import { useState, type FormEvent } from "react";
import { Brain, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import { useBiz } from "../session";
import { ErrorNote, Spinner, useAction } from "./ui";
import "../styles/memory.css";

export interface MemoryNote { id: string; kind: "preference" | "fact" | "style"; text: string; source: "learned" | "told"; createdAt: number }
export interface MemoryView { learning: boolean; memories: MemoryNote[] }

const KIND: Record<MemoryNote["kind"], string> = { preference: "Preference", fact: "Fact", style: "Style" };

export function MemoryPanel({ view, setView, fresh, onClose }: { view: MemoryView | null; setView: (v: MemoryView) => void; fresh: Set<string>; onClose?: () => void }) {
  const { b } = useBiz();
  const act = useAction();
  const [text, setText] = useState("");

  const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const r = await act.run(() => api<MemoryView>(b(path), init));
    if (r) setView(r);
    return r;
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (text.trim().length < 3) return;
    if (await call("/memory", { body: { text: text.trim(), kind: "fact" } })) setText("");
  };
  const clearAll = () => {
    if (confirm("Forget everything Amicable has learned about you here? This can't be undone.")) void call("/memory", { method: "DELETE" });
  };

  return (
    <aside className="mem" aria-label="What Amicable remembers">
      <div className="mem-head">
        <span className={`mem-orb${view?.learning ? " on" : ""}`} aria-hidden="true"><Brain size={16} /></span>
        <div className="mem-title">
          <b>What I remember</b>
          <span>{view ? `${view.memories.length} note${view.memories.length === 1 ? "" : "s"} · only you can see these` : "Loading…"}</span>
        </div>
        {onClose && <button className="icon-btn" onClick={onClose} aria-label="Close memory"><X size={16} /></button>}
      </div>

      {view && (
        <label className="mem-switch">
          <input type="checkbox" role="switch" checked={view.learning} disabled={act.busy} onChange={(e) => void call("/memory/settings", { method: "PUT", body: { learning: e.target.checked } })} />
          <span className="mem-track" aria-hidden="true"><i /></span>
          <span>{view.learning ? "Learning from our chats" : "Learning is off"}</span>
        </label>
      )}

      <ErrorNote error={act.error} />
      {!view ? <Spinner /> : !view.memories.length ? (
        <p className="mem-empty">Nothing yet. As we talk, I'll quietly pick up how you like things done (your routines, your suppliers, how you write) and use it next time. You can also tell me "remember that…".</p>
      ) : (
        <ul className="mem-list">
          {view.memories.map((m) => (
            <li key={m.id} className={fresh.has(m.id) ? "fresh" : ""}>
              <div>
                <p>{m.text}</p>
                <span className="mem-meta">{KIND[m.kind]} · {m.source === "told" ? "you told me" : "learned"}</span>
              </div>
              <button className="icon-btn" disabled={act.busy} onClick={() => void call(`/memory/${m.id}`, { method: "DELETE" })} aria-label={`Forget: ${m.text}`}><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
      )}

      <form className="mem-add" onSubmit={add}>
        <label className="sr-only" htmlFor="mem-new">Add something to remember</label>
        <input id="mem-new" className="in" maxLength={200} placeholder="Add something to remember…" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="b b-sm" disabled={act.busy || text.trim().length < 3} aria-label="Save note"><Plus size={15} /></button>
      </form>
      {!!view?.memories.length && <button className="mem-clear" onClick={clearAll} disabled={act.busy}>Forget everything</button>}
      <p className="mem-foot">Passwords, card and ID numbers are never stored.</p>
    </aside>
  );
}
