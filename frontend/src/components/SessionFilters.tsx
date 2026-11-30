"use client";

import clsx from "clsx";
import { useEffect, useState } from "react";
import { t } from "@/i18n/uz";
import { Dropdown, MenuItem } from "./Dropdown";
import { I } from "./icons";

const triggerCls = (active: boolean, open: boolean, disabled?: boolean) =>
  clsx(
    "flex h-12 w-full items-center gap-2.5 rounded-xl border bg-white px-3.5 text-left text-sm transition",
    disabled
      ? "cursor-not-allowed border-slate-200 opacity-50"
      : active
        ? "border-brand-300 bg-brand-50/50 text-brand-800"
        : "border-slate-200 text-ink-soft hover:border-slate-300",
    open && "border-brand-400 ring-4 ring-brand-100",
  );

function TriggerBody({ icon, label, open, active }: { icon: React.ReactNode; label: React.ReactNode; open: boolean; active: boolean }) {
  return (
    <>
      <span className={active ? "text-brand-600" : "text-slate-400"}>{icon}</span>
      <span className={clsx("min-w-0 flex-1 truncate", active && "font-semibold")}>{label}</span>
      <I.chevronDown className={clsx("h-4 w-4 shrink-0 text-ink-muted transition", open && "rotate-180")} />
    </>
  );
}

export type Option = { value: string; label: string };

/** Bitta yoki bir nechta qiymat tanlanadigan filtr. */
export function FilterSelect({
  icon,
  placeholder,
  allLabel,
  options,
  value,
  onChange,
  multiple,
}: {
  icon: React.ReactNode;
  placeholder: string;
  allLabel: string;
  options: Option[];
  value: string[];
  onChange: (v: string[]) => void;
  multiple?: boolean;
}) {
  const active = value.length > 0;
  const label = !active
    ? placeholder
    : value.length === 1
      ? options.find((o) => o.value === value[0])?.label || value[0]
      : t.teacher.selected(value.length);
  return (
    <Dropdown
      panelClassName="w-64"
      className={(open) => triggerCls(active, open)}
      trigger={(open) => <TriggerBody icon={icon} label={label} open={open} active={active} />}
    >
      {(close) => (
        <>
          <MenuItem active={!active} icon={<I.layers className="h-[18px] w-[18px]" />} onClick={() => { onChange([]); close(); }}>
            {allLabel}
          </MenuItem>
          {options.length > 0 && <div className="my-1 h-px bg-slate-100" />}
          {options.map((o) => {
            const on = value.includes(o.value);
            return (
              <MenuItem
                key={o.value}
                active={on}
                icon={
                  multiple ? (
                    <span className={clsx("grid h-[18px] w-[18px] place-items-center rounded-md border-2", on ? "border-brand-500 bg-brand-500 text-white" : "border-slate-300")}>
                      {on && <I.check className="h-3 w-3" />}
                    </span>
                  ) : (
                    <I.check className={clsx("h-[18px] w-[18px]", !on && "opacity-0")} />
                  )
                }
                onClick={() => {
                  if (multiple) onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value]);
                  else {
                    onChange(on ? [] : [o.value]);
                    close();
                  }
                }}
              >
                {o.label}
              </MenuItem>
            );
          })}
          {!options.length && <div className="px-3 py-2.5 text-sm text-ink-muted">{t.teacher.noOptions}</div>}
        </>
      )}
    </Dropdown>
  );
}

// ---------- Sana oralig'i ----------
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dmy = (s: string) => s.split("-").reverse().join(".");

function presets(): { key: keyof typeof t.teacher.presets; from: string; to: string }[] {
  const now = new Date();
  const back = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return [
    { key: "week", from: ymd(back(6)), to: ymd(now) },
    { key: "month", from: ymd(back(29)), to: ymd(now) },
    { key: "thisMonth", from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)) },
    { key: "prevMonth", from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)) },
  ];
}

