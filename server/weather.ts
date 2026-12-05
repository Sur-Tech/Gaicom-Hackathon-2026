// Weather (Open-Meteo: free, no API key) and the "expected crowd" forecast for restaurants.
//
// Crowd = average orders for the same weekday and hour over past weeks (from our own orders),
// nudged by the weather: rain or snow shifts people to delivery/phone and trims walk-ins,
// nice weather brings more walk-ins. If the weather service is down, the forecast still works.
import type { DB } from "./db";
import type { Platform } from "./platform";

export interface WeatherHour { at: number; hour: string; tempF: number; code: number; label: string; precipChance: number }
export interface WeatherReport {
  place: string;
  now: { tempF: number; code: number; label: string; windMph: number };
  today: { highF: number; lowF: number; label: string };
  next12: WeatherHour[];
  kind: WeatherKind;
}
export type WeatherKind = "rain" | "snow" | "nice" | "hot" | "cold" | "normal";
export type CrowdLevel = "Low" | "Normal" | "Busy" | "Rush";
export interface CrowdHour { hour: number; label: string; expected: number; level: CrowdLevel }
export interface CrowdForecast {
  hours: CrowdHour[];
  tip: string;
  weather: WeatherKind | null;
  basedOnWeeks: number;
  deliveryHeavy: boolean;
}

const DEFAULT_PLACE = { name: "Millburn, NJ", lat: 40.7248, lon: -74.3046 };
const STATES: Record<string, string> = {
  NJ: "New Jersey", NY: "New York", PA: "Pennsylvania", CT: "Connecticut", MA: "Massachusetts", CA: "California",
  TX: "Texas", FL: "Florida", IL: "Illinois", MD: "Maryland", VA: "Virginia", DE: "Delaware", OH: "Ohio", GA: "Georgia",
  WA: "Washington", NC: "North Carolina", MI: "Michigan", AZ: "Arizona", CO: "Colorado",
};

/** WMO weather codes in plain words. */
export function weatherLabel(code: number): string {
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "Rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "Snow";
  if (code >= 95) return "Thunderstorms";
  return "Mixed";
}

export function weatherKind(code: number, tempF: number, precipChance = 0): WeatherKind {
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95 || precipChance >= 60) return "rain";
  if (tempF >= 90) return "hot";
  if (tempF <= 32) return "cold";
  if (code <= 2 && tempF >= 58 && tempF <= 85) return "nice";
  return "normal";
}

/** Multipliers on the usual crowd: total, and the share that's walk-in. */
const WEATHER_EFFECT: Record<WeatherKind, number> = { rain: 0.92, snow: 0.8, nice: 1.1, hot: 0.95, cold: 0.95, normal: 1 };

