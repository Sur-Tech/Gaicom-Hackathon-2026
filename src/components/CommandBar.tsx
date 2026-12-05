// Ctrl+K (⌘K on a Mac) on every page: type or speak anything ("email the dairy", "show
// tonight's crowd") and Amicable does it in its panel.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Mic, Sparkles } from "lucide-react";
import { ASK_EVENT, LISTEN_EVENT } from "./AmicableVoice";

const EXAMPLES = ["How's today going?", "Show tonight's crowd", "Email the dairy to reorder mozzarella", "Show me the kitchen", "Remind me to call the landlord tomorrow at 10"];

export function CommandBar() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (open) { setText(""); setTimeout(() => input.current?.focus(), 0); } }, [open]);

  if (!open) return null;
  const ask = (t: string) => {
    if (!t.trim()) return;
    setOpen(false);
    window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: t.trim() }));
  };
  const submit = (e: FormEvent) => { e.preventDefault(); ask(text); };
  return (
    <div className="cmdk-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="cmdk" role="dialog" aria-label="Ask Amicable">
        <form className="cmdk-row" onSubmit={submit}>
          <Sparkles size={17} aria-hidden="true" />
          <label className="sr-only" htmlFor="cmdk-in">Ask Amicable</label>
          <input id="cmdk-in" ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask or tell Amicable anything…" maxLength={4000} autoComplete="off" />
          <button type="button" className="icon-btn" aria-label="Speak instead" title="Speak instead" onClick={() => { setOpen(false); window.dispatchEvent(new Event(LISTEN_EVENT)); }}>
            <Mic size={16} />
          </button>
        </form>
        {!text && (
          <div className="cmdk-hints">
            {EXAMPLES.map((x) => <button key={x} type="button" onClick={() => ask(x)}>{x}</button>)}
          </div>
        )}
        <div className="cmdk-foot"><kbd className="k">Enter</kbd> to ask · <kbd className="k">Esc</kbd> to close</div>
      </div>
    </div>
  );
}
