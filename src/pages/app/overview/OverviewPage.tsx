// Overview: a TailAdmin-style dashboard (MIT, see LICENSE-TailAdmin.md) over this business's real
// numbers. Stat cards come from /dashboard; charts and tables from /insights (the Analytics tool).
// Nothing is estimated: with no data, the page says so.
import { Link } from "react-router-dom";
import { useBiz } from "../../../session";
import { ErrorNote, Icon, Spinner, ago, useLoad } from "../../../components/ui";
import type { Dashboard, Insights } from "../../../../shared/platformTypes";
import { MetricCard } from "./MetricCard";
import { DailyChart, HourChart, Panel, TopItemsTable, WeekdayChart } from "./Charts";
import "./overview.css";

const STAT_ICONS = ["TrendingUp", "CheckSquare", "CalendarDays", "Inbox", "Receipt", "Users"];

export default function OverviewPage() {
  const { b, on } = useBiz();
  const analytics = on("insights");
  const dash = useLoad<Dashboard>(b("/dashboard"));
  const ins = useLoad<Insights>(analytics ? b("/insights?days=28") : null);
  const d = dash.data;
  const i = ins.data;
  const stats = d ? d.stats.slice(0, 4) : [];

  return (
    <div className="ov font-sans">
      <header className="mb-6 flex flex-col gap-1">
        <span className="text-xs font-semibold tracking-[0.12em] text-accent-text uppercase">Overview</span>
        <h1 className="font-display text-2xl font-semibold text-fg sm:text-3xl">{d ? d.business.name : "Your business"} at a glance</h1>
        <p className="text-sm text-fg-2">Real numbers from your own activity over the last four weeks.</p>
      </header>

      <ErrorNote error={dash.error ?? ins.error} />
      {!d ? (
        <Spinner />
      ) : (
        <div className="grid grid-cols-12 gap-4 md:gap-6">
          <div className="col-span-12 space-y-4 md:space-y-6 xl:col-span-7">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6">
              {stats.map((s, n) => (
                <MetricCard
                  key={s.label}
                  icon={<Icon name={STAT_ICONS[n % STAT_ICONS.length]} size={24} />}
                  title={s.label}
                  value={s.value}
                  hint={s.hint}
                  className={stats.length % 2 && n === stats.length - 1 ? "sm:col-span-2" : ""}
                />
              ))}
            </div>
            {i?.hasData && <HourChart data={i} />}
          </div>

          <div className="col-span-12 xl:col-span-5">
            {i?.hasData ? <WeekdayChart data={i} /> : <ActivityPanel items={d.activity} />}
          </div>

          {!analytics ? (
            <div className="col-span-12">
              <Panel title="Charts are off" sub="Turn on the Analytics tool to see activity, revenue, busy times and top items here.">
                <Link to="/app/tools" className="b b-primary">Open AI Tools <Icon name="ArrowRight" size={16} /></Link>
              </Panel>
            </div>
          ) : !i ? (
            <div className="col-span-12">{!ins.error && <Spinner label="Loading charts…" />}</div>
          ) : !i.hasData ? (
            <div className="col-span-12">
              <Panel title="Not enough activity yet" sub="Charts appear once orders, appointments or paid invoices are recorded. Nothing is estimated or made up.">
                <span />
              </Panel>
            </div>
          ) : (
            <>
              <div className="col-span-12"><DailyChart data={i} /></div>
              <div className="col-span-12 xl:col-span-7"><TopItemsTable data={i} /></div>
              <div className="col-span-12 xl:col-span-5"><ActivityPanel items={d.activity} /></div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ActivityPanel({ items }: { items: Dashboard["activity"] }) {
  return (
    <Panel title="Recent activity" className="h-full">
      {items.length === 0 ? (
        <p className="text-sm text-fg-2">Nothing yet. Activity from your team and the AI shows up here.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {items.slice(0, 7).map((a) => (
            <li key={a.id} className="flex items-start gap-3">
              <span className="mt-1.5 h-2 w-2 flex-none rounded-full bg-accent" aria-hidden="true" />
              <div className="min-w-0">
                <p className="m-0 text-sm text-fg">{a.summary}</p>
                <span className="text-xs text-fg-3">{a.actor ? `${a.actor} · ` : ""}{ago(a.createdAt)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
