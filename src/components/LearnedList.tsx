// Settings → Amicable: "What Amicable has learned" (from you and from the business data). Each item can be deleted.
import { api } from "../api";
import { useBiz } from "../session";
import { ErrorNote, Icon, Spinner, useAction, useLoad } from "./ui";

interface Item { id: string; text: string; from: "you" | "data"; kind: string }

export function LearnedList() {
  const { b } = useBiz();
  const { data, reload } = useLoad<{ items: Item[] }>(b("/amicable/learned"));
  const del = useAction();
  if (!data) return <Spinner />;
  const groups: [string, Item[]][] = [["From working with you", data.items.filter((i) => i.from === "you")], ["From your business data", data.items.filter((i) => i.from === "data")]];
  return (
    <div className="stack-sm small">
      <ErrorNote error={del.error} />
      {!data.items.length && <p className="muted" style={{ margin: 0 }}>Nothing yet. Amicable learns from what you ask, the emails you send and your orders.</p>}
      {groups.map(([title, items]) => items.length ? (
        <div key={title} className="stack-sm">
          <b className="tiny faint" style={{ textTransform: "uppercase", letterSpacing: "0.06em" }}>{title}</b>
          {items.map((i) => (
            <div key={i.id} className="row between" style={{ gap: 8, alignItems: "flex-start" }}>
              <span>{i.text}</span>
              <button type="button" className="icon-btn" style={{ width: 26, height: 26, flex: "none" }} disabled={del.busy} aria-label={`Delete: ${i.text}`} title="Delete"
                onClick={async () => { await del.run(() => api(b(`/amicable/learned/${encodeURIComponent(i.id)}`), { method: "DELETE" })); reload(); }}>
                <Icon name="X" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : null)}
    </div>
  );
}
