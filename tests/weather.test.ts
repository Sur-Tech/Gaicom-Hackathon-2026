// Weather (Open-Meteo, faked) and the expected-crowd forecast.
import { describe, expect, it } from "vitest";
import { makeEnv, register } from "./helpers";
import { forecastCrowd, weatherKind } from "../server/weather";

const BIZ = { name: "Slice Spot", categories: ["restaurant"], timezone: "America/New_York" };

function wxFetch(code: number) {
  return (async (url: string) => {
    if (String(url).includes("geocoding")) return new Response(JSON.stringify({ results: [{ name: "Millburn", latitude: 40.72, longitude: -74.3, admin1: "New Jersey", country_code: "US" }] }));
    const now = Math.floor(Date.now() / 1000);
    const time = Array.from({ length: 24 }, (_, i) => now - 1800 + i * 3600);
    return new Response(JSON.stringify({
      current: { temperature_2m: 61.4, weather_code: code, wind_speed_10m: 7 },
      hourly: { time, temperature_2m: time.map(() => 60), weather_code: time.map(() => code), precipitation_probability: time.map(() => (code >= 61 ? 80 : 0)) },
      daily: { temperature_2m_max: [66], temperature_2m_min: [48], weather_code: [code] },
    }));
  }) as unknown as typeof fetch;
}

describe("weather and expected crowd", () => {
  it("reports now, the next 12 hours and today's high/low", async () => {
    const env = await makeEnv({ weatherFetch: wxFetch(63) });
    const o = await register(env.app, { email: "w@x.example", business: BIZ });
    const r = (await env.app.inject({ method: "GET", url: `/api/b/${o.bid}/forecast`, cookies: o.cookies })).json();
    expect(r.weather).toMatchObject({ now: { tempF: 61, label: "Rain" }, today: { highF: 66, lowF: 48 }, kind: "rain" });
    expect(r.weather.next12.length).toBeLessThanOrEqual(12);
    expect(r.crowd.weather).toBe("rain");
  });

  it("still gives a crowd forecast when the weather service is down", async () => {
    const env = await makeEnv();
    const o = await register(env.app, { email: "w2@x.example", business: BIZ });
    const r = (await env.app.inject({ method: "GET", url: `/api/b/${o.bid}/forecast`, cookies: o.cookies })).json();
    expect(r.weather).toBeNull();
    expect(r.crowd.tip).toMatch(/Not enough past orders/);
  });

  it("averages the same weekday and hour, and rain makes it delivery-heavy", async () => {
    const env = await makeEnv();
    const o = await register(env.app, { email: "w3@x.example", business: BIZ });
    const tz = "America/New_York";
    // "Now" is 2 PM; past two weeks on the same weekday had a 6-7 PM rush.
    const now = Date.parse("2026-12-04T19:00:00Z"); // 2 PM New York, a Friday
    let n = 0;
    const ins = env.s.db.prepare(`INSERT INTO orders (id, business_id, number, idempotency_key, payload_hash, source, customer_name, status, subtotal_cents, tax_cents, total_cents, created_at, access_token)
      VALUES (?, ?, ?, ?, 'h', 'web', 'X', 'completed', 100, 0, 100, ?, 'tok')`);
    for (const weeks of [1, 2]) for (const [hourUtc, count] of [[22, 2], [23, 8], [0, 8], [1, 3]] as const) {
      const day = now - weeks * 7 * 86400_000;
      const at = Date.parse(new Date(day).toISOString().slice(0, 10) + `T${String(hourUtc).padStart(2, "0")}:10:00Z`) + (hourUtc < 5 ? 86400_000 : 0);
      for (let i = 0; i < count; i++) { n++; ins.run(`o${n}`, o.bid, n, `key-${n}-xxxxxxxx`, at); }
    }
    const f = forecastCrowd(env.s.db, o.bid, tz, now, "rain");
    expect(f.basedOnWeeks).toBe(2);
    expect(f.hours.find((h) => h.label === "6 PM")).toMatchObject({ level: "Rush" });
    expect(f.tip).toMatch(/Rush expected 6–8 PM\. Rain means delivery-heavy/);
    expect(f.deliveryHeavy).toBe(true);
    expect(weatherKind(0, 70)).toBe("nice");
  });
});
