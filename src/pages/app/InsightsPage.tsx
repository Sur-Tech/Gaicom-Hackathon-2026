// Business analytics from recorded orders, appointments and paid invoices only.
import { useState } from "react";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Card, Empty, ErrorNote, Icon, Note, PageHeader, Spinner, money, useAction, useLoad } from "../../components/ui";
import type { Insights } from "../../../shared/platformTypes";

function hourLabel(h: number) {
  return h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`;
}

export default function InsightsPage() {
  const { b, aiAvailable } = useBiz();
  const [days, setDays] = useState(30);
  const { data, error } = useLoad<Insights>(b(`/insights?days=${days}`));
  const [advice, setAdvice] = useState<string | null>(null);
  const act = useAction();
  const getAdvice = async () => {
    const r = await act.run(() => api<{ text: string | null; reason?: string }>(b("/insights/advice"), { method: "POST" }));
    if (r) setAdvice(r.text ?? r.reason ?? null);
  };
  return (
    <>
      <PageHeader
        title="Analytics"
        icon="BarChart3"
        subtitle="Patterns from your own recorded activity. If there's no data, nothing is estimated or made up."
        actions={
          <div className="chips" role="group" aria-label="Range">
            {[7, 30, 90].map((d) => <button key={d} className="chip" aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>)}
          </div>
        }
      />
      <ErrorNote error={error} />
      {!data ? <Spinner /> : !data.hasData ? (
        <Card><Empty icon="BarChart3" title="Not enough activity yet">Insights appear once orders, appointments or paid invoices are recorded.</Empty></Card>
      ) : (
        <>
          <div className="stat-row">{data.totals.map((t) => <div key={t.label} className="stat"><b>{t.value}</b><span>{t.label}</span></div>)}</div>
          <p className="tiny faint">Based on: {data.sources.join(", ")}.</p>
          <div className="grid-2">
            <Card title="Activity by day">
              <div className="vbars" role="img" aria-label="Daily activity">
                {data.daily.map((d) => {
                  const max = Math.max(1, ...data.daily.map((x) => x.count));
                  return <div key={d.date} style={{ height: `${(d.count / max) * 100}%` }} title={`${d.date}: ${d.count}${d.revenueCents ? ` · ${money(d.revenueCents)}` : ""}`} />;
                })}
              </div>
              <div className="vbar-labels"><span style={{ textAlign: "left" }}>{data.daily[0]?.date}</span><span style={{ textAlign: "right" }}>{data.daily.at(-1)?.date}</span></div>
            </Card>
            <Card title="Busiest days of the week">
              <div className="stack-sm">
                {data.byWeekday.map((w) => {
                  const max = Math.max(1, ...data.byWeekday.map((x) => x.count));
                  return <div key={w.day} className="hbar"><span>{w.day}</span><div className="track"><div className="fill" style={{ width: `${(w.count / max) * 100}%` }} /></div><span className="tabular">{w.count}</span></div>;
                })}
              </div>
            </Card>
            <Card title="Busiest hours">
              <div className="vbars" role="img" aria-label="Activity by hour">
                {data.byHour.map((h) => {
                  const max = Math.max(1, ...data.byHour.map((x) => x.count));
                  return <div key={h.hour} style={{ height: `${(h.count / max) * 100}%` }} title={`${hourLabel(h.hour)}: ${h.count}`} />;
                })}
              </div>
              <div className="vbar-labels">{data.byHour.map((h) => <span key={h.hour}>{h.hour % 3 === 0 ? hourLabel(h.hour) : ""}</span>)}</div>
            </Card>
            {data.topItems.length > 0 && (
              <Card title="Top items & services">
                <table className="tbl"><tbody>{data.topItems.map((t) => <tr key={t.name}><td>{t.name}</td><td className="num">{t.count}</td><td className="num">{t.revenueCents ? money(t.revenueCents) : ""}</td></tr>)}</tbody></table>
              </Card>
            )}
          </div>
          <Card title={<><Icon name="Sparkles" /> Suggestions from your data</>} actions={<button className="b b-sm" disabled={act.busy || !aiAvailable} onClick={getAdvice}>{act.busy ? "Thinking…" : advice ? "Refresh" : "Get suggestions"}</button>}>
            <div className="stack-sm">
              <AiOffNote available={aiAvailable} />
              <ErrorNote error={act.error} />
              {advice ? <><Markdown text={advice} /><Note tone="info">Suggestions use only the numbers above. Not financial advice.</Note></> : <p className="small muted">AI ideas for staffing, promotions and scheduling based only on these patterns.</p>}
            </div>
          </Card>
        </>
      )}
    </>
  );
}
