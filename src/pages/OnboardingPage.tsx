// Guided setup: business info (new businesses) → industry → tools → setup → done.
// Every step after the first can be skipped and revisited later.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { rememberBusiness, useSession } from "../session";
import { ErrorNote, Field, Icon, Note, Spinner, useAction } from "../components/ui";
import { ToolConfigForm } from "../components/ToolConfigForm";
import { BrandRow } from "./AuthPages";
import { BUSINESS_CATEGORIES, REQUIREMENT_LABEL, TIMEZONES, TOOL_BY_ID, TOOL_CATEGORIES, recommendedTools, toolsForCategories } from "../../shared/platform";
import type { BusinessProfile, ToolStatus } from "../../shared/platformTypes";

type Step = "info" | "categories" | "tools" | "setup";
const ORDER: Step[] = ["info", "categories", "tools", "setup"];
const LABEL: Record<Step, string> = { info: "Business", categories: "Industry", tools: "Tools", setup: "Setup" };

export default function OnboardingPage() {
  const { bid } = useParams();
  const navigate = useNavigate();
  const { refresh } = useSession();
  const [business, setBusiness] = useState<BusinessProfile | null>(null);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [step, setStep] = useState<Step>(bid === "new" ? "info" : "categories");
  const [cats, setCats] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [tz, setTz] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [loadMenu, setLoadMenu] = useState(true);
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (!bid || bid === "new") return;
    api<{ business: BusinessProfile; tools: ToolStatus[] }>(`/api/b/${bid}`).then((r) => {
      setBusiness(r.business);
      setTools(r.tools);
      setCats(r.business.categories);
      const enabled = r.tools.filter((t) => t.enabled).map((t) => t.id);
      setChosen(enabled.length ? enabled : recommendedTools(r.business.categories));
      setStep(r.business.onboarding === "setup" ? "setup" : r.business.onboarding === "tools" ? "tools" : "categories");
    }).catch(() => navigate("/app"));
  }, [bid, navigate]);

  const offered = useMemo(() => toolsForCategories(cats), [cats]);
  const visibleSteps = bid === "new" || step === "info" ? ORDER : ORDER.slice(1);
  const pct = ((visibleSteps.indexOf(step) + 1) / (visibleSteps.length + 1)) * 100;

  const createBusiness = async (e: FormEvent) => {
    e.preventDefault();
    const b = await run(() => api<BusinessProfile>("/api/businesses", { body: { name, timezone: TIMEZONES.includes(tz) ? tz : "America/New_York" } }));
    if (!b) return;
    await rememberBusiness(b.id);
    await refresh();
    navigate(`/onboarding/${b.id}`, { replace: true });
  };

  const saveCategories = async () => {
    const r = await run(() => api<{ business: BusinessProfile; tools: ToolStatus[] }>(`/api/b/${business!.id}/onboarding`, { body: { step: "tools", categories: cats } }));
    if (!r) return;
    setBusiness(r.business);
    setTools(r.tools);
    if (!tools.some((t) => t.enabled)) setChosen(recommendedTools(cats));
    setStep("tools");
  };

  const saveTools = async () => {
    const r = await run(async () => {
      const res = await api<{ business: BusinessProfile; tools: ToolStatus[] }>(`/api/b/${business!.id}/onboarding`, { body: { step: "setup", toolIds: chosen } });
      if (loadMenu && chosen.includes("menu")) await api(`/api/b/${business!.id}/menu/template`, { body: {} }).catch(() => undefined);
      return api<{ business: BusinessProfile; tools: ToolStatus[] }>(`/api/b/${business!.id}`).then((x) => ({ ...res, tools: x.tools }));
    });
    if (!r) return;
    setTools(r.tools);
    setStep("setup");
  };

  const finish = async () => {
    const r = await run(() => api(`/api/b/${business!.id}/onboarding`, { body: { step: "done" } }));
    if (r === undefined) return;
    await rememberBusiness(business!.id);
    await refresh();
    navigate("/app");
  };

  if (bid !== "new" && !business) return <div className="auth-wrap"><Spinner /></div>;

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const needsSetup = tools.filter((t) => t.enabled && TOOL_BY_ID.get(t.id)!.setup.length > 0);

  return (
    <div className="auth-wrap" style={{ alignItems: "start" }}>
      <div className="auth-card wide" style={{ width: "min(980px, 100%)" }}>
        <div className="row between">
          <BrandRow />
          {business && <span className="small muted">{business.name}</span>}
        </div>
        <div className="stack-sm">
          <div className="steps-label">{visibleSteps.map((s) => <span key={s} style={{ color: s === step ? "var(--c-olive)" : undefined }}>{LABEL[s]}</span>)}<span>Done</span></div>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct}%` }} /></div>
        </div>
        <ErrorNote error={error} />

        {step === "info" && (
          <form className="stack" onSubmit={createBusiness}>
            <div><h1>Add a business</h1><p className="muted small">Each business gets its own separate workspace, customers, documents and tools.</p></div>
            <div className="form-grid">
              <Field label="Business name" required><input className="in" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Time zone">
                <select className="in" value={TIMEZONES.includes(tz) ? tz : "America/New_York"} onChange={(e) => setTz(e.target.value)}>
                  {TIMEZONES.map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
            </div>
            <div className="row end"><button className="b b-primary b-lg" disabled={busy || !name.trim()}>Continue</button></div>
          </form>
        )}

        {step === "categories" && (
          <div className="stack">
            <div><h1>What kind of business is it?</h1><p className="muted small">Pick one or more. We'll recommend tools that fit.</p></div>
            <div className="pick-grid">
              {BUSINESS_CATEGORIES.map((c) => (
                <button key={c.id} type="button" className="pick" aria-pressed={cats.includes(c.id)} onClick={() => setCats(toggle(cats, c.id))}>
                  {cats.includes(c.id) && <Icon name="Check" className="tick" />}
                  <span className="ic"><Icon name={c.icon} /></span>
                  <b>{c.label}</b>
                  <span>{c.description}</span>
                </button>
              ))}
            </div>
            <div className="row end"><button className="b b-primary b-lg" disabled={busy || !cats.length} onClick={saveCategories}>Continue</button></div>
          </div>
        )}

        {step === "tools" && (
          <div className="stack">
            <div>
              <h1>Choose your AI tools</h1>
              <p className="muted small">We pre-selected the ones most {BUSINESS_CATEGORIES.filter((c) => cats.includes(c.id)).map((c) => c.label.toLowerCase()).join(" and ")} businesses use. You can change this anytime in AI Tools.</p>
            </div>
            {TOOL_CATEGORIES.map((tc) => {
              const list = offered.filter((t) => t.category === tc.id);
              if (!list.length) return null;
              return (
                <div key={tc.id} className="stack-sm">
                  <h2 className="small" style={{ textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--c-ink-3)" }}>{tc.label}</h2>
                  <div className="pick-grid">
                    {list.map((t) => {
                      const built = t.availability === "built";
                      return (
                        <button key={t.id} type="button" className="pick" disabled={!built} aria-pressed={built && chosen.includes(t.id)} onClick={() => setChosen(toggle(chosen, t.id))}>
                          {built && chosen.includes(t.id) && <Icon name="Check" className="tick" />}
                          <span className="ic"><Icon name={t.icon} /></span>
                          <b>{t.name}</b>
                          <span>{t.summary}</span>
                          {!built && <span className="badge badge-gray" style={{ justifySelf: "start" }}>{t.availability === "coming_soon" ? "Coming soon" : "Needs integration"}</span>}
                          {built && t.requires.includes("ai") && <span className="tiny faint">Uses AI</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {chosen.includes("menu") && (
              <label className="check"><input type="checkbox" checked={loadMenu} onChange={(e) => setLoadMenu(e.target.checked)} /> <span>Start my menu from the pizzeria template (you can edit names, prices and availability)</span></label>
            )}
            <div className="row between">
              <button className="b b-ghost" onClick={() => setStep("categories")}>Back</button>
              <button className="b b-primary b-lg" disabled={busy} onClick={saveTools}>{chosen.length ? `Turn on ${chosen.length} tools` : "Skip for now"}</button>
            </div>
          </div>
        )}

        {step === "setup" && business && (
          <div className="stack">
            <div><h1>Quick setup</h1><p className="muted small">A few details help the AI answer like your own staff. Everything here is optional — skip and finish later in AI Tools.</p></div>
            {needsSetup.length === 0 && <Note tone="ok">Nothing else to set up. You're ready.</Note>}
            {needsSetup.map((t) => {
              const def = TOOL_BY_ID.get(t.id)!;
              return (
                <details key={t.id} className="ui-card" open={needsSetup.length <= 3}>
                  <summary className="ui-card-head" style={{ cursor: "pointer" }}>
                    <h2><Icon name={def.icon} /> {def.name}</h2>
                    {t.state === "needs_setup" ? <span className="badge badge-amber">Needs setup</span> : <span className="badge badge-green">Ready</span>}
                  </summary>
                  <div className="ui-card-body">
                    {def.requires.filter((r) => r !== "ai").map((r) => <p key={r} className="tiny faint">{REQUIREMENT_LABEL[r]}</p>)}
                    <ToolConfigForm bid={business.id} status={t} compact onSaved={(s) => setTools((cur) => cur.map((x) => (x.id === s.id ? s : x)))} />
                  </div>
                </details>
              );
            })}
            <div className="row between">
              <button className="b b-ghost" onClick={() => setStep("tools")}>Back</button>
              <button className="b b-primary b-lg" disabled={busy} onClick={finish}>Go to my dashboard</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