export function DateRangeFilter({
  from,
  to,
  onChange,
  disabled,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  disabled?: boolean;
}) {
  const [df, setDf] = useState(from);
  const [dt, setDt] = useState(to);
  // Tashqaridan tozalanganda (masalan "Filtrlarni tozalash") maydonlar ham yangilansin
  useEffect(() => {
    setDf(from);
    setDt(to);
  }, [from, to]);
  const active = !disabled && Boolean(from || to);
  const label = !active ? t.teacher.dateRange : from && to ? `${dmy(from)} — ${dmy(to)}` : from ? `${dmy(from)} dan` : `${dmy(to)} gacha`;
  const input =
    "h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-ink outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100";
  return (
    <Dropdown
      disabled={disabled}
      title={disabled ? t.teacher.dateTodayHint : undefined}
      panelClassName="w-[300px] p-3"
      className={(open) => triggerCls(active, open, disabled)}
      trigger={(open) => <TriggerBody icon={<I.calendar className="h-5 w-5" />} label={label} open={open} active={active} />}
    >
      {(close) => (
        <div>
          <div className="grid grid-cols-2 gap-1.5">
            {presets().map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => { setDf(p.from); setDt(p.to); onChange(p.from, p.to); close(); }}
                className={clsx(
                  "rounded-xl px-3 py-2 text-left text-sm font-medium transition",
                  from === p.from && to === p.to ? "bg-brand-50 text-brand-700" : "bg-slate-50 text-ink-soft hover:bg-slate-100",
                )}
              >
                {t.teacher.presets[p.key]}
              </button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold text-ink-muted">
              {t.teacher.dateFrom}
              <input type="date" className={clsx(input, "mt-1")} value={df} max={dt || undefined} onChange={(e) => setDf(e.target.value)} />
            </label>
            <label className="text-xs font-semibold text-ink-muted">
              {t.teacher.dateTo}
              <input type="date" className={clsx(input, "mt-1")} value={dt} min={df || undefined} onChange={(e) => setDt(e.target.value)} />
            </label>
          </div>
          <div className="mt-3 flex justify-between gap-2">
            <button
              type="button"
              onClick={() => { setDf(""); setDt(""); onChange("", ""); close(); }}
              className="rounded-xl px-3 py-2 text-sm font-semibold text-ink-muted hover:bg-slate-100 hover:text-ink"
            >
              {t.teacher.clear}
            </button>
            <button
              type="button"
              onClick={() => { onChange(df, dt); close(); }}
              className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
            >
              {t.teacher.apply}
            </button>
          </div>
        </div>
      )}
    </Dropdown>
  );
}

// ---------- Eksport ----------
export function ExportMenu({
  kind,
  busy,
  onExport,
}: {
  kind: "xlsx" | "docx";
  busy: boolean;
  onExport: (scope: "current" | "all") => void;
}) {
  const xl = kind === "xlsx";
  return (
    <Dropdown
      align="right"
      panelClassName="w-72"
      disabled={busy}
      className={(open) =>
        clsx(
          "flex h-12 w-full items-center justify-center gap-2.5 whitespace-nowrap rounded-xl border px-3 text-sm font-bold transition disabled:opacity-60 sm:px-4",
          xl ? "border-emerald-200 bg-emerald-50/60 text-emerald-800 hover:bg-emerald-50" : "border-blue-200 bg-blue-50/60 text-blue-800 hover:bg-blue-50",
          open && (xl ? "ring-4 ring-emerald-100" : "ring-4 ring-blue-100"),
        )
      }
      trigger={(open) => (
        <>
          {xl ? <I.excel className="h-6 w-6" /> : <I.word className="h-6 w-6" />}
          {xl ? "Excel (XLSX)" : "Word (DOCX)"}
          <I.chevronDown className={clsx("h-4 w-4 transition", open && "rotate-180")} />
        </>
      )}
    >
      {(close) => (
        <>
          <MenuItem icon={<I.filter className="h-[18px] w-[18px]" />} hint={t.teacher.exportCurrentHint} onClick={() => { close(); onExport("current"); }}>
            {t.teacher.exportCurrent}
          </MenuItem>
          <MenuItem icon={<I.layers className="h-[18px] w-[18px]" />} hint={t.teacher.exportAllHint} onClick={() => { close(); onExport("all"); }}>
            {t.teacher.exportAll}
          </MenuItem>
        </>
      )}
    </Dropdown>
  );
}
