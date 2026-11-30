"use client";

import clsx from "clsx";
import useSWR from "swr";
import type { UserBrief } from "@/lib/types";
import { AppShell, PageTitle } from "@/components/AppShell";
import { I } from "@/components/icons";
import { Badge, Card, ErrorBox, PageLoader, Toggle, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { useState } from "react";
import type { TeacherGroup } from "@/lib/types";

export default function TeacherGroupsPage() {
  const { ready } = useRequireRole(["teacher", "admin"]);
  const { data, error, mutate } = useSWR<TeacherGroup[]>(ready ? "/teacher/groups" : null, fetcher, { refreshInterval: 15000 });
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [students, setStudents] = useState<Record<string, UserBrief[]>>({});
  const showStudents = async (id: string) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    if (!students[id]) {
      try { const rows = await api<UserBrief[]>(`/teacher/groups/${id}/students`); setStudents((x) => ({ ...x, [id]: rows })); }
      catch (e) { toast(errMsg(e), "err"); }
    }
  };
  const toggle = async (g: TeacherGroup, enabled: boolean) => {
    try { await api(`/teacher/groups/${g.id}/teacherless`, { method: "PATCH", body: { enabled } }); mutate(); }
    catch (e) { toast(errMsg(e), "err"); }
  };
  return <AppShell wide>
    <PageTitle title={t.teacher.groupsTitle} sub={t.teacher.groupsSub} />
    {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
    {!data ? <PageLoader /> : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {data.map((g) => <Card key={g.id} className="overflow-hidden">
        <button type="button" onClick={() => showStudents(g.id)} className="flex w-full items-start gap-4 p-5 text-left hover:bg-slate-50">
          <span className={clsx("grid h-12 w-12 shrink-0 place-items-center rounded-2xl", g.teacherless_enabled ? "bg-brand-50 text-brand-600" : "bg-slate-100 text-slate-500")}><I.users className="h-6 w-6" /></span>
          <div className="min-w-0 flex-1"><h2 className="truncate text-lg font-extrabold text-ink">{g.name}</h2><p className="mt-1 text-sm text-ink-muted">{g.student_count} {t.teacher.students}</p></div>
          <I.chevronDown className={clsx("h-5 w-5 text-ink-muted transition", open === g.id && "rotate-180")} />
        </button>
        {open === g.id && <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3">
          <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">Talabalar</div>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {(students[g.id] || []).map((u, i) => <div key={u.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-2 text-sm"><span className="font-medium text-ink">{i + 1}. {u.full_name}</span><span className="font-mono text-xs text-ink-muted">{u.username}</span></div>)}
          </div>
        </div>}
        <div className="border-t border-slate-100 px-5 py-4"><Toggle checked={g.teacherless_enabled} onChange={(v) => toggle(g, v)} label={<span className="font-semibold">{t.teacher.teacherlessTitle}</span>} />
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">{g.teacherless_enabled ? t.teacher.teacherlessOn : t.teacher.teacherlessOff}</p></div>
      </Card>)}
    </div>}
  </AppShell>;
}
