"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { I } from "@/components/icons";
import { BulkRetakeModal } from "@/components/BulkRetakeModal";
import { NewSessionModal } from "@/components/SessionForm";
import { DateRangeFilter, ExportMenu, FilterSelect } from "@/components/SessionFilters";
import { SessionTable } from "@/components/SessionTable";
import { ErrorBox, PageLoader, useToast } from "@/components/ui";
import { t } from "@/i18n";
import { api, downloadFile, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { tzOffsetMin } from "@/lib/time";
import type { ExamSession, SessionStatus } from "@/lib/types";

type Tab = "today" | "upcoming" | "past" | "all";

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: "all", get label() { return t.teacher.all; }, icon: <I.layers className="h-5 w-5" /> },
  { key: "today", get label() { return t.teacher.today; }, icon: <I.calendar className="h-5 w-5" /> },
  { key: "upcoming", get label() { return t.teacher.upcoming; }, icon: <I.calendar className="h-5 w-5" /> },
  { key: "past", get label() { return t.teacher.past; }, icon: <I.clock className="h-5 w-5" /> },
];

// Filtrlar "Filtrlar" (tozalash) tugmasi bosilmaguncha saqlanib turadi.
const FILTERS_KEY = "teacher.sessionFilters";

const STATUS_ORDER: SessionStatus[] = ["scheduled", "waiting", "in_progress", "finished", "graded", "cancelled"];

interface FilterOptions {
  groups: { id: string; name: string }[];
  subjects: string[];
}

function StatCard({
  icon,
  iconCls,
  value,
  label,
  aside,
}: {
  icon: React.ReactNode;
  iconCls: string;
  value: number;
  label: string;
  aside: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-slate-200/60 bg-white px-3.5 py-3.5 shadow-[0_8px_30px_-12px_rgba(15,27,61,0.12)] sm:gap-4 sm:px-5 sm:py-4">
      <span className={clsx("grid h-11 w-11 shrink-0 place-items-center rounded-full sm:h-14 sm:w-14 [&>svg]:h-6 [&>svg]:w-6 sm:[&>svg]:h-7 sm:[&>svg]:w-7", iconCls)}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-2xl font-extrabold leading-none tabular-nums text-ink sm:text-[28px]">{value}</div>
        <div className="mt-1.5 truncate text-[13px] text-ink-muted sm:text-[15px]">{label}</div>
      </div>
      <span className="hidden sm:contents">{aside}</span>
    </div>
  );
}

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

