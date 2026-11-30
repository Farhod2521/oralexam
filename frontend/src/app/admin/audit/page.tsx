"use client";

import { useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { Badge, Button, Card, Empty, Input, PageLoader } from "@/components/ui";
import { t } from "@/i18n/uz";
import { fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime } from "@/lib/time";

interface Row {
  id: string;
  at: string;
  action: string;
  actor: string | null;
  actor_username: string | null;
  entity_type: string | null;
  entity_id: string | null;
  data: Record<string, unknown> | null;
  ip: string | null;
}

export default function AuditPage() {
  const { ready } = useRequireRole(["admin"]);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const { data } = useSWR<{ total: number; items: Row[] }>(
    ready ? `/admin/audit-logs?page=${page}&page_size=50${action ? `&action=${encodeURIComponent(action)}` : ""}` : null,
    fetcher,
  );
  if (!ready) return <PageLoader />;
  const pages = data ? Math.max(1, Math.ceil(data.total / 50)) : 1;
  return (
    <AppShell wide>
      <PageTitle title={t.admin.audit} />
      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b border-slate-100 p-3">
          <Input className="w-72" placeholder={`${t.admin.auditAction} (login, session_started, ...)`} value={action} onChange={(e) => { setAction(e.target.value.trim()); setPage(1); }} />
          <span className="ml-auto text-sm text-ink-muted">{t.admin.total}: {data?.total ?? "…"}</span>
        </div>
        {!data ? (
          <PageLoader />
        ) : !data.items.length ? (
          <Empty />
        ) : (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t.admin.auditTime}</th>
                  <th>{t.admin.auditAction}</th>
                  <th>{t.admin.auditActor}</th>
                  <th>Obyekt</th>
                  <th>{t.admin.auditData}</th>
                  <th>{t.admin.auditIp}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap font-mono text-xs">{fmtDateTime(r.at)}</td>
                    <td><Badge color={r.action.includes("fail") || r.action.includes("block") ? "red" : "slate"}>{r.action}</Badge></td>
                    <td>{r.actor ? `${r.actor} (${r.actor_username})` : "—"}</td>
                    <td className="text-xs">{r.entity_type ? `${r.entity_type}:${r.entity_id?.slice(0, 8)}` : "—"}</td>
                    <td className="max-w-md truncate font-mono text-xs" title={JSON.stringify(r.data)}>{r.data ? JSON.stringify(r.data) : "—"}</td>
                    <td className="font-mono text-xs">{r.ip || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-end gap-2 p-3">
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>
          <span className="text-sm text-ink-muted">{page} / {pages}</span>
          <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</Button>
        </div>
      </Card>
    </AppShell>
  );
}
