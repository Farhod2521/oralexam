"use client";

import Link from "next/link";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { SessionTable } from "@/components/SessionTable";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, PageLoader } from "@/components/ui";
import { t } from "@/i18n/uz";
import { errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime, tzOffsetMin } from "@/lib/time";
import type { ExamSession } from "@/lib/types";

interface Dash {
  counts: Record<string, number>;
  today: ExamSession[];
  live: ExamSession[];
  suspicious: ExamSession[];
  alerts: { id: string; at: string; session_id: string; data: { kind?: string; error?: string } }[];
}

export default function AdminDashboard() {
  const { ready } = useRequireRole(["admin"]);
  const { data, error, mutate } = useSWR<Dash>(ready ? `/admin/dashboard?tz_offset_min=${tzOffsetMin()}` : null, fetcher, { refreshInterval: 10000 });
  if (!ready) return <PageLoader />;
  const c = data?.counts;
  return (
    <AppShell wide>
      <PageTitle title={t.admin.dashboard} />
      {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
      {!data ? (
        <PageLoader />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Stat label={t.admin.todaySessions} value={c!.today} />
            <Stat label={t.admin.liveNow} value={c!.live} accent={c!.live > 0} />
            <Stat label={t.admin.suspicious} value={c!.suspicious} />
            <Stat label={`${t.roles.student} / ${t.roles.teacher}`} value={`${c!.students} / ${c!.teachers}`} />
          </div>

          {data.alerts.length > 0 && (
            <Card>
              <CardHeader title={<span className="text-red-700">⚠ {t.admin.alerts}</span>} />
              <ul className="divide-y divide-slate-100">
                {data.alerts.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                    <span className="font-mono text-ink-muted">{fmtDateTime(a.at)}</span>
                    <Badge color="red">{a.data?.kind}</Badge>
                    <span className="flex-1 truncate text-ink-soft">{a.data?.error}</span>
                    <Link href={`/teacher/sessions/${a.session_id}/review`} className="font-semibold text-brand-700 hover:underline">{t.app.open}</Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <CardHeader title={t.admin.liveNow} />
            {data.live.length ? (
              <ul className="divide-y divide-slate-100">
                {data.live.map((s) => (
                  <li key={s.id} className="flex items-center gap-4 px-5 py-3">
                    <span className="h-2.5 w-2.5 animate-pulse2 rounded-full bg-red-500" />
                    <div className="flex-1">
                      <div className="font-semibold text-ink">{s.student.full_name}</div>
                      <div className="text-xs text-ink-muted">{s.subject} · {s.teacher.full_name}</div>
                    </div>
                    <Link href={`/teacher/sessions/${s.id}/live`}><Button size="sm" variant="secondary">{t.admin.observe}</Button></Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty />
            )}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title={t.admin.todaySessions} />
            <SessionTable rows={data.today} showTeacher onChanged={() => mutate()} />
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title={t.admin.suspicious} />
            <SessionTable rows={data.suspicious} showTeacher />
          </Card>
        </div>
      )}
    </AppShell>
  );
}

function Stat({ label, value, accent }: { label: string; value: number | string; accent?: boolean }) {
  return (
    <Card className="p-5">
      <div className="text-sm text-ink-muted">{label}</div>
      <div className={accent ? "mt-1 text-3xl font-extrabold text-brand-600" : "mt-1 text-3xl font-extrabold text-ink"}>{value}</div>
    </Card>
  );
}
