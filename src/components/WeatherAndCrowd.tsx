// Weather now + next 12 hours, and the expected crowd for the rest of today (restaurants).
import { useBiz } from "../session";
import { Card, Icon, useLoad } from "./ui";

interface WeatherHour { at: number; hour: string; tempF: number; label: string; precipChance: number }
interface Forecast {
  weather: {
    place: string;
    now: { tempF: number; label: string; windMph: number };
    today: { highF: number; lowF: number; label: string };
    next12: WeatherHour[];
  } | null;
  crowd: { hours: { hour: number; label: string; expected: number; level: "Low" | "Normal" | "Busy" | "Rush" }[]; tip: string; basedOnWeeks: number; deliveryHeavy: boolean };
}

const ICON: Record<string, string> = {
  Clear: "Sun", "Partly cloudy": "CloudSun", Cloudy: "Cloud", Fog: "CloudFog", Drizzle: "CloudDrizzle",
  Rain: "CloudRain", Snow: "CloudSnow", Thunderstorms: "CloudLightning", Mixed: "Cloud",
};
const LEVEL_SHADE: Record<string, number> = { Low: 0.3, Normal: 0.55, Busy: 0.8, Rush: 1 };

export function WeatherAndCrowd() {
  const { b } = useBiz();
  const { data } = useLoad<Forecast>(b("/forecast"));
  if (!data) return null;
  const { weather: w, crowd } = data;
  const max = Math.max(1, ...crowd.hours.map((h) => h.expected));

  return (
    <div className="wx-grid">
      <Card title={<><Icon name={ICON[w?.now.label ?? ""] ?? "Cloud"} /> Weather{w ? ` · ${w.place}` : ""}</>}>
        {w ? (
          <div className="stack-sm">
            <div className="row" style={{ alignItems: "baseline", gap: 10 }}>
              <b style={{ fontSize: "1.8rem" }}>{w.now.tempF}°</b>
              <span>{w.now.label}</span>
              <span className="small muted" style={{ marginLeft: "auto" }}>H {w.today.highF}° · L {w.today.lowF}°</span>
            </div>
            <div className="wx-hours" role="list" aria-label="Next 12 hours">
              {w.next12.map((h) => (
                <div key={h.at} role="listitem" className="wx-hour" title={`${h.hour}: ${h.tempF}°, ${h.label}${h.precipChance ? `, ${h.precipChance}% chance of rain` : ""}`}>
                  <span className="tiny muted">{h.hour.replace(" ", "").toLowerCase()}</span>
                  <Icon name={ICON[h.label] ?? "Cloud"} size={16} />
                  <b className="small">{h.tempF}°</b>
                  {h.precipChance >= 30 && <span className="tiny" style={{ color: "var(--c-blue, #7cb4ff)" }}>{h.precipChance}%</span>}
                </div>
              ))}
            </div>
          </div>
        ) : <p className="muted small">Weather isn't available right now.</p>}
      </Card>

      <Card title={<><Icon name="Users" /> Expected crowd</>}>
        {crowd.hours.length ? (
          <div className="stack-sm">
            <div className="crowd-chart" role="img" aria-label={crowd.hours.map((h) => `${h.label}: about ${Math.round(h.expected)} orders, ${h.level}`).join("; ")}>
              {crowd.hours.map((h) => (
                <div key={h.hour} className="crowd-col" title={`${h.label}: about ${Math.round(h.expected)} order${Math.round(h.expected) === 1 ? "" : "s"} (${h.level})`}>
                  <span className="tiny crowd-lv">{h.level === "Rush" || h.level === "Busy" ? h.level : ""}</span>
                  <i style={{ height: `${Math.max(4, (h.expected / max) * 100)}%`, opacity: LEVEL_SHADE[h.level] }} />
                  <span className="tiny muted">{h.label.replace(" ", "").toLowerCase()}</span>
                </div>
              ))}
            </div>
            <p className="small" style={{ margin: 0 }}><Icon name="Lightbulb" size={14} /> {crowd.tip}</p>
            <p className="tiny faint" style={{ margin: 0 }}>Customers per hour from past {crowd.basedOnWeeks ? `${crowd.basedOnWeeks} same-weekday${crowd.basedOnWeeks === 1 ? "" : "s"}` : "orders"}, adjusted for weather. Low · Normal · Busy · Rush.</p>
          </div>
        ) : <p className="muted small">{crowd.tip}</p>}
      </Card>
    </div>
  );
}
