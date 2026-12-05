// Serverless hosting with durable storage: two instances (two separate databases) share one
// store (Supabase Storage, faked here). A business registered on one is usable on the other.
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../server/db";
import { AI } from "../server/ai/client";
import { Services } from "../server/services";
import { buildApp } from "../server/app";
import { CloudSync } from "../server/cloudSync";
import { Mailer } from "../server/mailer";
import { Caller } from "../server/caller";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete process.env.SESSION_SECRET;
});

function fakeStorage() {
  const files = new Map<string, string>();
  const fetchFn = async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/storage/v1/bucket")) return new Response("{}", { status: 200 });
    const key = u.split("/storage/v1/object/amicable/")[1].split("?")[0];
    if (init?.method === "DELETE") {
      files.delete(key);
      return new Response("{}", { status: 200 });
    }
    if ((init?.method ?? "GET") === "POST") {
      files.set(key, String(init?.body));
      return new Response("{}", { status: 200 });
    }
    const hit = files.get(key);
    return hit ? new Response(hit, { status: 200 }) : new Response('{"error":"not_found"}', { status: 400 });
  };
  return { files, fetchFn };
}

async function instance() {
  const db = openDb(":memory:");
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "amicable-cloud-"));
  const s = new Services({ db, ai: new AI({ client: null, db }), uploadsDir, mailer: new Mailer(null, null), caller: new Caller(null) });
  const { app } = await buildApp({ services: s, ordersPer10Min: 1000, cloud: new CloudSync(db, "https://fake.supabase.co", "service-key", (bid) => s.forgetBusiness(bid)) });
  return { s, app };
}

describe("registered businesses on serverless hosting (cloud sync)", () => {
  it("a business registered on one instance signs in, opens and updates on another", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const b = await instance();

    const reg = await a.app.inject({
      method: "POST", url: "/api/auth/register",
      payload: { name: "Sam", email: "sam@lahmacun.example", password: "password123", business: { name: "Lahmacun And Skewers", categories: ["restaurant"], timezone: "America/New_York" } },
    });
    expect(reg.statusCode).toBe(201);
    const bid = reg.json().createdBusinessId as string;
    const cookie = { sd_session: reg.cookies.find((c) => c.name === "sd_session")!.value };
    expect([...store.files.keys()].sort()).toEqual(expect.arrayContaining([`ver/${bid}.json`, "slug/lahmacun-and-skewers.json"]));
    expect([...store.files.keys()].some((k) => k.startsWith(`biz/${bid}/`))).toBe(true);

    // The other instance never saw this account: the cookie still works, and so does signing in.
    const me = await b.app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(me.json().user?.name).toBe("Sam");
    expect(me.json().businesses.map((x: { id: string }) => x.id)).toContain(bid);
    const login = await b.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "sam@lahmacun.example", password: "password123" } });
    expect(login.statusCode).toBe(200);
    expect((await b.app.inject({ method: "GET", url: "/api/public/lahmacun-and-skewers" })).json().name).toBe("Lahmacun And Skewers");

    // A change on B reaches A once A checks again.
    const put = await b.app.inject({ method: "PUT", url: `/api/b/${bid}/profile`, cookies: cookie, payload: { name: "Lahmacun & Skewers" } });
    expect(put.statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 5000);
    const fresh = await a.app.inject({ method: "GET", url: "/api/auth/me", cookies: cookie });
    expect(fresh.json().businesses.find((x: { id: string }) => x.id === bid)?.name).toBe("Lahmacun & Skewers");
  });

  it("never uploads the demo business or the demo account", async () => {
    const store = fakeStorage();
    vi.stubGlobal("fetch", store.fetchFn);
    const a = await instance();
    const user = await a.s.auth.createUser({ email: "owner@demo.example", name: "Alex", password: "password123" });
    const biz = a.s.platform.createBusiness(user.id, { name: "Demo Pizza", categories: ["restaurant"], timezone: "America/New_York" });
    a.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(biz.id);
    const login = await a.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "owner@demo.example", password: "password123" } });
    const cookie = { sd_session: login.cookies.find((c) => c.name === "sd_session")!.value };
    await a.app.inject({ method: "PUT", url: `/api/b/${biz.id}/profile`, cookies: cookie, payload: { name: "Demo Pizza 2" } });
    expect(store.files.size).toBe(0);
  });
});
