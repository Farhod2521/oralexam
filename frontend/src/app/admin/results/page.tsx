"use client";

import Link from "next/link";
import useSWR from "swr";
import { FilterBar, useFilters } from "@/components/AdminFilters";
import { AppShell, PageTitle } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorBox, PageLoader, ScoreBadge, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { downloadFile, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime } from "@/lib/time";
import type { Group, User } from "@/lib/types";
import { formatPhone } from "@/lib/phone";

interface Row {
  session_id: string;
  student: string;
  phone: string;
  group: string;
  teacher: string;
  subject: string;
  scheduled_at: string;
  status: string;
  score: number | null;
  decision: string;
  decision_code: string | null;
  passed: boolean | null;
  result: string;
  suspicion: number;
}

interface Resp {
  items: Row[];
  grading: { scale: string; scale_max: number; pass_percent: number };
  summary: { total: number; passed: number; failed: number; ungraded: number };
}

export default function ResultsPage() {
  const { ready } = useRequireRole(["admin"]);
  const toast = useToast();
  const f = useFilters();
  const { data, error } = useSWR<Resp>(ready ? `/admin/results?${f.qs}` : null, fetcher);
  const { data: teachers } = useSWR<{ items: User[] }>(ready ? "/admin/users?role=teacher&page_size=500" : null, fetcher);
  const { data: groups } = useSWR<Group[]>(ready ? "/admin/groups" : null, fetcher);
  if (!ready) return <PageLoader />;
  const exp = async () => {
    try {
      await downloadFile(`/admin/results/export?${f.qs}`, "natijalar.xlsx");
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };
  return (
    <AppShell wide>
      <PageTitle
        title={t.admin.results}
        sub={data ? `${t.admin.scale(data.grading.scale_max)} · ${t.admin.passPercent}: ${data.grading.pass_percent}%` : undefined}
        actions={<Button onClick={exp}>⬇ {t.admin.exportExcel}</Button>}
      />
      {data && (
        <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Mini label={t.admin.total} v={data.summary.total} />
          <Mini label={t.admin.passed} v={data.summary.passed} color="text-emerald-600" />
          <Mini label={t.admin.failed} v={data.summary.failed} color="text-red-600" />
          <Mini label={t.admin.ungraded} v={data.summary.ungraded} color="text-ink-muted" />
        </div>
      )}
      <Card className="overflow-hidden">
        <FilterBar f={f} teachers={teachers?.items || []} groups={groups || []} />
        {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
        {!data ? (
          <PageLoader />
        ) : !data.items.length ? (
          <Empty />
        ) : (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t.teacher.student}</th>
                  <th>{t.admin.group}</th>
                  <th>{t.admin.teacher}</th>
                  <th>{t.student.subject}</th>
                  <th>{t.teacher.time}</th>
                  <th>Holat</th>
                  <th>{t.review.score} ({data.grading.scale_max})</th>
                  <th>{t.review.decision}</th>
                  <th>Natija</th>
                  <th>{t.review.suspicion}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.session_id}>
                    <td>
                      <Link href={`/teacher/sessions/${r.session_id}/review`} className="font-medium text-ink hover:text-brand-700 hover:underline">{r.student}</Link>
                      <div className="text-xs text-ink-muted">{formatPhone(r.phone)}</div>
                    </td>
                    <td>{r.group || "—"}</td>
                    <td>{r.teacher}</td>
                    <td>{r.subject}</td>
                    <td className="whitespace-nowrap">{fmtDateTime(r.scheduled_at)}</td>
                    <td>{r.status}</td>
                    <td className="font-semibold tabular-nums text-ink">{r.score ?? "—"}</td>
                    <td>
                      {r.decision_code ? (
                        <Badge color={r.decision_code === "accepted" ? "green" : r.decision_code === "suspicious" ? "yellow" : "red"}>{r.decision}</Badge>
                      ) : "—"}
                    </td>
                    <td>
                      <Badge color={r.passed === true ? "green" : r.passed === false ? "red" : "slate"}>{r.result}</Badge>
                    </td>
                    <td><ScoreBadge value={r.suspicion} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </AppShell>
  );
}

function Mini({ label, v, color }: { label: string; v: number; color?: string }) {
  return (
    <Card className="p-4">
      <div className="text-sm text-ink-muted">{label}</div>
      <div className={`text-2xl font-extrabold ${color || "text-ink"}`}>{v}</div>
    </Card>
  );
}
