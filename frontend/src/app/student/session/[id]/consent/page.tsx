"use client";

import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { StudentStepper } from "@/components/StudentStepper";
import { Button, Card, ErrorBox, PageLoader } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import type { ExamSession } from "@/lib/types";

export default function ConsentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { ready } = useRequireRole(["student"]);
  const { data: s } = useSWR<ExamSession>(ready ? `/sessions/${id}` : null, fetcher);
  const { data: cfg } = useSWR<{ retention_days: number }>(ready ? `/sessions/${id}/proctor-config` : null, fetcher);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!ready || !s) return <PageLoader />;

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/sessions/${id}/consent`, { body: { agreed: true, version: "v1" } });
      router.push(`/student/session/${id}/check`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <StudentStepper current={0} />
      <main className="mx-auto max-w-3xl px-4 py-10">
        <Card className="p-8">
          <h1 className="mb-1 text-2xl font-extrabold text-ink">{t.consent.title}</h1>
          <div className="mb-6 text-sm text-ink-muted">
            {s.subject} · {s.teacher.full_name}
          </div>
          <p className="mb-4 text-ink-soft">{t.consent.intro}</p>
          <ul className="mb-6 space-y-3">
            {t.consent.items.map((item) => (
              <li key={item} className="flex gap-3 text-[15px] leading-relaxed text-ink-soft">
                <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-500" />
                {item}
              </li>
            ))}
          </ul>
          {cfg && <p className="mb-6 rounded-xl bg-brand-50 px-4 py-3 text-sm font-medium text-brand-800">{t.consent.retention(cfg.retention_days)}</p>}
          <label className="mb-6 flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-4 hover:bg-slate-50">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-brand-600" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span className="font-semibold text-ink">{t.consent.agree}</span>
          </label>
          <ErrorBox>{error}</ErrorBox>
          <div className="mt-4 flex justify-end">
            <Button size="lg" disabled={!agree} loading={busy} onClick={submit}>
              {t.consent.submit}
            </Button>
          </div>
        </Card>
      </main>
    </div>
  );
}
