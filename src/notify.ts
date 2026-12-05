// Desktop notifications and the notification sound (settings live in this browser).
export type AlertType = "order" | "late" | "stock" | "message" | "amicable";
export interface NotifyPrefs { sound: boolean; events: Record<AlertType, boolean> }

const KEY = "amicable.notify";
export const ALERT_LABELS: Record<AlertType, string> = {
  order: "New order or booking", late: "Order waiting too long", stock: "Item running out", message: "New customer message", amicable: "Amicable finished a long task",
};
const DEFAULTS: NotifyPrefs = { sound: true, events: { order: true, late: true, stock: true, message: true, amicable: true } };

export function notifyPrefs(): NotifyPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<NotifyPrefs>;
    return { sound: p.sound ?? DEFAULTS.sound, events: { ...DEFAULTS.events, ...(p.events ?? {}) } };
  } catch {
    return DEFAULTS;
  }
}
export function setNotifyPrefs(p: NotifyPrefs) {
  localStorage.setItem(KEY, JSON.stringify(p));
}

export const canNotify = () => typeof window !== "undefined" && "Notification" in window;
export const notifyPermission = (): NotificationPermission | "unsupported" => (canNotify() ? Notification.permission : "unsupported");

let audio: HTMLAudioElement | null = null;
export function playNotifySound() {
  try {
    audio ??= new Audio("/sounds/notify.wav");
    audio.volume = 0.6;
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  } catch {
    /* no sound: fine */
  }
}

/** Show one alert: desktop notification (if allowed) plus the sound (if on). */
export function notify(type: AlertType, title: string, body: string, link?: string) {
  const p = notifyPrefs();
  if (!p.events[type]) return;
  if (p.sound) playNotifySound();
  if (notifyPermission() !== "granted") return;
  try {
    const n = new Notification(title, { body, icon: "/favicon.svg", tag: `${type}:${title}` });
    n.onclick = () => {
      window.focus();
      if (link) window.location.assign(link);
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker: the sound still played */
  }
}
