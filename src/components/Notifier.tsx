// Polls for new orders, late orders, sold-out items and customer messages, and shows each once
// as a desktop notification with a sound (see Settings → Notifications).
import { useEffect, useRef } from "react";
import { useBiz } from "../session";
import { notify, type AlertType } from "../notify";

interface Alert { key: string; type: Exclude<AlertType, "amicable">; title: string; body: string; link: string }

export function Notifier() {
  const { b } = useBiz();
  const seen = useRef(new Set<string>());
  useEffect(() => {
    let since = Date.now();
    let first = true;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`${b("/alerts")}?since=${since}`, { credentials: "same-origin" });
        if (!res.ok) return;
        const data = (await res.json()) as { now: number; alerts: Alert[] };
        for (const a of data.alerts) {
          if (seen.current.has(a.key)) continue;
          seen.current.add(a.key);
          // Orders already late when the page opens are noted silently, not announced.
          if (!first || a.type !== "late") notify(a.type, a.title, a.body, a.link);
        }
        since = data.now;
        first = false;
      } catch {
        /* offline for a moment: try again next tick */
      }
    };
    void tick();
    const t = setInterval(() => { if (!stop) void tick(); }, 10_000);
    return () => { stop = true; clearInterval(t); };
  }, [b]);
  return null;
}
