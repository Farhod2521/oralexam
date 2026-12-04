"use client";

import clsx from "clsx";
import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR from "swr";
import type { GroupStudent, TeacherGroup } from "@/lib/types";
import { AppShell, PageTitle } from "@/components/AppShell";
import { I } from "@/components/icons";
import { Card, ErrorBox, PageLoader, Toggle, useToast, Input, Button } from "@/components/ui";
import { t } from "@/i18n";
import { api, downloadFile, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";

const localInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const SLOT_MIN = 15;
const slotLabel = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth()+1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const isoOrNull = (v?: string) => (v ? new Date(v).toISOString() : null);

export default function TeacherGroupsPage() {
  const { ready } = useRequireRole(["teacher", "admin"]);
  const { data, error, mutate } = useSWR<TeacherGroup[]>(ready ? "/teacher/groups" : null, fetcher, { refreshInterval: 15000 });
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [students, setStudents] = useState<Record<string, GroupStudent[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [times, setTimes] = useState<Record<string, { start: string; end: string }>>({});
  useEffect(() => { if (data) setTimes(Object.fromEntries(data.map((g) => [g.id, { start: localInput(g.teacherless_start_at), end: localInput(g.teacherless_end_at) }]))); }, [data]);
  const showStudents = async (id: string) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    if (!students[id]) await loadStudents(id);
  };
  const loadStudents = async (id: string) => {
    try { const rows = await api<GroupStudent[]>(`/teacher/groups/${id}/students`); setStudents((x) => ({ ...x, [id]: rows })); } catch (e) { toast(errMsg(e), "err"); }
  };
  // Boshlanish kiritilsa, tugash = boshlanish + (topshirmagan talabalar × 15 daqiqa)
  const setStart = (g: TeacherGroup, start: string) => setTimes((x) => {
    const n = Math.max(1, g.active_count - g.submitted_count);
    const end = start ? localInput(new Date(new Date(start).getTime() + n * SLOT_MIN * 60000).toISOString()) : (x[g.id]?.end || "");
    return { ...x, [g.id]: { start, end } };
  });
  const unlinkTg = async (groupId: string, u: GroupStudent) => {
    if (!confirm(`${u.full_name}: Telegram bog'lanishini bekor qilasizmi? Keyin talaba qaytadan ro'yxatdan o'tadi.`)) return;
    try { await api(`/teacher/students/${u.id}/telegram`, { method: "DELETE" }); await loadStudents(groupId); toast(t.app.saved); } catch (e) { toast(errMsg(e), "err"); }
  };
  const toggle = async (g: TeacherGroup, enabled: boolean) => {
    const tm = times[g.id] || { start: "", end: "" };
    if (enabled && (!tm.start || !tm.end)) return toast(t.teacher.windowRequired, "err");
    try { await api(`/teacher/groups/${g.id}/teacherless`, { method: "PATCH", body: { enabled, start_at: isoOrNull(tm.start), end_at: isoOrNull(tm.end) } }); mutate(); } catch (e) { toast(errMsg(e), "err"); }
  };
  const saveWindow = async (g: TeacherGroup) => {
    const tm = times[g.id]; if (!tm?.start) return toast(t.teacher.startRequired, "err");
    setBusy(g.id);
    try {
      const r = await api<TeacherGroup>(`/teacher/groups/${g.id}/teacherless`, { method: "PATCH", body: { enabled: g.teacherless_enabled, start_at: isoOrNull(tm.start), end_at: isoOrNull(tm.end), schedule: true, slot_minutes: SLOT_MIN } });
      mutate(); toast(t.teacher.scheduled(r.scheduled_count || 0));
      await loadStudents(g.id); setOpen(g.id);
    } catch (e) { toast(errMsg(e), "err"); } finally { setBusy(null); }
  };
  const downloadAttendance = async () => {
    setZipBusy(true);
    try { await downloadFile("/teacher/groups/attendance.zip", "davomat_guruhlar.zip"); }
    catch (e) { toast(errMsg(e), "err"); } finally { setZipBusy(false); }
  };
  if (!ready) return <PageLoader />;
  return <AppShell wide>
    <PageTitle title={t.teacher.groupsTitle} sub={t.teacher.groupsSub} actions={
      <Button variant="secondary" loading={zipBusy} title={t.teacher.attendanceZipHint} onClick={downloadAttendance}>
        <I.download className="h-[18px] w-[18px]" />{t.teacher.attendanceZip}
      </Button>
    } />
    {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
    {!data ? <PageLoader /> : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {data.map((g) => <Card key={g.id} className="overflow-hidden">
        <div className="flex items-start gap-2 p-5 pr-3">
          <Link href={`/teacher?group=${g.id}`} title={t.teacher.openSessions} className="group flex min-w-0 flex-1 items-start gap-4 rounded-xl text-left">
            <span className={clsx("grid h-12 w-12 shrink-0 place-items-center rounded-2xl", g.teacherless_enabled ? "bg-brand-50 text-brand-600" : "bg-slate-100 text-slate-500")}><I.users className="h-6 w-6" /></span>
            <div className="min-w-0 flex-1"><h2 className="truncate text-lg font-extrabold text-ink group-hover:text-brand-700 group-hover:underline">{g.name}</h2><p className="mt-1 text-sm text-ink-muted">{g.student_count} {t.teacher.students} · {t.teacher.submitted}: {g.submitted_count}</p><p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-700"><I.chat className="h-3.5 w-3.5" />{t.teacher.openSessions}</p></div>
          </Link>
          <button type="button" onClick={() => showStudents(g.id)} title={t.teacher.showStudents} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-muted hover:bg-slate-100">
            <I.chevronDown className={clsx("h-5 w-5 transition", open === g.id && "rotate-180")} />
          </button>
        </div>
        {open === g.id && <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3"><div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Talabalar</div><div className="max-h-48 space-y-1 overflow-y-auto">{(students[g.id] || []).map((u, i) => <div key={u.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-2 text-sm"><span className="font-medium text-ink">{i + 1}. {u.full_name}</span><span className="flex shrink-0 items-center gap-2">{u.telegram_linked && <button type="button" title={`Telegram${u.telegram_username ? ` @${u.telegram_username}` : ""} — bog'lanishni bekor qilish`} onClick={() => unlinkTg(g.id, u)} className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[11px] font-bold text-sky-700 hover:bg-red-50 hover:text-red-600">✈ TG</button>}<span className="font-mono text-xs text-ink-muted">{u.username}</span><span className={clsx("rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums", u.session_status === "finished" || u.session_status === "graded" ? "bg-emerald-50 text-emerald-700" : "bg-brand-50 text-brand-700")}>{slotLabel(u.scheduled_at)}</span></span></div>)}</div></div>}
        <div className="border-t border-slate-100 px-5 py-4"><Toggle checked={g.teacherless_enabled} onChange={(v) => toggle(g, v)} label={<span className="font-semibold">{t.teacher.teacherlessTitle}</span>} />
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">{g.teacherless_enabled ? t.teacher.teacherlessOn : t.teacher.teacherlessOff}</p>
          <div className="mt-4 grid grid-cols-2 gap-2"><label className="text-xs font-semibold text-ink-muted">{t.teacher.startTime}<Input type="datetime-local" className="mt-1 h-9 text-xs" value={times[g.id]?.start || ""} onChange={(e) => setStart(g, e.target.value)} /></label><label className="text-xs font-semibold text-ink-muted">{t.teacher.endTime}<Input type="datetime-local" className="mt-1 h-9 text-xs" value={times[g.id]?.end || ""} onChange={(e) => setTimes((x) => ({ ...x, [g.id]: { ...(x[g.id] || { start: "" }), end: e.target.value } }))} /></label></div>
          <p className="mt-2 text-[11px] text-ink-muted">{t.teacher.slotHint}</p>
          <Button size="sm" variant="secondary" className="mt-2 w-full" loading={busy === g.id} onClick={() => saveWindow(g)}>{t.teacher.saveWindow}</Button>
        </div>
      </Card>)}
    </div>}
  </AppShell>;
}
