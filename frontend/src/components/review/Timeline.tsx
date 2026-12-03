"use client";

import clsx from "clsx";
import { useState } from "react";
import { t } from "@/i18n";
import { fmtDuration, fmtOffset } from "@/lib/time";
import type { EventRow, MarkerRow, Question } from "@/lib/types";
import { eventTitle } from "@/components/exam/EventFeed";

const SEV_COLOR = { critical: "#DC2626", warning: "#F59E0B", info: "#94A3B8" } as const;

interface Hover {
  x: number;
  text: string;
}

/** Videoning ostidagi vaqt chizig'i: hodisalar (darajasi bo'yicha), savol markerlari va bookmark'lar. */
export function Timeline({
  durationMs,
  events,
  markers,
  questions,
  currentMs,
  onSeek,
}: {
  durationMs: number;
  events: EventRow[];
  markers: MarkerRow[];
  questions: Question[];
  currentMs: number;
  onSeek: (ms: number) => void;
}) {
  const [hover, setHover] = useState<Hover | null>(null);
  const dur = Math.max(durationMs, 1000);
  const pct = (ms: number) => `${Math.min(100, Math.max(0, (ms / dur) * 100))}%`;
  const qIndex = Object.fromEntries(questions.map((q, i) => [q.id, i + 1]));
  const ticks = Array.from({ length: 6 }, (_, i) => (dur / 5) * i);

  const click = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onSeek(((e.clientX - r.left) / r.width) * dur);
  };

  return (
    <div className="select-none">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        {/* markerlar qatori */}
        <div className="relative h-7">
          {markers.map((m) =>
            m.offset_ms === null ? null : (
              <button
                key={m.id}
                className={clsx(
                  "absolute top-0 flex h-6 min-w-6 -translate-x-1/2 items-center justify-center rounded-md px-1 text-[11px] font-bold text-white shadow ring-2 ring-white",
                  m.kind === "question" ? "bg-brand-600" : "bg-violet-600",
                )}
                style={{ left: pct(m.offset_ms) }}
                onClick={() => onSeek(Math.max(0, m.offset_ms! - 1000))}
                onMouseEnter={(e) =>
                  setHover({
                    x: (e.currentTarget.offsetLeft),
                    text: `${fmtOffset(m.offset_ms)} — ${m.kind === "question" ? `${t.review.questionMarker} ${qIndex[m.question_id || ""] ?? ""}` : `${t.review.bookmarkMarker}${m.note ? `: ${m.note}` : ""}`}`,
                  })
                }
              >
                {m.kind === "question" ? `S${qIndex[m.question_id || ""] ?? ""}` : "★"}
              </button>
            ),
          )}
        </div>
        {/* hodisalar qatori */}
        <div className="relative h-9 cursor-pointer overflow-hidden rounded-lg bg-slate-100" onClick={click}>
          {events.map((e) =>
            e.offset_ms === null ? null : (
              <div
                key={e.id}
                className="absolute top-1 h-7 rounded-[4px] ring-2 ring-slate-100"
                style={{
                  left: pct(e.offset_ms),
                  width: `max(6px, ${(Math.max(e.duration_ms, 0) / dur) * 100}%)`,
                  background: SEV_COLOR[e.severity],
                  opacity: e.label === "false_positive" ? 0.3 : 1,
                }}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSeek(Math.max(0, e.offset_ms! - 2000));
                }}
                onMouseEnter={(ev) =>
                  setHover({
                    x: (ev.currentTarget as HTMLDivElement).offsetLeft,
                    text: `${fmtOffset(e.offset_ms)} — ${eventTitle(e.type, e.direction)}${e.duration_ms ? `, ${fmtDuration(e.duration_ms)}` : ""}`,
                  })
                }
              />
            ),
          )}
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-ink" style={{ left: pct(currentMs) }} />
        </div>
        {hover && (
          <div className="pointer-events-none absolute -top-8 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-white shadow" style={{ left: hover.x }}>
            {hover.text}
          </div>
        )}
      </div>
      <div className="relative mt-1 h-4 text-[11px] text-ink-muted">
        {ticks.map((ms) => (
          <span key={ms} className="absolute -translate-x-1/2 tabular-nums" style={{ left: pct(ms) }}>{fmtOffset(ms)}</span>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-ink-soft">
        <Legend color={SEV_COLOR.critical} label={t.severity.critical} />
        <Legend color={SEV_COLOR.warning} label={t.severity.warning} />
        <Legend color={SEV_COLOR.info} label={t.severity.info} />
        <Legend color="#0E9484" label={t.review.questionMarker} square />
        <Legend color="#7C3AED" label={t.review.bookmarkMarker} square />
      </div>
    </div>
  );
}

function Legend({ color, label, square }: { color: string; label: string; square?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={clsx("inline-block h-3", square ? "w-3 rounded" : "w-5 rounded-[3px]")} style={{ background: color }} />
      {label}
    </span>
  );
}

// ---------------- Qarash xaritasi ----------------
const ROWS = [
  { key: "up", get label() { return t.review.gazeRows.up; } },
  { key: "left", get label() { return t.review.gazeRows.left; } },
  { key: "center", get label() { return t.review.gazeRows.center; } },
  { key: "right", get label() { return t.review.gazeRows.right; } },
  { key: "down", get label() { return t.review.gazeRows.down; } },
  { key: "none", get label() { return t.review.gazeRows.none; } },
] as const;

function dirOf(e: EventRow): string | null {
  if (e.type === "look_side") return e.direction || "left";
  if (e.type === "look_down") return "down";
  if (e.type === "look_up") return "up";
  if (e.type === "no_face") return "none";
  return null;
}

/** Vaqt bo'yicha qarash yo'nalishi (hodisalardan tiklanadi; qolgan vaqt — markaz). Bitta seriya, pog'onali chiziq. */
export function GazeMap({ durationMs, events, onSeek }: { durationMs: number; events: EventRow[]; onSeek: (ms: number) => void }) {
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const W = 1000;
  const rowH = 26;
  const padL = 70;
  const H = ROWS.length * rowH + 10;
  const dur = Math.max(durationMs, 1000);
  const x = (ms: number) => padL + (Math.min(Math.max(ms, 0), dur) / dur) * (W - padL - 10);
  const y = (k: string) => ROWS.findIndex((r) => r.key === k) * rowH + rowH / 2 + 4;

  const segs = events
    .map((e) => ({ e, d: dirOf(e) }))
    .filter((s): s is { e: EventRow; d: string } => !!s.d && s.e.offset_ms !== null && s.e.label !== "false_positive")
    .sort((a, b) => a.e.offset_ms! - b.e.offset_ms!);

  // pog'onali chiziq nuqtalari
  const pts: [number, number][] = [[x(0), y("center")]];
  let cursor = 0;
  for (const { e, d } of segs) {
    const s = Math.max(e.offset_ms!, cursor);
    const en = Math.max(s, e.offset_ms! + e.duration_ms);
    pts.push([x(s), y("center")], [x(s), y(d)], [x(en), y(d)], [x(en), y("center")]);
    cursor = en;
  }
  pts.push([x(dur), y("center")]);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" onMouseLeave={() => setHover(null)}>
        {ROWS.map((r) => (
          <g key={r.key}>
            <line x1={padL} x2={W - 10} y1={y(r.key)} y2={y(r.key)} stroke="#E2E8F0" strokeWidth="1" />
            <text x={padL - 8} y={y(r.key) + 4} textAnchor="end" fontSize="12" fill="#64748B">{r.label}</text>
          </g>
        ))}
        <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke="#0E9484" strokeWidth="2" strokeLinejoin="round" />
        {segs.map(({ e, d }) => (
          <rect
            key={e.id}
            x={x(e.offset_ms!) - 4}
            y={y(d) - 10}
            width={Math.max(x(e.offset_ms! + e.duration_ms) - x(e.offset_ms!), 0) + 8}
            height={20}
            fill="transparent"
            className="cursor-pointer"
            onClick={() => onSeek(Math.max(0, e.offset_ms! - 2000))}
            onMouseEnter={() =>
              setHover({ x: (x(e.offset_ms!) / W) * 100, y: y(d), text: `${fmtOffset(e.offset_ms)} — ${eventTitle(e.type, e.direction)}, ${fmtDuration(e.duration_ms)}` })
            }
          />
        ))}
      </svg>
      {hover && (
        <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-white shadow" style={{ left: `${hover.x}%`, top: `${(hover.y / H) * 100}%` }}>
          {hover.text}
        </div>
      )}
    </div>
  );
}
