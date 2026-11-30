"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { Button, Card, CardHeader, ErrorBox, Field, Input, PageLoader, Textarea, Toggle, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { isoToLocalInput, localInputToIso } from "@/lib/time";
import type { ExamSession, Question } from "@/lib/types";
import { formatPhone } from "@/lib/phone";

const OVERRIDABLE = ["look_side_ms", "look_down_ms", "look_up_ms", "no_face_ms", "face_out_ms", "frequent_glance_count", "phone_confidence", "cooldown_s", "yaw_limit_deg", "pitch_down_limit_deg"];

export default function EditSessionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { ready } = useRequireRole(["teacher", "admin"]);
  const { data: s } = useSWR<ExamSession>(ready ? `/sessions/${id}` : null, fetcher);
  const { data: qs } = useSWR<Question[]>(ready ? `/sessions/${id}/questions` : null, fetcher);
  const [subject, setSubject] = useState("");
  const [at, setAt] = useState("");
  const [duration, setDuration] = useState(20);
  const [showQ, setShowQ] = useState(false);
  const [questions, setQuestions] = useState("");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!s) return;
    setSubject(s.subject);
    setAt(isoToLocalInput(s.scheduled_at));
    setDuration(s.duration_min);
    setShowQ(s.show_questions_to_student);
    setOverrides(Object.fromEntries(Object.entries(s.threshold_overrides || {}).map(([k, v]) => [k, String(v)])));
  }, [s]);
  useEffect(() => {
    if (qs) setQuestions(qs.map((q) => q.text).join("\n"));
  }, [qs]);

  if (!ready || !s) return <PageLoader />;

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const ov = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)]));
      await api(`/sessions/${id}`, {
        method: "PATCH",
        body: {
          subject,
          scheduled_at: localInputToIso(at),
          duration_min: duration,
          show_questions_to_student: showQ,
          threshold_overrides: Object.keys(ov).length ? ov : null,
        },
      });
      await api(`/sessions/${id}/questions`, {
        method: "PUT",
        body: questions.split("\n").map((x) => x.trim()).filter(Boolean).map((text) => ({ text })),
      });
      toast(t.app.saved);
      router.push("/teacher");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell>
      <PageTitle title={t.teacher.editTitle} sub={[s.student.full_name, s.student.group?.name, formatPhone(s.student.phone)].filter(Boolean).join(" · ")} />
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader title={t.teacher.questions} />
          <div className="space-y-4 p-5">
            <div className="grid gap-4 md:grid-cols-3">
              <Field label={t.student.subject}><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
              <Field label={t.teacher.scheduledAt}><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
              <Field label={t.teacher.duration}><Input type="number" value={duration} onChange={(e) => setDuration(+e.target.value)} /></Field>
            </div>
            <Field label={t.teacher.questionsHint}>
              <Textarea rows={10} value={questions} onChange={(e) => setQuestions(e.target.value)} />
            </Field>
            <Toggle checked={showQ} onChange={setShowQ} label={t.teacher.showQuestions} />
          </div>
        </Card>
        <Card>
          <CardHeader title={t.teacher.thresholds} />
          <div className="space-y-3 p-5">
            <p className="text-xs text-ink-muted">{t.teacher.thresholdsHint}</p>
            {OVERRIDABLE.map((k) => (
              <Field key={k} label={t.thresholdLabels[k] || k}>
                <Input type="number" step="any" value={overrides[k] ?? ""} onChange={(e) => setOverrides((o) => ({ ...o, [k]: e.target.value }))} />
              </Field>
            ))}
          </div>
        </Card>
      </div>
      <div className="mt-4 flex items-center justify-end gap-3">
        <ErrorBox>{error}</ErrorBox>
        <Button variant="secondary" onClick={() => router.back()}>{t.app.cancel}</Button>
        <Button loading={busy} onClick={save}>{t.app.save}</Button>
      </div>
    </AppShell>
  );
}
