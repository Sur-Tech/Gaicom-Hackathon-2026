export { formatCents as money } from "../shared/pricing";

export function clock(t: number | null | undefined): string {
  if (t == null) return "—";
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** "in 4 min", "now", "3 min ago" */
export function relative(t: number | null | undefined, now: number): string {
  if (t == null) return "";
  const m = Math.round((t - now) / 60_000);
  if (m === 0) return "now";
  return m > 0 ? `in ${m} min` : `${-m} min ago`;
}

export function minutesUntil(t: number | null | undefined, now: number): number | null {
  if (t == null) return null;
  return Math.max(0, Math.round((t - now) / 60_000));
}

export function newKey(): string {
  return crypto.randomUUID();
}

export const STATUS_LABEL: Record<string, string> = {
  confirmed: "Received",
  scheduled: "Queued",
  preparing: "Preparing",
  baking: "In the oven",
  ready: "Ready for pickup",
  completed: "Picked up",
  cancelled: "Cancelled",
};
