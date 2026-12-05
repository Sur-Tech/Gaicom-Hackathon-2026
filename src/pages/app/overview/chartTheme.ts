// ApexCharts draws SVG with colour attributes, which can't use CSS var(). So read the chart
// colours from the theme (src/styles/theme.css: --chart-1..4, --chart-grid, --chart-label) once,
// at run time, and hand Apex plain values. Change the colours in theme.css, not here.
import { useMemo } from "react";
import type { ApexOptions } from "apexcharts";

export interface ChartColors {
  series: string[];
  grid: string;
  label: string;
  font: string;
}

export function useChartColors(): ChartColors {
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    return {
      series: [v("--chart-1", "#ff3b3b"), v("--chart-2", "#ff6b6b"), v("--chart-3", "#b31b1b"), v("--chart-4", "#7a1010")],
      grid: v("--chart-grid", "rgba(255,255,255,0.06)"),
      label: v("--chart-label", "rgba(255,255,255,0.6)"),
      font: v("--font", "Outfit, sans-serif"),
    };
  }, []);
}

/** Options every chart shares: transparent background, dark tooltips, faint grid lines, themed labels. */
export function baseOptions(c: ChartColors): ApexOptions {
  const labels = { style: { colors: c.label, fontFamily: c.font, fontSize: "12px" } };
  return {
    chart: { background: "transparent", fontFamily: c.font, toolbar: { show: false }, zoom: { enabled: false }, foreColor: c.label },
    theme: { mode: "dark" },
    tooltip: { theme: "dark" },
    legend: { show: false },
    dataLabels: { enabled: false },
    grid: { borderColor: c.grid, strokeDashArray: 0, xaxis: { lines: { show: false } }, yaxis: { lines: { show: true } } },
    xaxis: { axisBorder: { show: false }, axisTicks: { show: false }, labels },
    yaxis: { labels },
  };
}
