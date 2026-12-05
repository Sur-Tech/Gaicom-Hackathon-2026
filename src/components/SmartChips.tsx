// 3–4 smart suggestion chips from what's happening right now ("2 orders waiting 15+ min",
// "Rain around 7 PM: expect a delivery rush", a learned habit). Tapping one asks Amicable;
// the X on a learned habit turns it down (two no's and it stops appearing).
import { useEffect, useState } from "react";
import { api } from "../api";
import { useBiz } from "../session";
import { Icon } from "./ui";

export interface Chip { id: string; text: string; prompt: string; tone: "learned" | "urgent" | "info" }

export function SmartChips({ onPick, refreshKey = 0, disabled = false }: { onPick: (prompt: string) => void; refreshKey?: number; disabled?: boolean }) {
  const { b } = useBiz();
  const [chips, setChips] = useState<Chip[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => api<{ items: Chip[] }>(b("/amicable/suggestions")).then((r) => { if (live) setChips(r.items); }).catch(() => { /* chips are optional */ });
    void load();
    const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, [b, refreshKey]);
  if (!chips.length) return null;
  const answer = (c: Chip, yes: boolean) => { if (c.tone === "learned") void api(b(`/amicable/suggestions/${encodeURIComponent(c.id)}`), { body: { yes } }).catch(() => {}); };
  return (
    <div className="smart-chips" aria-label="Suggestions">
      {chips.map((c) => (
        <span key={c.id} className={`smart-chip ${c.tone}`}>
          <button type="button" disabled={disabled} onClick={() => { answer(c, true); setChips((x) => x.filter((y) => y.id !== c.id)); onPick(c.prompt); }}>
            {c.tone === "urgent" && <Icon name="Clock" size={13} />}{c.tone === "learned" && <Icon name="Sparkles" size={13} />}{c.text}
          </button>
          {c.tone === "learned" && (
            <button type="button" className="smart-chip-x" aria-label={`Not now: ${c.text}`} title="Not now"
              onClick={() => { answer(c, false); setChips((x) => x.filter((y) => y.id !== c.id)); }}>
              <Icon name="X" size={12} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
