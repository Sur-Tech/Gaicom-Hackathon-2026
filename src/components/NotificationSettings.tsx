// Settings → Notifications: turn on desktop notifications (asked only from this button), sound, and which events.
import { useState } from "react";
import { ALERT_LABELS, canNotify, notify, notifyPermission, notifyPrefs, setNotifyPrefs, type AlertType } from "../notify";

export function NotificationSettings() {
  const [p, setP] = useState(notifyPrefs);
  const [perm, setPerm] = useState(notifyPermission);
  const update = (next: typeof p) => { setP(next); setNotifyPrefs(next); };
  return (
    <div className="stack-sm small">
      {perm === "unsupported" ? <p className="muted" style={{ margin: 0 }}>This browser doesn't support desktop notifications. Sounds still play.</p>
        : perm === "granted" ? <p style={{ margin: 0 }}>Desktop notifications are on for this browser.</p>
        : perm === "denied" ? <p className="muted" style={{ margin: 0 }}>Notifications are blocked. Allow them for this site in the browser's address bar settings.</p>
        : <button type="button" className="b b-primary b-sm" onClick={async () => setPerm(canNotify() ? await Notification.requestPermission() : "unsupported")}>Turn on desktop notifications</button>}
      <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={p.sound} onChange={(e) => update({ ...p, sound: e.target.checked })} /> Play a sound</label>
      <div className="stack-sm">
        {(Object.keys(ALERT_LABELS) as AlertType[]).map((k) => (
          <label key={k} className="row" style={{ gap: 8 }}><input type="checkbox" checked={p.events[k]} onChange={(e) => update({ ...p, events: { ...p.events, [k]: e.target.checked } })} /> {ALERT_LABELS[k]}</label>
        ))}
      </div>
      <div><button type="button" className="b b-sm" onClick={() => notify("order", "Test notification", "This is how a new order will look and sound.")}>Send a test</button></div>
    </div>
  );
}
