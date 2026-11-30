"use client";

import clsx from "clsx";
import { t } from "@/i18n/uz";
import { fmtClock, fmtDuration } from "@/lib/time";

export interface FeedItem {
  id: string;
  type: string;
  severity: "info" | "warning" | "critical";
  direction?: string | null;
  startedAt: number;
  endedAt?: number | null;
  thumb?: string | null;
  source?: string;
  text?: string;
}

export function eventTitle(type: string, direction?: string | null): string {
  const base = t.events[type] || type;
  if (direction && type === "look_side") return `${base} (${t.direction[direction] || direction})`;
  if (direction && type === "frequent_glance") return `${base} (${t.direction[direction] || direction})`;
  return base;
}

export function EventFeed({ items, now, onOpen }: { items: FeedItem[]; now: number; onOpen?: (it: FeedItem) => void }) {
  if (!items.length) return <div className="py-10 text-center text-sm text-ink-muted">{t.live.noEvents}</div>;
  return (
    <ul className="space-y-2">
      {items.map((it) => {
        const open = !it.endedAt;
        const dur = (it.endedAt ?? now) - it.startedAt;
        return (
          <li
            key={it.id}
            onClick={() => onOpen?.(it)}
            className={clsx(
              "flex cursor-default gap-3 rounded-xl border p-2.5",
              it.severity === "critical" ? "border-red-200 bg-red-50/60" : it.severity === "warning" ? "border-amber-200 bg-amber-50/60" : "border-slate-200 bg-white",
              onOpen && "cursor-pointer hover:brightness-95",
            )}
          >
            {it.thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={it.thumb} alt="" className="h-12 w-16 shrink-0 rounded-lg object-cover" />
            ) : (
              <div className={clsx("h-12 w-1.5 shrink-0 rounded-full", it.severity === "critical" ? "bg-red-500" : it.severity === "warning" ? "bg-amber-400" : "bg-slate-300")} />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-ink-muted">{fmtClock(it.startedAt)}</span>
                {open && <span className="h-2 w-2 animate-pulse2 rounded-full bg-red-500" />}
              </div>
              <div className="truncate text-sm font-semibold text-ink">{it.text || eventTitle(it.type, it.direction)}</div>
              {dur > 0 && <div className="text-xs text-ink-muted">{fmtDuration(dur)}</div>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function ScoreGauge({ value }: { value: number }) {
  const color = value >= 60 ? "#DC2626" : value >= 30 ? "#F59E0B" : "#10B981";
  const R = 34;
  const C = 2 * Math.PI * R;
  return (
    <div className="flex items-center gap-4">
      <svg width="88" height="88" viewBox="0 0 88 88" className="-rotate-90">
        <circle cx="44" cy="44" r={R} fill="none" stroke="#E2E8F0" strokeWidth="9" />
        <circle cx="44" cy="44" r={R} fill="none" stroke={color} strokeWidth="9" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - Math.min(value, 100) / 100)} style={{ transition: "stroke-dashoffset .5s" }} />
      </svg>
      <div>
        <div className="text-3xl font-extrabold tabular-nums" style={{ color }}>{value.toFixed(0)}</div>
        <div className="text-xs text-ink-muted">/ 100</div>
      </div>
    </div>
  );
}