export default function TeacherHome() {
  const { ready, user } = useRequireRole(["teacher", "admin"]);
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("all");
  const [open, setOpen] = useState(false);
  const [retakeOpen, setRetakeOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [groups, setGroups] = useState<string[]>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [restored, setRestored] = useState(false);
  // Saqlangan filtrlar tiklanadi (o'quvchi sahifasidan qaytilganda ham saqlanib qoladi).
  // Guruhlar sahifasidan /teacher?group=<id> bilan kelinsa, shu guruh filtri qo'yiladi.
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(FILTERS_KEY) || "null");
      if (s && typeof s === "object") {
        if (TABS.some((x) => x.key === s.tab)) setTab(s.tab);
        if (typeof s.dateFrom === "string") setDateFrom(s.dateFrom);
        if (typeof s.dateTo === "string") setDateTo(s.dateTo);
        if (Array.isArray(s.groups)) setGroups(s.groups);
        if (Array.isArray(s.subjects)) setSubjects(s.subjects);
        if (Array.isArray(s.statuses)) setStatuses(s.statuses);
      }
    } catch {}
    const g = new URLSearchParams(window.location.search).get("group");
    if (g) { setGroups([g]); setTab("all"); }
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({ tab, dateFrom, dateTo, groups, subjects, statuses }));
    } catch {}
  }, [restored, tab, dateFrom, dateTo, groups, subjects, statuses]);

  const useDates = tab !== "today";
  const qs = useMemo(() => {
    const p = new URLSearchParams({ scope: tab, tz_offset_min: String(tzOffsetMin()) });
    if (useDates && dateFrom) p.set("date_from", dateFrom);
    if (useDates && dateTo) p.set("date_to", dateTo);
    if (groups[0]) p.set("group_id", groups[0]);
    if (subjects[0]) p.set("subject", subjects[0]);
    if (statuses.length) p.set("status", statuses.join(","));
    return p.toString();
  }, [tab, useDates, dateFrom, dateTo, groups, subjects, statuses]);

  const { data, error, isLoading, mutate } = useSWR<ExamSession[]>(ready && restored ? `/teacher/sessions?${qs}` : null, fetcher, {
    refreshInterval: 5000,
    keepPreviousData: true,
  });
  const { data: opts } = useSWR<FilterOptions>(ready ? "/teacher/sessions/filters" : null, fetcher, { refreshInterval: 60000 });
  const { data: gv, mutate: mutateGv } = useSWR<{ hidden: boolean }>(ready ? "/teacher/grade-visibility" : null, fetcher);
  const [gvBusy, setGvBusy] = useState(false);
  const gradesHidden = !!gv?.hidden;
  const toggleGrades = async () => {
    if (!gv || gvBusy) return;
    setGvBusy(true);
    try {
      const r = await api<{ hidden: boolean }>("/teacher/grade-visibility", { method: "PUT", body: { hidden: !gradesHidden } });
      await mutateGv(r, { revalidate: false });
      toast(r.hidden ? t.teacher.grades.nowHidden : t.teacher.grades.nowVisible, "ok");
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setGvBusy(false);
    }
  };

  const rows = data || [];
  const stats = useMemo(() => {
    const c = (s: SessionStatus[]) => rows.filter((r) => s.includes(r.status)).length;
    return {
      total: rows.length,
      done: c(["finished", "graded"]),
      active: c(["waiting", "in_progress"]),
      cancelled: c(["cancelled"]),
    };
  }, [rows]);

  const activeFilters = (useDates && (dateFrom || dateTo) ? 1 : 0) + groups.length + subjects.length + (statuses.length ? 1 : 0);
  const clearFilters = () => {
    setDateFrom("");
    setDateTo("");
    setGroups([]);
    setSubjects([]);
    setStatuses([]);
  };

  const doExport = async (fmt: "xlsx" | "docx", scope: "current" | "all") => {
    setExporting(true);
    try {
      const q = scope === "all" ? new URLSearchParams({ scope: "all", tz_offset_min: String(tzOffsetMin()) }).toString() : qs;
      await downloadFile(`/teacher/sessions/export?fmt=${fmt}&${q}`, `suhbatlar.${fmt}`);
    } catch (e) {
      toast(`${t.teacher.exportFailed}: ${errMsg(e)}`, "err");
    } finally {
      setExporting(false);
    }
  };

  if (!ready) return <PageLoader />;

  const pill = (cls: string, v: number) => (
    <span className={clsx("shrink-0 rounded-full px-3 py-1 text-sm font-bold tabular-nums", cls)}>{v}%</span>
  );

  return (
    <AppShell wide>
      <div className="relative">
        {/* Fon bezagi */}
        <div aria-hidden className="pointer-events-none absolute -top-28 left-[28%] h-[300px] w-[620px] rotate-[-8deg] rounded-[50%] bg-gradient-to-r from-brand-100/70 via-cyan-50/60 to-transparent blur-3xl" />

        {/* Sarlavha */}
        <div className="relative mb-7 flex flex-wrap items-center justify-between gap-4 pt-2">
          <div className="flex items-center gap-5">
            <span className="grid h-16 w-16 place-items-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100">
              <I.chat className="h-8 w-8" />
            </span>
            <div>
              <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-[38px]">{t.teacher.title}</h1>
              <p className="mt-1 text-base text-ink-muted sm:text-lg">{t.teacher.subtitle}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={!gradesHidden}
              onClick={toggleGrades}
              disabled={!gv || gvBusy}
              title={gradesHidden ? t.teacher.grades.hiddenHint : t.teacher.grades.visibleHint}
              className={clsx(
                "inline-flex h-14 items-center gap-3 rounded-2xl border bg-white px-5 text-lg font-bold shadow-sm transition focus:outline-none focus-visible:ring-4 disabled:opacity-60",
                gradesHidden
                  ? "border-amber-200 text-amber-700 hover:bg-amber-50 focus-visible:ring-amber-200"
                  : "border-brand-200 text-brand-700 hover:border-brand-300 hover:bg-brand-50 focus-visible:ring-brand-200",
              )}
            >
              {gradesHidden ? <I.eyeOff className="h-5 w-5" /> : <I.eye className="h-5 w-5" />}
              {gradesHidden ? t.teacher.grades.hidden : t.teacher.grades.visible}
              <span
                aria-hidden
                className={clsx(
                  "relative ml-1 inline-flex h-6 w-11 shrink-0 rounded-full transition-colors",
                  gradesHidden ? "bg-slate-300" : "bg-brand-500",
                )}
              >
                <span
                  className={clsx(
                    "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
                    gradesHidden ? "left-0.5" : "left-[22px]",
                  )}
                />
              </span>
            </button>
            <button
              type="button"
              onClick={() => setRetakeOpen(true)}
              className="inline-flex h-14 items-center gap-2.5 rounded-2xl border border-brand-200 bg-white px-6 text-lg font-bold text-brand-700 shadow-sm transition hover:border-brand-300 hover:bg-brand-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-200"
            >
              <I.calendar className="h-5 w-5" />
              {t.teacher.bulkRetake.button}
            </button>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="inline-flex h-14 items-center gap-2.5 rounded-2xl bg-gradient-to-r from-brand-500 to-brand-700 px-7 text-lg font-bold text-white shadow-lg shadow-brand-600/25 transition hover:shadow-xl hover:shadow-brand-600/30 hover:brightness-105 focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-200"
            >
              <I.plus className="h-5 w-5" />
              {t.teacher.newSession}
            </button>
          </div>
        </div>

        {/* Tablar */}
        <div className="relative mb-5 grid grid-cols-4 gap-1 rounded-2xl bg-slate-100/90 p-1.5 sm:flex sm:w-fit">
          {TABS.map((x) => (
            <button
              key={x.key}
              type="button"
              onClick={() => setTab(x.key)}
              className={clsx(
                "flex items-center justify-center gap-2.5 whitespace-nowrap rounded-xl px-2 py-2.5 text-sm font-semibold transition sm:px-5 sm:text-base",
                tab === x.key ? "bg-white text-brand-700 shadow-sm ring-1 ring-brand-200" : "text-ink-soft hover:text-ink",
              )}
            >
              <span className={clsx("hidden sm:inline", tab === x.key ? "text-brand-600" : "text-ink-muted")}>{x.icon}</span>
              {x.label}
            </button>
          ))}
        </div>

        {/* Statistika */}
        <div className="relative mb-5 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <StatCard
            icon={<I.chat className="h-7 w-7" />}
            iconCls="bg-brand-50 text-brand-600"
            value={stats.total}
            label={t.teacher.stats.total}
            aside={<I.bars className="h-7 w-7 shrink-0 text-brand-400" />}
          />
          <StatCard
            icon={<I.check className="h-7 w-7" />}
            iconCls="bg-emerald-50 text-emerald-600"
            value={stats.done}
            label={t.teacher.stats.done}
            aside={pill("bg-emerald-50 text-emerald-700", pct(stats.done, stats.total))}
          />
          <StatCard
            icon={<I.clock className="h-7 w-7" />}
            iconCls="bg-amber-50 text-amber-500"
            value={stats.active}
            label={t.teacher.stats.active}
            aside={pill("bg-amber-50 text-amber-600", pct(stats.active, stats.total))}
          />
          <StatCard
            icon={<I.xCircle className="h-7 w-7" />}
            iconCls="bg-red-50 text-red-500"
            value={stats.cancelled}
            label={t.teacher.stats.cancelled}
            aside={pill("bg-red-50 text-red-600", pct(stats.cancelled, stats.total))}
          />
        </div>

        {/* Filtrlar */}
        <div className="relative mb-5 flex flex-col gap-3 rounded-2xl border border-slate-200/60 bg-white/80 p-3 shadow-[0_8px_30px_-16px_rgba(15,27,61,0.12)] backdrop-blur xl:flex-row xl:items-center">
          <button
            type="button"
            onClick={clearFilters}
            disabled={!activeFilters}
            title={activeFilters ? t.teacher.clearFilters : undefined}
            className={clsx(
              "flex h-12 shrink-0 items-center gap-2.5 self-start rounded-xl px-4 text-base font-bold transition xl:self-auto",
              activeFilters ? "bg-brand-50 text-brand-700 hover:bg-brand-100" : "cursor-default bg-slate-50 text-ink",
            )}
          >
            <I.filter className={clsx("h-5 w-5", activeFilters ? "text-brand-600" : "text-brand-500")} />
            {t.teacher.filters}
            {activeFilters > 0 && (
              <span className="grid h-6 min-w-6 place-items-center rounded-full bg-brand-600 px-1.5 text-xs text-white">{activeFilters}</span>
            )}
            {activeFilters > 0 && <I.xCircle className="h-4 w-4 opacity-70" />}
          </button>

          <div className="grid min-w-0 flex-1 grid-cols-2 gap-3 lg:grid-cols-[1.25fr_1fr_1.25fr_1fr]">
            <DateRangeFilter
              from={dateFrom}
              to={dateTo}
              disabled={!useDates}
              onChange={(a, b) => {
                setDateFrom(a);
                setDateTo(b);
              }}
            />
            <FilterSelect
              icon={<I.users className="h-5 w-5" />}
              placeholder={t.teacher.group}
              allLabel={t.teacher.allGroups}
              options={(opts?.groups || []).map((g) => ({ value: g.id, label: g.name }))}
              value={groups}
              onChange={setGroups}
            />
            <FilterSelect
              icon={<I.book className="h-5 w-5" />}
              placeholder={t.teacher.subject}
              allLabel={t.teacher.allSubjects}
              options={(opts?.subjects || []).map((s) => ({ value: s, label: s }))}
              value={subjects}
              onChange={setSubjects}
            />
            <FilterSelect
              multiple
              icon={<I.pulse className="h-5 w-5" />}
              placeholder={t.teacher.status}
              allLabel={t.teacher.allStatuses}
              options={STATUS_ORDER.map((s) => ({ value: s, label: t.status[s] }))}
              value={statuses}
              onChange={setStatuses}
            />
          </div>

          <div className="hidden h-9 w-px bg-slate-200 xl:block" aria-hidden />
          <div className="grid shrink-0 grid-cols-2 gap-3 xl:flex">
            <ExportMenu kind="xlsx" busy={exporting} onExport={(s) => doExport("xlsx", s)} />
            <ExportMenu kind="docx" busy={exporting} onExport={(s) => doExport("docx", s)} />
          </div>
        </div>

        {error && (
          <div className="mb-4">
            <ErrorBox>{errMsg(error)}</ErrorBox>
          </div>
        )}

        {/* Jadval */}
        <div className="relative overflow-hidden rounded-2xl border border-slate-200/60 bg-white shadow-[0_10px_40px_-16px_rgba(15,27,61,0.14)]">
          {isLoading && !data ? (
            <PageLoader />
          ) : (
            <SessionTable
              rows={rows}
              onChanged={() => mutate()}
              emptyText={activeFilters ? t.teacher.emptyFiltered : t.teacher.emptyTab}
            />
          )}
        </div>
      </div>
      <NewSessionModal open={open} onClose={() => setOpen(false)} onCreated={() => mutate()} asAdmin={user?.role === "admin"} />
      <BulkRetakeModal open={retakeOpen} onClose={() => setRetakeOpen(false)} groupId={groups[0]} onDone={() => mutate()} />
    </AppShell>
  );
}
