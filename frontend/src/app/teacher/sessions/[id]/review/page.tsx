"use client";

import clsx from "clsx";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { eventTitle } from "@/components/exam/EventFeed";
import { I } from "@/components/icons";
import { GazeMap, Timeline } from "@/components/review/Timeline";
import { Badge, Button, Card, CardHeader, ErrorBox, Field, Input, Modal, PageLoader, ScoreBadge, Select, Spinner, StatusBadge, Textarea, useToast } from "@/components/ui";
import { t } from "@/i18n";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime, fmtDuration, fmtOffset } from "@/lib/time";
import type { Decision, EventRow, RecordingRow, ReviewData } from "@/lib/types";

export default function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const { ready } = useRequireRole(["teacher", "admin"]);
  const [poll, setPoll] = useState(0);
  const { data, error, mutate } = useSWR<ReviewData>(ready ? `/sessions/${id}/review` : null, fetcher, { refreshInterval: poll });
  const toast = useToast();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [kind, setKind] = useState<"composite" | "student_cam">("composite");
  const [part, setPart] = useState(1);
  const [cur, setCur] = useState(0);
  const [videoDur, setVideoDur] = useState(0);
  const [filter, setFilter] = useState("");
  const [shot, setShot] = useState<EventRow | null>(null);

  const pending = data?.recordings.some((r) => r.status === "starting" || r.status === "active");
  useEffect(() => setPoll(pending || data?.session.status === "in_progress" ? 5000 : 0), [pending, data?.session.status]);

  const recs = useMemo(() => (data?.recordings || []).filter((r) => r.kind === kind), [data, kind]);
  const rec: RecordingRow | undefined = recs.find((r) => r.part === part) || recs[0];

  if (!ready) return <PageLoader />;
  if (error) return <AppShell><ErrorBox>{errMsg(error)}</ErrorBox></AppShell>;
  if (!data) return <PageLoader />;
  const s = data.session;

  // Hodisa offsetlari composite boshlanishiga nisbatan; tanlangan fayl boshqa vaqtda boshlangan bo'lsa siljitamiz
  const shift =
    rec?.started_at && s.recording_started_at ? new Date(s.recording_started_at).getTime() - new Date(rec.started_at).getTime() : 0;
  const allEvents: EventRow[] = data.events.map((e) => (e.offset_ms === null ? e : { ...e, offset_ms: e.offset_ms + shift }));
  const markers = data.markers.map((m) => (m.offset_ms === null ? m : { ...m, offset_ms: m.offset_ms + shift }));

  const durationMs =
    videoDur * 1000 ||
    rec?.duration_ms ||
    Math.max(...allEvents.map((e) => (e.offset_ms ?? 0) + e.duration_ms), s.ended_at && s.recording_started_at ? new Date(s.ended_at).getTime() - new Date(s.recording_started_at).getTime() : 0, 60000);

  // Savol bo'limlari (YouTube "chapter"lari kabi): har bir savol boshlangan vaqt va davomiyligi
  const qById = Object.fromEntries(data.questions.map((q) => [q.id, q]));
  const chapterStarts: { q: (typeof data.questions)[number]; start: number }[] = [];
  const seenQ = new Set<string>();
  for (const m of markers.filter((x) => x.kind === "question" && x.question_id && x.offset_ms !== null).sort((x, y) => x.offset_ms! - y.offset_ms!)) {
    const q = qById[m.question_id!];
    if (!q || seenQ.has(q.id)) continue;
    seenQ.add(q.id);
    chapterStarts.push({ q, start: Math.max(0, m.offset_ms!) });
  }
  const chapters = chapterStarts.map((c, i) => ({ ...c, end: chapterStarts[i + 1]?.start ?? durationMs }));

  const seek = (ms: number) => {
    const v = videoRef.current;
    if (v) {
      v.currentTime = Math.max(0, ms / 1000);
      v.play().catch(() => {});
    }
    setCur(ms);
  };

  const label = async (e: EventRow, l: EventRow["label"]) => {
    try {
      await api(`/events/${e.id}/label`, { method: "PATCH", body: { label: l } });
      mutate();
    } catch (err) {
      toast(errMsg(err), "err");
    }
  };

  const download = async (r: RecordingRow) => {
    try {
      const { url } = await api<{ url: string }>(`/sessions/${id}/recordings/${r.kind}/url?download=true&part=${r.part}`);
      window.location.href = url;
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const types = [...new Set(allEvents.map((e) => e.type))];
  const events = allEvents.filter((e) => !filter || e.type === filter);

  return (
    <AppShell wide>
      <PageTitle
        title={`${t.review.title}: ${s.student.full_name}`}
        sub={`${s.subject} · ${fmtDateTime(s.scheduled_at)} · ${t.admin.teacher}: ${s.teacher.full_name}`}
        actions={
          <div className="flex items-center gap-2">
            {s.archived_at && (
              <Link href={`/teacher/students/${s.student.id}`}>
                <Badge color="slate">
                  <I.layers className="h-3.5 w-3.5" /> {t.studentPage.archive}
                </Badge>
              </Link>
            )}
            <StatusBadge status={s.status} />
            <span className="text-sm text-ink-muted">{t.review.suspicion}:</span>
            <ScoreBadge value={s.suspicion_score} />
          </div>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-5">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
              {(["composite", "student_cam"] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => {
                    setKind(k);
                    setPart(1);
                  }}
                  className={clsx("rounded-lg px-3 py-1.5 text-sm font-semibold", kind === k ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-slate-100")}
                >
                  {k === "composite" ? t.review.composite : t.review.studentCam}
                </button>
              ))}
              {recs.length > 1 && (
                <Select value={part} onChange={(e) => setPart(+e.target.value)} className="h-8 w-28 py-0">
                  {recs.map((r) => <option key={r.id} value={r.part}>{r.part}-{t.review.part}</option>)}
                </Select>
              )}
              <div className="ml-auto flex gap-2">
                {rec?.status === "complete" && (
                  <Button size="sm" variant="secondary" onClick={() => download(rec)}>⬇ {t.review.download}</Button>
                )}
              </div>
            </div>
            <div className="aspect-video bg-slate-900">
              {rec?.status === "complete" && rec.url ? (
                <video
                  key={rec.id}
                  ref={videoRef}
                  src={rec.url}
                  controls
                  className="h-full w-full"
                  onTimeUpdate={(e) => setCur(e.currentTarget.currentTime * 1000)}
                  onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setVideoDur(e.currentTarget.duration)}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-300">
                  {rec && (rec.status === "starting" || rec.status === "active") ? (
                    <>
                      <Spinner className="h-8 w-8" />
                      {s.status === "in_progress" ? t.review.notReady : t.review.processing}
                    </>
                  ) : rec?.status === "failed" ? (
                    <span className="text-red-300">{t.review.failed}: {rec.error}</span>
                  ) : (
                    t.review.noRecording
                  )}
                </div>
              )}
            </div>
            <div className="px-4 pb-4 pt-8">
              <Timeline durationMs={durationMs} events={allEvents} markers={markers} questions={data.questions} currentMs={cur} onSeek={seek} />
            </div>
            <div className="border-t border-slate-100 px-4 py-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-ink">📍 {t.review.chapters}</div>
              {chapters.length ? (
                <ol className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                  {chapters.map((c) => {
                    const on = cur >= c.start && cur < c.end;
                    return (
                      <li key={c.q.id}>
                        <button
                          type="button"
                          onClick={() => seek(c.start)}
                          className={clsx(
                            "flex w-full items-start gap-3 rounded-xl border p-3 text-left transition hover:border-brand-300 hover:bg-brand-50/50",
                            on ? "border-brand-400 bg-brand-50 ring-2 ring-brand-200" : "border-slate-200",
                          )}
                        >
                          <span className={clsx("shrink-0 rounded-lg px-2 py-1 font-mono text-xs font-bold text-white", on ? "bg-brand-600" : "bg-slate-900")}>▶ {fmtOffset(c.start)}</span>
                          <span className="min-w-0">
                            <span className="block text-sm font-bold text-ink">{t.review.chapterN(c.q.order + 1)}</span>
                            <span className="line-clamp-2 text-xs leading-snug text-ink-muted">{c.q.text}</span>
                            <span className="mt-1 block text-[11px] text-ink-muted">⏱ {fmtDuration(Math.max(0, c.end - c.start))} {t.review.chapterLasted}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="text-sm text-ink-muted">{t.review.chaptersEmpty}</div>
              )}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader
              title={t.review.events}
              actions={
                <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 w-56 py-1">
                  <option value="">{t.review.filterAll}</option>
                  {types.map((ty) => <option key={ty} value={ty}>{t.events[ty] || ty}</option>)}
                </Select>
              }
            />
            <div className="max-h-[520px] overflow-auto">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t.review.eventTime}</th>
                    <th>{t.review.eventType}</th>
                    <th>{t.review.eventDirection}</th>
                    <th>{t.review.eventDuration}</th>
                    <th>{t.review.eventShot}</th>
                    <th>{t.review.eventLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id} className={clsx(e.label === "false_positive" && "opacity-50")}>
                      <td>
                        <button className="font-mono font-semibold text-brand-700 hover:underline" onClick={() => e.offset_ms !== null && seek(Math.max(0, e.offset_ms - 2000))}>
                          {fmtOffset(e.offset_ms)}
                        </button>
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className={clsx("h-2.5 w-2.5 rounded-full", e.severity === "critical" ? "bg-red-500" : e.severity === "warning" ? "bg-amber-400" : "bg-slate-400")} />
                          <span className="font-medium text-ink">{eventTitle(e.type)}</span>
                          {e.source !== "client" && <Badge>{e.source}</Badge>}
                        </div>
                        {e.type === "teacher_warning" && <div className="text-xs text-ink-muted">{String((e.metadata as { text?: string })?.text ?? "")}</div>}
                      </td>
                      <td>{e.direction ? t.direction[e.direction] || e.direction : "—"}</td>
                      <td className="tabular-nums">{e.duration_ms ? fmtDuration(e.duration_ms) : "—"}</td>
                      <td>
                        {e.screenshot_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={e.screenshot_url} alt="" className="h-12 w-16 cursor-zoom-in rounded-md object-cover" onClick={() => setShot(e)} />
                        ) : "—"}
                      </td>
                      <td>
                        <div className="flex gap-1">
                          <button
                            onClick={() => label(e, e.label === "violation" ? null : "violation")}
                            className={clsx("rounded-lg px-2 py-1 text-xs font-semibold ring-1", e.label === "violation" ? "bg-red-600 text-white ring-red-600" : "text-red-700 ring-red-200 hover:bg-red-50")}
                          >
                            {t.review.violation}
                          </button>
                          <button
                            onClick={() => label(e, e.label === "false_positive" ? null : "false_positive")}
                            className={clsx("rounded-lg px-2 py-1 text-xs font-semibold ring-1", e.label === "false_positive" ? "bg-slate-700 text-white ring-slate-700" : "text-slate-600 ring-slate-200 hover:bg-slate-50")}
                          >
                            {t.review.falsePositive}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!events.length && (
                    <tr><td colSpan={6} className="py-8 text-center text-ink-muted">{t.live.noEvents}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardHeader title={t.review.gazeMap} />
            <div className="p-4">
              <GazeMap durationMs={durationMs} events={allEvents} onSeek={seek} />
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <GradeCard data={data} onSaved={() => mutate()} />
          <Card>
            <CardHeader title={t.review.facePhoto} />
            <div className="space-y-3 p-4">
              {data.checks.face_photo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={data.checks.face_photo_url} alt="" className="w-full rounded-xl" />
              ) : (
                <div className="text-sm text-ink-muted">—</div>
              )}
              <div className="text-sm text-ink-soft">
                <b>{t.review.consentAt}:</b> {fmtDateTime(data.checks.consent_at)}
              </div>
              {data.checks.precheck && (
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(data.checks.precheck)
                    .filter(([, v]) => typeof v === "object" && v && "ok" in v)
                    .map(([k, v]) => (
                      <Badge key={k} color={v.ok ? "green" : "red"} className="font-medium">
                        {(t.check as Record<string, unknown>)[k] as string || k}
                      </Badge>
                    ))}
                </div>
              )}
            </div>
          </Card>
          {data.teacher_notes && (
            <Card>
              <CardHeader title={t.review.notes} />
              <div className="whitespace-pre-wrap p-4 text-sm text-ink-soft">{data.teacher_notes}</div>
            </Card>
          )}
        </div>
      </div>

      <Modal open={!!shot} onClose={() => setShot(null)} title={shot ? `${fmtOffset(shot.offset_ms)} — ${eventTitle(shot.type, shot.direction)}` : ""} wide>
        {shot?.screenshot_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={shot.screenshot_url} alt="" className="w-full rounded-xl" />
        )}
        {shot?.metadata && <pre className="mt-3 overflow-auto rounded-lg bg-slate-50 p-3 text-xs text-ink-soft">{JSON.stringify(shot.metadata, null, 2)}</pre>}
      </Modal>
    </AppShell>
  );
}

const MARK_ON: Record<number, string> = {
  5: "bg-emerald-600 text-white ring-emerald-600",
  4: "bg-teal-500 text-white ring-teal-500",
  3: "bg-amber-400 text-ink ring-amber-400",
  2: "bg-orange-500 text-white ring-orange-500",
  1: "bg-red-600 text-white ring-red-600",
};

function GradeCard({ data, onSaved }: { data: ReviewData; onSaved: () => void }) {
  const toast = useToast();
  const mx = data.grading.scale_max;
  const [score, setScore] = useState<string>(data.grade ? String(mx === 5 ? Math.round(data.grade.score) : data.grade.score) : "");
  const [decision, setDecision] = useState<Decision>(data.grade?.decision || "accepted");
  const [comment, setComment] = useState(data.grade?.comment || "");
  const [perQ, setPerQ] = useState<Record<string, string>>(data.grade?.per_question || {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canGrade = ["finished", "graded"].includes(data.session.status);

  const save = async () => {
    setError("");
    const v = Number(score);
    if (mx === 5 && ![1, 2, 3, 4, 5].includes(v)) return setError(t.review.pickMark);
    if (score === "" || Number.isNaN(v) || v < 0 || v > mx) return setError(`0 – ${mx}`);
    setBusy(true);
    try {
      await api(`/sessions/${data.session.id}/grade`, { method: "PUT", body: { score: v, decision, comment: comment || null, per_question: perQ } });
      toast(t.review.gradeSaved);
      onSaved();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title={t.review.grade} actions={<Badge color="teal">{t.admin.scale(mx)}</Badge>} />
      <div className="space-y-4 p-4">
        {mx === 5 ? (
          <div>
            <span className="mb-1.5 block text-sm font-medium text-ink-soft">{t.review.mark}</span>
            <div className="grid grid-cols-5 gap-1.5">
              {[5, 4, 3, 2, 1].map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={!canGrade}
                  onClick={() => setScore(String(m))}
                  className={clsx(
                    "flex flex-col items-center rounded-xl py-2 ring-1 transition disabled:opacity-50",
                    score === String(m) ? MARK_ON[m] : "text-ink-soft ring-slate-200 hover:bg-slate-50",
                  )}
                >
                  <span className="text-xl font-extrabold leading-none">{m}</span>
                  <span className="mt-1 text-[10px] font-semibold leading-none">{t.review.markWord[m]}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Field label={`${t.review.score} (0–${mx})`}>
            <Input type="number" min={0} max={mx} step={0.5} value={score} onChange={(e) => setScore(e.target.value)} disabled={!canGrade} />
          </Field>
        )}
        <div>
          <span className="mb-1.5 block text-sm font-medium text-ink-soft">{t.review.decision}</span>
          <div className="grid grid-cols-3 gap-1.5">
            {(["accepted", "suspicious", "rejected"] as Decision[]).map((d) => (
              <button
                key={d}
                disabled={!canGrade}
                onClick={() => setDecision(d)}
                className={clsx(
                  "rounded-xl px-2 py-2 text-xs font-semibold ring-1 transition",
                  decision === d
                    ? d === "accepted" ? "bg-emerald-600 text-white ring-emerald-600" : d === "suspicious" ? "bg-amber-400 text-ink ring-amber-400" : "bg-red-600 text-white ring-red-600"
                    : "text-ink-soft ring-slate-200 hover:bg-slate-50",
                )}
              >
                {t.decision[d]}
              </button>
            ))}
          </div>
        </div>
        {data.questions.length > 0 && (
          <div className="space-y-2">
            <span className="block text-sm font-medium text-ink-soft">{t.review.perQuestion}</span>
            {data.questions.map((q, i) => (
              <div key={q.id}>
                <div className="mb-1 truncate text-xs text-ink-muted" title={q.text}>{i + 1}. {q.text}</div>
                <Input value={perQ[q.id] || ""} onChange={(e) => setPerQ((p) => ({ ...p, [q.id]: e.target.value }))} disabled={!canGrade} />
              </div>
            ))}
          </div>
        )}
        <Field label={t.review.comment}>
          <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} disabled={!canGrade} />
        </Field>
        <ErrorBox>{error}</ErrorBox>
        <Button className="w-full" loading={busy} disabled={!canGrade} onClick={save}>{t.review.saveGrade}</Button>
        {!canGrade && <div className="text-center text-xs text-ink-muted">{t.review.notReady}</div>}
      </div>
    </Card>
  );
}