function hourIn(tz: string, at: number) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(at);
  return { hour: Number(p.find((x) => x.type === "hour")!.value) % 24, weekday: p.find((x) => x.type === "weekday")!.value };
}
export function hourLabel(h: number): string {
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

export class WeatherService {
  private cache = new Map<string, { at: number; value: unknown }>();

  constructor(private db: DB, private platform: Platform, private fetchFn: typeof fetch = fetch, private clock: () => number = Date.now) {}

  private async cached<T>(key: string, ttlMs: number, make: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.clock() - hit.at < ttlMs) return hit.value as T;
    const value = await make();
    this.cache.set(key, { at: this.clock(), value });
    return value;
  }

  /** Where the business is: its city from the profile, else Millburn, NJ. */
  async place(bid: string): Promise<{ name: string; lat: number; lon: number }> {
    const b = this.platform.getBusiness(bid);
    const city = (b.city ?? "").trim();
    if (!city) return DEFAULT_PLACE;
    return this.cached(`geo:${city}`, 24 * 3600_000, async () => {
      const [name, st] = city.split(",").map((x) => x.trim());
      const res = await this.fetchFn(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`);
      if (!res.ok) return DEFAULT_PLACE;
      const body = (await res.json()) as { results?: { name: string; latitude: number; longitude: number; admin1?: string; country_code?: string }[] };
      const want = st ? (STATES[st.toUpperCase()] ?? st) : null;
      const hit = body.results?.find((r) => (!want || r.admin1?.toLowerCase() === want.toLowerCase()) && (!st || r.country_code === "US" || !STATES[st.toUpperCase()]));
      return hit ? { name: city, lat: hit.latitude, lon: hit.longitude } : DEFAULT_PLACE;
    }).catch(() => DEFAULT_PLACE);
  }

  /** Current weather, the next 12 hours and today's high/low. */
  async weather(bid: string): Promise<WeatherReport> {
    const place = await this.place(bid);
    const tz = this.platform.getBusiness(bid).timezone;
    return this.cached(`wx:${place.lat},${place.lon}`, 15 * 60_000, async () => {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}`
        + "&current=temperature_2m,weather_code,wind_speed_10m&hourly=temperature_2m,weather_code,precipitation_probability"
        + `&daily=temperature_2m_max,temperature_2m_min,weather_code&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime&forecast_days=2&timezone=${encodeURIComponent(tz)}`;
      const res = await this.fetchFn(url);
      if (!res.ok) throw new Error(`Weather service answered HTTP ${res.status}`);
      const d = (await res.json()) as {
        current: { temperature_2m: number; weather_code: number; wind_speed_10m: number };
        hourly: { time: number[]; temperature_2m: number[]; weather_code: number[]; precipitation_probability: (number | null)[] };
        daily: { temperature_2m_max: number[]; temperature_2m_min: number[]; weather_code: number[] };
      };
      const now = this.clock();
      const next12: WeatherHour[] = [];
      d.hourly.time.forEach((t, i) => {
        const at = t * 1000;
        if (at < now - 3600_000 || next12.length >= 12) return;
        next12.push({
          at, hour: hourLabel(hourIn(tz, at).hour), tempF: Math.round(d.hourly.temperature_2m[i]),
          code: d.hourly.weather_code[i], label: weatherLabel(d.hourly.weather_code[i]), precipChance: d.hourly.precipitation_probability[i] ?? 0,
        });
      });
      const tempF = Math.round(d.current.temperature_2m);
      const wetHours = next12.filter((h) => weatherKind(h.code, h.tempF, h.precipChance) === "rain" || weatherKind(h.code, h.tempF) === "snow").length;
      let kind = weatherKind(d.current.weather_code, tempF);
      if (kind !== "snow" && wetHours >= 3) kind = next12.some((h) => weatherKind(h.code, h.tempF) === "snow") ? "snow" : "rain";
      return {
        place: place.name,
        now: { tempF, code: d.current.weather_code, label: weatherLabel(d.current.weather_code), windMph: Math.round(d.current.wind_speed_10m) },
        today: { highF: Math.round(d.daily.temperature_2m_max[0]), lowF: Math.round(d.daily.temperature_2m_min[0]), label: weatherLabel(d.daily.weather_code[0]) },
        next12,
        kind,
      };
    });
  }

  /** Customers per hour for the rest of today, from past orders on the same weekday, adjusted for weather. */
  async crowd(bid: string): Promise<CrowdForecast> {
    const tz = this.platform.getBusiness(bid).timezone;
    const wx = await this.weather(bid).catch(() => null);
    return forecastCrowd(this.db, bid, tz, this.clock(), wx?.kind ?? null);
  }
}

/** Pure forecast from the orders table (exported for tests). */
export function forecastCrowd(db: DB, bid: string, tz: string, now: number, weather: WeatherKind | null): CrowdForecast {
  const since = now - 8 * 7 * 86400_000;
  const rows = db
    .prepare("SELECT created_at FROM orders WHERE business_id = ? AND status != 'cancelled' AND created_at >= ? AND created_at < ?")
    .all(bid, since, now - 3600_000) as { created_at: number }[];
  const today = hourIn(tz, now);
  const sameDay = new Map<number, number>();
  const anyDay = new Map<number, number>();
  const sameDays = new Set<string>();
  const allDays = new Set<string>();
  const dayKey = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
  for (const r of rows) {
    const h = hourIn(tz, r.created_at);
    allDays.add(dayKey(r.created_at));
    anyDay.set(h.hour, (anyDay.get(h.hour) ?? 0) + 1);
    if (h.weekday === today.weekday) {
      sameDays.add(dayKey(r.created_at));
      sameDay.set(h.hour, (sameDay.get(h.hour) ?? 0) + 1);
    }
  }
  const useSame = sameDays.size > 0;
  const per = (h: number) => (useSame ? (sameDay.get(h) ?? 0) / sameDays.size : allDays.size ? (anyDay.get(h) ?? 0) / allDays.size : 0);
  const factor = weather ? WEATHER_EFFECT[weather] : 1;
  // Levels compare with this weekday's own busiest hour, so a quiet Monday isn't all "Low".
  const peak = Math.max(1, ...Array.from({ length: 24 }, (_, h) => per(h)));
  const level = (n: number): CrowdLevel => (n >= peak * 0.8 ? "Rush" : n >= peak * 0.5 ? "Busy" : n >= peak * 0.2 ? "Normal" : "Low");
  const hours: CrowdHour[] = [];
  for (let h = today.hour; h < 24; h++) {
    const base = per(h);
    const expected = Math.round(base * factor * 10) / 10;
    hours.push({ hour: h, label: hourLabel(h), expected, level: level(base * factor) });
  }
  const open = hours.filter((h) => h.expected > 0);
  const deliveryHeavy = weather === "rain" || weather === "snow";
  return { hours: open.length ? hours.slice(0, Math.max(...hours.map((h, i) => (h.expected > 0 ? i : 0))) + 1) : [], tip: crowdTip(open, weather), weather, basedOnWeeks: useSame ? sameDays.size : 0, deliveryHeavy };
}

function crowdTip(hours: CrowdHour[], weather: WeatherKind | null): string {
  if (!hours.length) return "Not enough past orders on this day yet to predict the crowd.";
  const busy = hours.filter((h) => h.level === "Rush" || h.level === "Busy");
  let first = "Looks steady for the rest of today, no big rush expected.";
  if (busy.length) {
    const top = busy.some((h) => h.level === "Rush") ? "Rush" : "Busy";
    // The longest run of busy hours.
    let best: CrowdHour[] = [], run: CrowdHour[] = [];
    for (const h of hours) {
      if (h.level === "Rush" || h.level === "Busy") run.push(h);
      else run = [];
      if (run.length > best.length) best = [...run];
    }
    const end = best[best.length - 1].hour + 1;
    first = `${top === "Rush" ? "Rush" : "Busy stretch"} expected ${best[0].label.replace(" PM", "").replace(" AM", "")}–${hourLabel(end % 24)}.`;
  }
  const extra = weather === "rain" ? " Rain means delivery-heavy, so have an extra driver ready."
    : weather === "snow" ? " Snow keeps walk-ins home, so expect mostly delivery and phone orders."
    : weather === "nice" ? " Nice weather brings more walk-ins, so keep the counter staffed."
    : weather === "hot" ? " It's hot out, so cold drinks will move."
    : "";
  return first + extra;
}
