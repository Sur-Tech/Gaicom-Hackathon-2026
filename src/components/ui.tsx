// Small shared UI kit for the app: icons, layout pieces, async helpers, formatting.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowDown, ArrowUp, BarChart3, Bell, Bot, Briefcase, Building2, CalendarDays, Car, Check, CheckSquare, ChefHat, ChevronRight,
  ClipboardList, Clock, CreditCard, Download, FilePlus2, FileText, Grid3x3, Hammer, HardHat, House, Inbox, KanbanSquare, LayoutDashboard, Loader2,
  Lock, LogOut, Mail, Megaphone, MessageCircle, Package, Phone, Pizza, Plus, Receipt, Scissors, Search, Send, Settings, ShoppingBag, Sparkles,
  Store, Sun, Trash2, TrendingUp, Upload, Users, UtensilsCrossed, Wallet, Workflow, Wrench, X, ArrowLeft, ArrowRight, ChevronLeft, MapPin, Pencil, PhoneCall, Printer, User, UserMinus, Mic, MicOff, Volume2, VolumeX, Square, Cloud, CloudSun, CloudFog, CloudDrizzle, CloudRain, CloudSnow, CloudLightning, Lightbulb, BellRing, Undo2, type LucideIcon,
} from "lucide-react";
import { useDialog } from "./useDialog";
import { freshHeaders } from "../api";

const ICONS: Record<string, LucideIcon> = {
  AlertTriangle, ArrowDown, ArrowUp, BarChart3, Bell, Bot, Briefcase, Building2, CalendarDays, Car, Check, CheckSquare, ChefHat, ChevronRight,
  ClipboardList, Clock, CreditCard, Download, FilePlus2, FileText, Grid3x3, Hammer, HardHat, House, Inbox, KanbanSquare, LayoutDashboard, Loader2,
  Lock, LogOut, Mail, Megaphone, MessageCircle, Package, Phone, Pizza, Plus, Receipt, Scissors, Search, Send, Settings, ShoppingBag, Sparkles,
  Store, Sun, Trash2, TrendingUp, Upload, Users, UtensilsCrossed, Wallet, Workflow, Wrench, X, ArrowLeft, ArrowRight, ChevronLeft, MapPin, Pencil, PhoneCall, Printer, User, UserMinus, Mic, MicOff, Volume2, VolumeX, Square,
  Cloud, CloudSun, CloudFog, CloudDrizzle, CloudRain, CloudSnow, CloudLightning, Lightbulb, BellRing, Undo2,
};

/** Set the browser-tab title while a page is shown. */
export function useDocumentTitle(title: string) {
  useEffect(() => { document.title = title; }, [title]);
}

export function Icon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const C = ICONS[name] ?? Sparkles;
  return <C size={size} className={className} aria-hidden="true" strokeWidth={1.9} />;
}

export function PageHeader({ title, subtitle, icon, actions }: { title: string; subtitle?: ReactNode; icon?: string; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        {icon && <span className="page-icon"><Icon name={icon} size={20} /></span>}
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="sub">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className = "", pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`ui-card ${className}`}>
      {(title || actions) && (
        <div className="ui-card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="ui-card-actions">{actions}</div>}
        </div>
      )}
      <div className={pad ? "ui-card-body" : ""}>{children}</div>
    </section>
  );
}

export function Empty({ icon = "Sparkles", title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name={icon} size={22} /></span>
      <b>{title}</b>
      {children && <div className="muted small">{children}</div>}
    </div>
  );
}

export function Badge({ tone = "gray", children }: { tone?: "gray" | "green" | "amber" | "red" | "blue" | "violet"; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="spinner" role="status">
      <Loader2 size={18} className="spin" aria-hidden="true" /> <span>{label}</span>
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <div className="note note-error" role="alert">
      <AlertTriangle size={16} aria-hidden="true" /> <span>{error}</span>
    </div>
  );
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "ok"; children: ReactNode }) {
  return <div className={`note note-${tone}`}><div>{children}</div></div>;
}

/** Shown wherever an AI feature is used but no API key is configured. */
export function AiOffNote({ available }: { available: boolean }) {
  if (available) return null;
  return (
    <Note tone="warn">
      <b>AI is not connected on this server.</b> The administrator needs to set <code>GEMINI_API_KEY</code> or <code>GROQ_API_KEY</code>. Everything else here still works.
    </Note>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <div className="ui-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`ui-modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="ui-modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="ui-modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, help, children, required }: { label: string; help?: ReactNode; children: ReactNode; required?: boolean }) {
  return (
    <label className="ui-field">
      <span className="ui-label">{label}{required && <span className="req" aria-hidden="true"> *</span>}</span>
      {children}
      {help && <span className="ui-help">{help}</span>}
    </label>
  );
}

/** Load data from the API with loading/error state and a reload function. */
export function useLoad<T>(url: string | null): { data: T | null; error: string | null; loading: boolean; reload: () => void; setData: (d: T) => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!url);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    setLoading(true);
    fetch(url, { credentials: "same-origin", headers: freshHeaders() })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error ?? `Request failed (${r.status})`);
        return body as T;
      })
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [url, n]);
  return { data, error, loading, reload: useCallback(() => setN((x) => x + 1), []), setData };
}

/** Run an async action with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

// ---------- formatting ----------

export function money(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function dateTime(t: number | null | undefined, tz?: string): string {
  if (t == null) return "—";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(t);
}

export function dateOnly(t: number | null | undefined, tz?: string): string {
  if (t == null) return "—";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: tz }).format(t);
}

export function timeOnly(t: number | null | undefined, tz?: string): string {
  if (t == null) return "—";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(t);
}

export function ago(t: number, now = Date.now()): string {
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** Local "YYYY-MM-DD" for a time in a time zone. */

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
