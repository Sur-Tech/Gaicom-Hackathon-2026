// Signed-in user and current business, shared across the app.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import type { MeResponse, BusinessProfile, ToolStatus } from "../shared/platformTypes";
import type { Role } from "../shared/platform";

interface SessionValue {
  me: MeResponse | null;
  loading: boolean;
  refresh: () => Promise<MeResponse>;
  setMe: (me: MeResponse) => void;
}

const SessionCtx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    const m = await api<MeResponse>("/api/auth/me");
    setMe(m);
    return m;
  }, []);
  useEffect(() => {
    // A server that couldn't answer (a cold start, a network blip) isn't a sign-out: ask once
    // more before showing the sign-in page, so a remembered session isn't dropped by one failure.
    refresh()
      .catch(async (err) => {
        if (err instanceof ApiError && err.status > 0 && err.status < 500) throw err;
        await new Promise((r) => setTimeout(r, 1500));
        return refresh();
      })
      .catch(() => setMe({ user: null, businesses: [], lastBusinessId: null, aiAvailable: false, googleSignIn: false }))
      .finally(() => setLoading(false));
  }, [refresh]);
  return <SessionCtx.Provider value={{ me, loading, refresh, setMe }}>{children}</SessionCtx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionCtx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

// ---------- current business ----------

export interface BizValue {
  business: BusinessProfile;
  role: Role;
  tools: ToolStatus[];
  aiAvailable: boolean;
  /** Prefix a path with /api/b/:bid. */
  b: (path: string) => string;
  on: (toolId: string) => boolean;
  can: (needed: Role) => boolean;
  reload: () => Promise<void>;
}

const BizCtx = createContext<BizValue | null>(null);
const RANK: Record<Role, number> = { staff: 1, manager: 2, owner: 3 };
const KEY = "stormdesk.business";

/**
 * Remember the business in this browser and on the account (so another browser opens it too).
 * Await it before refreshing `me` or leaving the page, so the saved choice is the new one.
 * Never rejects: if the server can't be reached, this browser still remembers it.
 */
export async function rememberBusiness(id: string): Promise<void> {
  localStorage.setItem(KEY, id);
  await api("/api/auth/last-business", { method: "PUT", body: { businessId: id } }).catch(() => undefined);
}

/** The account's saved business first, then this browser's, then the first one. */
export function chooseBusinessId(me: MeResponse): string | null {
  for (const id of [me.lastBusinessId, localStorage.getItem(KEY)]) {
    if (id && me.businesses.some((b) => b.id === id)) return id;
  }
  return me.businesses[0]?.id ?? null;
}

export function BizProvider({ bid, children, fallback }: { bid: string; children: ReactNode; fallback: ReactNode }) {
  const [data, setData] = useState<{ business: BusinessProfile; role: Role; tools: ToolStatus[]; aiAvailable: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api(`/api/b/${bid}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [bid]);
  useEffect(() => {
    setData(null);
    reload();
  }, [reload]);
  const value = useMemo<BizValue | null>(() => {
    if (!data) return null;
    return {
      ...data,
      b: (path: string) => `/api/b/${bid}${path}`,
      on: (id: string) => data.tools.some((t) => t.id === id && t.enabled),
      can: (needed: Role) => RANK[data.role] >= RANK[needed],
      reload,
    };
  }, [data, bid, reload]);
  if (error) return <div className="center-screen"><p className="error-text">{error}</p></div>;
  if (!value) return <>{fallback}</>;
  return <BizCtx.Provider value={value}>{children}</BizCtx.Provider>;
}

export function useBiz(): BizValue {
  const v = useContext(BizCtx);
  if (!v) throw new Error("useBiz outside BizProvider");
  return v;
}
