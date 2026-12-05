// Settings form for one tool, generated from its setup fields in the catalog.
import { useState, type FormEvent } from "react";
import { api } from "../api";
import { TOOL_BY_ID } from "../../shared/platform";
import type { ToolStatus } from "../../shared/platformTypes";
import { ErrorNote, Field, Note, useAction } from "./ui";

export function ToolConfigForm({ bid, status, onSaved, compact }: { bid: string; status: ToolStatus; onSaved: (s: ToolStatus) => void; compact?: boolean }) {
  const tool = TOOL_BY_ID.get(status.id)!;
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...status.config }));
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  if (!tool.setup.length) return <p className="muted small">This tool works without any settings.</p>;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {};
    for (const f of tool.setup) {
      const v = values[f.key];
      patch[f.key] = f.type === "number" ? (v === "" || v == null ? null : Number(v)) : v ?? (f.type === "boolean" ? false : null);
    }
    const res = await run(() => api<ToolStatus>(`/api/b/${bid}/tools/${tool.id}/config`, { method: "PUT", body: patch }));
    if (res) {
      setSaved(true);
      onSaved(res);
    }
  };
  return (
    <form className="stack" onSubmit={submit} onChange={() => setSaved(false)}>
      {tool.setupHelp && !compact && <p className="muted small">{tool.setupHelp}</p>}
      {tool.setup.map((f) => {
        const v = values[f.key];
        const set = (x: unknown) => setValues((cur) => ({ ...cur, [f.key]: x }));
        if (f.type === "boolean") {
          return (
            <label className="check" key={f.key}>
              <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />
              <span><b>{f.label}</b>{f.help && <span className="ui-help" style={{ display: "block" }}>{f.help}</span>}</span>
            </label>
          );
        }
        return (
          <Field key={f.key} label={f.label} help={f.help} required={f.required}>
            {f.type === "textarea" ? (
              <textarea className="in" value={String(v ?? "")} onChange={(e) => set(e.target.value)} rows={f.key === "faq" ? 5 : 3} />
            ) : f.type === "select" ? (
              <select className="in" value={String(v ?? "")} onChange={(e) => set(e.target.value)}>
                <option value="">Choose…</option>
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input className="in" type={f.type === "number" ? "number" : "text"} min={f.min} max={f.max} step="any" value={v == null ? "" : String(v)} onChange={(e) => set(e.target.value)} />
            )}
          </Field>
        );
      })}
      <ErrorNote error={error} />
      {status.issues.length > 0 && !saved && <Note tone="warn">{status.issues.join(" ")}</Note>}
      <div className="row">
        <button className="b b-primary" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
        {saved && <span className="small" style={{ color: "var(--c-green)" }}>Saved</span>}
      </div>
    </form>
  );
}
