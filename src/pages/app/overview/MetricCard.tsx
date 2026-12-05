// Adapted from TailAdmin's metric-card (MIT, see LICENSE-TailAdmin.md): glass panel, red icon tile.
import type { ReactNode } from "react";

export function MetricCard({ icon, title, value, hint, className = "" }: { icon: ReactNode; title: string; value: string; hint?: string; className?: string }) {
  return (
    <div className={`glass-card p-5 md:p-6 ${className}`}>
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">{icon}</div>
      <div className="mt-5">
        <span className="text-sm text-fg-2">{title}</span>
        <p className="mt-2 text-title-sm font-bold text-fg">{value}</p>
        {hint && <span className="mt-1 block text-xs text-fg-3">{hint}</span>}
      </div>
    </div>
  );
}
