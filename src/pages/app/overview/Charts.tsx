// Charts and tables for the Overview dashboard. Layout and chart setup adapted from TailAdmin's
// ecommerce dashboard (statistics-chart, monthly-sales-chart, recent-orders; MIT, see
// LICENSE-TailAdmin.md), fed with this business's real analytics instead of demo data.
import { useState, type ReactNode } from "react";
import ReactApexChart from "react-apexcharts";
import type { ApexOptions } from "apexcharts";
import type { Insights } from "../../../../shared/platformTypes";
import { money } from "../../../components/ui";
import { baseOptions, useChartColors } from "./chartTheme";

export function Panel({ title, sub, actions, children, className = "" }: { title: string; sub?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`glass-card px-5 pt-5 pb-5 sm:px-6 sm:pt-6 ${className}`}>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-fg">{title}</h2>
          {sub && <p className="mt-1 text-sm text-fg-2">{sub}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const hourLabel = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);

type Tab = "overview" | "orders" | "revenue";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "orders", label: "Activity" },
  { id: "revenue", label: "Revenue" },
];

/** Daily activity and revenue (TailAdmin's "Statistics" area chart). */
export function DailyChart({ data }: { data: Insights }) {
  const c = useChartColors();
  const [tab, setTab] = useState<Tab>("overview");
  const counts = { name: "Activity", data: data.daily.map((d) => d.count) };
  const revenue = { name: "Revenue", data: data.daily.map((d) => Math.round(d.revenueCents) / 100) };
  const series = tab === "orders" ? [counts] : tab === "revenue" ? [revenue] : [counts, revenue];
  const colors = tab === "revenue" ? [c.series[1]] : tab === "orders" ? [c.series[0]] : [c.series[0], c.series[1]];
  const base = baseOptions(c);
  const countAxis = { ...base.yaxis, min: 0, forceNiceScale: true, labels: { ...(base.yaxis as ApexYAxis).labels, formatter: (v: number) => String(Math.round(v)) } };
  const moneyAxis = { ...countAxis, opposite: tab === "overview", labels: { ...countAxis.labels, formatter: (v: number) => money(Math.round(v * 100)).replace(/\.00$/, "") } };
  const options: ApexOptions = {
    ...base,
    colors,
    chart: { ...base.chart, type: "area", height: 310 },
    stroke: { curve: "smooth", width: 2 },
    fill: { type: "gradient", gradient: { opacityFrom: 0.45, opacityTo: 0 } },
    markers: { size: 0, hover: { size: 5 } },
    xaxis: { ...base.xaxis, categories: data.daily.map((d) => shortDate(d.date)), tickAmount: Math.min(10, data.daily.length), tooltip: { enabled: false } },
    yaxis: tab === "overview" ? [countAxis, moneyAxis] : tab === "revenue" ? moneyAxis : countAxis,
    tooltip: { theme: "dark", shared: true, intersect: false, y: { formatter: (v: number, o?: { seriesIndex: number }) => (series[o?.seriesIndex ?? 0] === revenue ? money(Math.round(v * 100)) : String(v)) } },
  };
  return (
    <Panel
      title="Activity and revenue"
      sub={`Last ${data.rangeDays} days. Activity counts orders, appointments and paid invoices.`}
      actions={
        <div className="flex gap-1 rounded-lg bg-glass-2 p-0.5" role="group" aria-label="Chart">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`cursor-pointer rounded-md border-0 px-3 py-2 text-sm font-medium ${tab === t.id ? "bg-accent-fill text-on-accent" : "bg-transparent text-fg-2 hover:text-fg"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
    >
      <div className="max-w-full overflow-x-auto">
        <div className="min-w-[640px] xl:min-w-full">
          <ReactApexChart key={tab} options={options} series={series} type="area" height={310} />
        </div>
      </div>
    </Panel>
  );
}

type ApexYAxis = Exclude<ApexOptions["yaxis"], unknown[] | undefined>;

/** Busiest hours (TailAdmin's "Monthly sales" bar chart). */
export function HourChart({ data }: { data: Insights }) {
  const c = useChartColors();
  const hours = data.byHour.filter((h) => h.count > 0);
  const first = hours.length ? hours[0].hour : 9;
  const last = hours.length ? hours[hours.length - 1].hour : 17;
  const shown = data.byHour.filter((h) => h.hour >= first && h.hour <= last);
  const base = baseOptions(c);
  const options: ApexOptions = {
    ...base,
    colors: [c.series[0]],
    chart: { ...base.chart, type: "bar", height: 200 },
    plotOptions: { bar: { columnWidth: "45%", borderRadius: 6, borderRadiusApplication: "end" } },
    fill: { type: "gradient", gradient: { type: "vertical", shadeIntensity: 0, opacityFrom: 1, opacityTo: 1, stops: [0, 100], colorStops: [{ offset: 0, color: c.series[1], opacity: 1 }, { offset: 100, color: c.series[2], opacity: 1 }] } },
    xaxis: { ...base.xaxis, categories: shown.map((h) => hourLabel(h.hour)) },
    yaxis: { ...(base.yaxis as ApexYAxis), min: 0, forceNiceScale: true, labels: { ...(base.yaxis as ApexYAxis).labels, formatter: (v: number) => String(Math.round(v)) } },
    tooltip: { theme: "dark", y: { formatter: (v: number) => `${v} recorded` } },
  };
  return (
    <Panel title="Busiest hours" sub="When things happen, in your business's time zone.">
      <div className="max-w-full overflow-x-auto">
        <div className="min-w-[520px] xl:min-w-full">
          <ReactApexChart options={options} series={[{ name: "Activity", data: shown.map((h) => h.count) }]} type="bar" height={200} />
        </div>
      </div>
    </Panel>
  );
}

/** Busiest days of the week, as horizontal bars (replaces TailAdmin's "Monthly target" card). */
export function WeekdayChart({ data }: { data: Insights }) {
  const c = useChartColors();
  const base = baseOptions(c);
  const options: ApexOptions = {
    ...base,
    colors: [c.series[2]],
    chart: { ...base.chart, type: "bar", height: "100%" },
    plotOptions: { bar: { horizontal: true, barHeight: "55%", borderRadius: 5, borderRadiusApplication: "end", distributed: false } },
    grid: { ...base.grid, xaxis: { lines: { show: true } }, yaxis: { lines: { show: false } } },
    xaxis: { ...base.xaxis, categories: data.byWeekday.map((d) => d.day), labels: { ...(base.xaxis?.labels ?? {}), formatter: (v: string) => String(Math.round(Number(v))) } },
    fill: { type: "gradient", gradient: { type: "horizontal", shadeIntensity: 0, opacityFrom: 1, opacityTo: 1, stops: [0, 100], colorStops: [{ offset: 0, color: c.series[2], opacity: 1 }, { offset: 100, color: c.series[0], opacity: 1 }] } },
    tooltip: { theme: "dark", y: { formatter: (v: number) => `${v} recorded` } },
  };
  return (
    <Panel title="Busiest days" sub={`Over the last ${data.rangeDays} days.`} className="flex h-full flex-col">
      {/* Fills the panel, which stretches to the height of the column beside it on wide screens. */}
      <div className="min-h-[300px] flex-1">
        <ReactApexChart options={options} series={[{ name: "Activity", data: data.byWeekday.map((d) => d.count) }]} type="bar" height="100%" />
      </div>
    </Panel>
  );
}

/** Best sellers (TailAdmin's "Recent orders" table). */
export function TopItemsTable({ data }: { data: Insights }) {
  return (
    <Panel title="Top items" sub="What sells most, by number sold." className="h-full">
      {data.topItems.length === 0 ? (
        <p className="text-sm text-fg-2">No item sales recorded in this range.</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead className="border-y border-line">
              <tr>
                <th scope="col" className="py-3 pr-4 text-xs font-medium text-fg-2">Item</th>
                <th scope="col" className="py-3 pr-4 text-right text-xs font-medium text-fg-2">Sold</th>
                <th scope="col" className="py-3 text-right text-xs font-medium text-fg-2">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.topItems.map((it, i) => (
                <tr key={it.name}>
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-3">
                      <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-accent-soft text-sm font-semibold text-accent-text">{i + 1}</span>
                      <span className="text-sm font-medium text-fg">{it.name}</span>
                    </div>
                  </td>
                  <td className="py-3 pr-4 text-right text-sm text-fg-2 tabular-nums">{it.count}</td>
                  <td className="py-3 text-right text-sm text-fg-2 tabular-nums">{money(it.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
