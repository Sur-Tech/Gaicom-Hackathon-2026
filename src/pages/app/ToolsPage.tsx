// The AI tool library ("marketplace"): search, filter, details, turn on/off, configure.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { ToolConfigForm } from "../../components/ToolConfigForm";
import { Badge, ErrorNote, Icon, Modal, Note, PageHeader, useAction } from "../../components/ui";
import { REQUIREMENT_LABEL, TOOL_BY_ID, TOOL_CATEGORIES, type ToolDef } from "../../../shared/platform";
import type { ToolState, ToolStatus } from "../../../shared/platformTypes";

const STATE: Record<ToolState, { label: string; tone: "green" | "amber" | "gray" | "blue" | "violet" }> = {
  active: { label: "Active", tone: "green" },
  needs_setup: { label: "Requires setup", tone: "amber" },
  available: { label: "Available", tone: "blue" },
  coming_soon: { label: "Coming soon", tone: "gray" },
  integration: { label: "Needs integration", tone: "violet" },
};

type Filter = "all" | "mine" | "available" | "soon";

export default function ToolsPage() {
  const { business, tools, can, reload, aiAvailable } = useBiz();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return tools
      .map((s) => ({ s, t: TOOL_BY_ID.get(s.id)! }))
      .filter(({ s }) => showAll || s.relevant || s.enabled)
      .filter(({ t }) => cat === "all" || t.category === cat)
      .filter(({ s }) =>
        filter === "all" ? true : filter === "mine" ? s.enabled : filter === "available" ? s.state === "available" : s.state === "coming_soon" || s.state === "integration",
      )
      .filter(({ t }) => !needle || `${t.name} ${t.summary} ${t.problem}`.toLowerCase().includes(needle));
  }, [tools, q, cat, filter, showAll]);

  const selected = open ? tools.find((t) => t.id === open) : null;

  return (
    <>
      <PageHeader title="AI Tools" icon="Grid3x3" subtitle={`Turn on what ${business.name} needs. Turning a tool off keeps its data.`} />
      <div className="row">
        <div className="grow" style={{ minWidth: 220, position: "relative" }}>
          <label className="sr-only" htmlFor="tool-search">Search tools</label>
          <input id="tool-search" className="in" placeholder="Search tools…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="in" style={{ width: "auto" }} value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="all">All categories</option>
          {TOOL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </div>
      <div className="row between">
        <div className="chips" role="group" aria-label="Filter">
          {([["all", "All"], ["mine", "My tools"], ["available", "Available"]] as [Filter, string][]).map(([k, l]) => (
            <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <label className="check small"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show tools for other industries</label>
      </div>
      <Note tone="info">Always built in, nothing to turn on: Amicable itself (voice and chat, “Hey Amicable”), emailing and calling people for you, opening any page, remembering your preferences, and your staff & supplier contacts. The tools below are the extra capabilities you choose.</Note>
      {!aiAvailable && <Note tone="warn">AI isn't connected on this server yet, so tools marked “Uses AI” will show a notice instead of results.</Note>}

      <div className="tool-grid">
        {rows.map(({ s, t }) => (
          <div key={t.id} className={`tool-card${s.state === "coming_soon" || s.state === "integration" ? " dim" : ""}`}>
            <div className="top">
              <span className="ic"><Icon name={t.icon} /></span>
              <div className="grow">
                <h3>{t.name}</h3>
                <Badge tone={STATE[s.state].tone}>{STATE[s.state].label}</Badge>
              </div>
            </div>
            <p>{t.summary}</p>
            <div className="foot">
              <button className="b b-sm" onClick={() => setOpen(t.id)}>Details</button>
              {s.enabled && t.route && t.route !== "/app" && <Link className="b b-sm b-ghost" to={t.route}>Open</Link>}
              {t.requires.includes("ai") && <span className="tiny faint" style={{ marginLeft: "auto" }}>Uses AI</span>}
            </div>
          </div>
        ))}
      </div>
      {!rows.length && <p className="muted">No tools match.</p>}

      {selected && <ToolDetail status={selected} tool={TOOL_BY_ID.get(selected.id)!} canManage={can("manager")} onClose={() => setOpen(null)} onChanged={reload} bid={business.id} />}
    </>
  );
}

function ToolDetail({ status, tool, canManage, onClose, onChanged, bid }: { status: ToolStatus; tool: ToolDef; canManage: boolean; onClose: () => void; onChanged: () => Promise<void>; bid: string }) {
  const { busy, error, run } = useAction();
  const toggle = async (on: boolean) => {
    const ok = await run(() => api(`/api/b/${bid}/tools/${tool.id}/${on ? "enable" : "disable"}`, { method: "POST" }));
    if (ok !== undefined) await onChanged();
  };
  const unavailable = tool.availability !== "built";
  return (
    <Modal title={tool.name} onClose={onClose} wide>
      <div className="row">
        <Badge tone={STATE[status.state].tone}>{STATE[status.state].label}</Badge>
        <span className="small muted">{TOOL_CATEGORIES.find((c) => c.id === tool.category)?.label}</span>
      </div>
      <p>{tool.summary}</p>
      <div className="grid-2">
        <div className="stack-sm"><b className="small">The problem it solves</b><p className="small muted">{tool.problem}</p></div>
        <div className="stack-sm"><b className="small">Example</b><p className="small muted">{tool.example}</p></div>
      </div>
      {tool.requires.length > 0 && (
        <div className="stack-sm">
          <b className="small">Requirements</b>
          <ul className="req-list">{tool.requires.map((r) => <li key={r}><Icon name={r === "ai" ? "Sparkles" : "Lock"} size={14} /> {REQUIREMENT_LABEL[r]}</li>)}</ul>
        </div>
      )}
      {unavailable && (
        <Note tone="info">
          {tool.availability === "coming_soon"
            ? "This tool isn't built yet, so it can't be turned on. It's listed so you know it's planned."
            : "This needs a paid third-party connection that isn't set up on this platform yet. It can't be turned on until that integration exists."}
        </Note>
      )}
      {status.issues.length > 0 && <Note tone="warn">{status.issues.join(" ")}</Note>}
      <ErrorNote error={error} />
      {!unavailable && canManage && (
        <div className="row">
          {status.enabled ? (
            <button className="b b-danger" disabled={busy} onClick={() => toggle(false)}>Turn off (keeps data)</button>
          ) : (
            <button className="b b-primary" disabled={busy} onClick={() => toggle(true)}>Turn on</button>
          )}
          {status.enabled && tool.route && tool.route !== "/app" && <Link className="b" to={tool.route} onClick={onClose}>Open tool</Link>}
        </div>
      )}
      {!canManage && !unavailable && <p className="small muted">Ask an owner or manager to change tools.</p>}
      {status.enabled && tool.setup.length > 0 && canManage && (
        <div className="stack-sm" style={{ borderTop: "1px solid var(--c-line)", paddingTop: 14 }}>
          <b>Settings</b>
          <ToolConfigForm bid={bid} status={status} onSaved={() => onChanged()} />
        </div>
      )}
    </Modal>
  );
}
