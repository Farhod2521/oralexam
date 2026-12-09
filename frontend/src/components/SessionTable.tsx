"use client";

import clsx from "clsx";
import Link from "next/link";
import { useMemo, useState } from "react";
import { t } from "@/i18n";
import { api, errMsg } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";
import type { ExamSession } from "@/lib/types";
import { Dropdown, MenuItem } from "./Dropdown";
import { I } from "./icons";
import { Badge, Button, Empty, ErrorBox, Input, Modal, StatusBadge, confirmAsk, useToast } from "./ui";

const LIVE = ["scheduled", "waiting", "in_progress"];
const DONE = ["finished", "graded"];

export function StageBadge({ s }: { s: ExamSession }) {
  if (!s.student_stage || !LIVE.includes(s.status)) return null;
  const color = s.student_stage === "in_room" ? "green" : s.student_stage === "not_joined" ? "slate" : "yellow";
  return (
    <Badge color={color} className="px-3 py-1">
      {s.student_stage === "in_room" ? (
        <span className="h-1.5 w-1.5 animate-pulse2 rounded-full bg-emerald-500" />
      ) : s.student_stage !== "not_joined" ? (
        <I.info className="h-3.5 w-3.5 text-amber-500" />
      ) : null}
      {t.stage[s.student_stage as keyof typeof t.stage] || s.student_stage}
    </Badge>
  );
}

// Ism bo'yicha barqaror avatar rangi
const AVATAR = [
  "bg-sky-50 text-sky-600 ring-sky-100",
  "bg-violet-50 text-violet-600 ring-violet-100",
  "bg-brand-50 text-brand-700 ring-brand-100",
  "bg-amber-50 text-amber-600 ring-amber-100",
  "bg-rose-50 text-rose-600 ring-rose-100",
  "bg-indigo-50 text-indigo-600 ring-indigo-100",
];

export function Avatar({ name, className }: { name: string; className?: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span className={clsx("grid shrink-0 place-items-center rounded-full font-bold ring-1", AVATAR[h % AVATAR.length], className)}>
      {(name.trim()[0] || "?").toUpperCase()}
    </span>
  );
}

const fmtNum = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** O'qituvchi qo'ygan baho. student=true — o'quvchi ko'rinishi (ichki qaror ko'rsatilmaydi). */
export function GradeBadge({ s, student, size = "md" }: { s: ExamSession; student?: boolean; size?: "md" | "lg" }) {
  const big = size === "lg";
  if (s.grade_score === null || s.grade_score === undefined) {
    if (s.decision === "rejected") {
      return (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-red-50 px-3 py-1 text-xs font-bold text-red-600 ring-1 ring-inset ring-red-200">
          <I.ban className="h-3.5 w-3.5" />
          {t.teacher.gradeRejected}
        </span>
      );
    }
    if (s.status === "finished") return <span className="whitespace-nowrap text-xs font-medium text-ink-muted">{t.teacher.notGraded}</span>;
    return <span className="text-ink-muted">—</span>;
  }
  const tone =
    student || s.decision === "accepted"
      ? "bg-brand-50 text-brand-700 ring-brand-200"
      : s.decision === "suspicious"
        ? "bg-amber-50 text-amber-700 ring-amber-200"
        : "bg-red-50 text-red-600 ring-red-200";
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span
        className={clsx(
          "inline-flex items-baseline gap-1 whitespace-nowrap rounded-xl font-extrabold tabular-nums ring-1 ring-inset",
          big ? "px-3.5 py-1.5 text-xl" : "px-3 py-1 text-sm",
          tone,
        )}
        title={!student && s.decision ? t.decision[s.decision] : undefined}
      >
        {fmtNum(s.grade_score)}
        <span className={clsx("font-semibold opacity-60", big ? "text-sm" : "text-xs")}>
          {s.grade_scale_max === 5 ? `· ${t.review.markWord[Math.round(s.grade_score)] ?? ""}` : `/ ${s.grade_scale_max}`}
        </span>
      </span>
      {!student && s.decision && s.decision !== "accepted" && (
        <span className={clsx("text-[11px] font-semibold", s.decision === "suspicious" ? "text-amber-600" : "text-red-600")}>
          {t.decision[s.decision]}
        </span>
      )}
    </span>
  );
}

function ScorePill({ s }: { s: ExamSession }) {
  const v = s.suspicion_score;
  if (s.status === "scheduled" || s.status === "cancelled" || v === null || v === undefined) {
    return <span className="text-ink-muted">—</span>;
  }
  const cls =
    v >= 60
      ? "bg-red-50 text-red-600 ring-red-200"
      : v >= 30
        ? "bg-amber-50 text-amber-700 ring-amber-200"
        : "bg-emerald-50 text-emerald-700 ring-emerald-200";
  return (
    <span className={clsx("inline-flex min-w-[48px] justify-center rounded-full px-3 py-1 text-sm font-bold ring-1 ring-inset", cls)}>
      {v.toFixed(0)}
    </span>
  );
}

const btnBase =
  "inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2";
const btnPrimary = `${btnBase} bg-brand-600 text-white shadow-sm shadow-brand-600/20 hover:bg-brand-700`;
const btnOutline = `${btnBase} border border-slate-200 bg-white text-ink hover:border-slate-300 hover:bg-slate-50`;
const iconBtn =
  "grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400";

type SortDir = "asc" | "desc" | null;

export function SessionTable({
  rows,
  onChanged,
  showTeacher,
  emptyText,
}: {
  rows: ExamSession[];
  onChanged?: () => void;
  showTeacher?: boolean;
  emptyText?: React.ReactNode;
}) {
  const toast = useToast();
  const [sort, setSort] = useState<SortDir>(null);
  const [retakeSession, setRetakeSession] = useState<ExamSession | null>(null);
  const [retakeAt, setRetakeAt] = useState("");
  const [retakeBusy, setRetakeBusy] = useState(false);
  const [retakeError, setRetakeError] = useState("");

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const k = sort === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => k * (new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()));
  }, [rows, sort]);

  if (!rows.length) return <Empty>{emptyText}</Empty>;

  const cancel = async (s: ExamSession) => {
    if (!confirmAsk(t.teacher.cancelConfirm)) return;
    try {
      await api(`/sessions/${s.id}/cancel`, { method: "POST" });
      onChanged?.();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const remove = async (s: ExamSession) => {
    const past = !LIVE.includes(s.status);
    const ask = past ? t.teacher.deletePastConfirm : t.teacher.deleteConfirm;
    if (!confirmAsk(ask(s.student.full_name))) return;
    try {
      await api(`/sessions/${s.id}`, { method: "DELETE" });
      toast(t.teacher.deleted);
      onChanged?.();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const openRetake = (s: ExamSession) => {
    const d = new Date(Date.now() + 60 * 60_000);
    const p = (n: number) => String(n).padStart(2, "0");
    setRetakeSession(s);
    setRetakeAt(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`);
    setRetakeError("");
  };

  const scheduleRetake = async () => {
    if (!retakeSession || !retakeAt) return;
    const at = new Date(retakeAt);
    if (Number.isNaN(at.getTime())) return setRetakeError("Sana vaqt noto'g'ri");
    setRetakeBusy(true);
    setRetakeError("");
    try {
      await api(`/sessions/${retakeSession.id}/retake`, { method: "POST", body: { scheduled_at: at.toISOString(), duration_min: retakeSession.duration_min } });
      toast(t.teacher.retakeScheduled);
      setRetakeSession(null);
      onChanged?.();
    } catch (e) {
      setRetakeError(errMsg(e));
    } finally { setRetakeBusy(false); }
  };

  const copyLink = async (s: ExamSession) => {
    const path = DONE.includes(s.status) ? "review" : "live";
    const url = `${location.origin}/teacher/sessions/${s.id}/${path}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(t.teacher.linkCopied);
    } catch {
      window.prompt(t.teacher.copyLink, url);
    }
  };

  const nextSort = () => setSort((d) => (d === null ? "asc" : d === "asc" ? "desc" : null));
  const th = "whitespace-nowrap px-4 py-4 text-left text-xs font-bold uppercase tracking-wide text-ink-soft first:pl-6 last:pr-6";

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1180px] text-sm">
        <thead className="bg-slate-50/80">
          <tr>
            <th className={clsx(th, "w-14 text-center")}>{t.teacher.rowNo}</th>
            <th className={th}>
              <button
                type="button"
                onClick={nextSort}
                title={t.teacher.sortByTime}
                className={clsx("inline-flex items-center gap-1.5 uppercase transition hover:text-ink", sort && "text-brand-700")}
              >
                {t.teacher.time}
                <I.sort dir={sort} className="h-4 w-4" />
              </button>
            </th>
            <th className={th}>{t.teacher.student}</th>
            <th className={th}>{t.teacher.group}</th>
            {showTeacher && <th className={th}>{t.admin.teacher}</th>}
            <th className={th}>{t.student.subject}</th>
            <th className={th}>{t.teacher.studentState}</th>
            <th className={th}>{t.teacher.status}</th>
            <th className={th}>{t.review.suspicion}</th>
            <th className={th}>{t.teacher.grade}</th>
            <th className={clsx(th, "sticky right-0 z-10 min-w-[390px] bg-slate-50/95 text-right shadow-[-8px_0_18px_-16px_rgba(15,27,61,0.45)]")}>{t.app.actions}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {sorted.map((s, idx) => {
            const live = LIVE.includes(s.status);
            const done = DONE.includes(s.status);
            const editable = s.status === "scheduled" || s.status === "waiting";
            const hasMenu = s.status !== "cancelled";
            const deletable = s.status !== "in_progress";
            const trash = deletable && (
              <button
                type="button"
                onClick={() => remove(s)}
                title={t.teacher.deleteSession}
                aria-label={t.teacher.deleteSession}
                className={clsx(iconBtn, "text-red-500 hover:border-red-200 hover:bg-red-50")}
              >
                <I.trash className="h-[18px] w-[18px]" />
              </button>
            );
            return (
              <tr key={s.id} className="transition hover:bg-slate-50/60">
                <td className="py-4 pl-6 pr-2 text-center font-semibold tabular-nums text-ink-muted">{idx + 1}</td>
                <td className="whitespace-nowrap px-4 py-4">
                  <span className="inline-flex items-center gap-2.5 font-bold text-ink">
                    <I.calendar className="h-5 w-5 text-slate-400" />
                    {fmtDateTime(s.scheduled_at)}
                  </span>
                </td>
                <td className="px-4 py-4">
                  <Link
                    href={`/teacher/students/${s.student.id}`}
                    title={t.studentPage.open}
                    className="group/st flex items-center gap-3 rounded-xl outline-none focus-visible:ring-4 focus-visible:ring-brand-100"
                  >
                    <Avatar name={s.student.full_name} className="h-10 w-10 text-base" />
                    <div className="min-w-0">
                      <div className="truncate font-bold text-ink transition group-hover/st:text-brand-700 group-hover/st:underline">{s.student.full_name}</div>
                      <div className="truncate font-mono text-xs text-ink-muted">{s.student.username}</div>
                    </div>
                  </Link>
                </td>
                <td className="whitespace-nowrap px-4 py-4">
                  {s.student.group ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-ink-soft">
                      <I.users className="h-3.5 w-3.5 shrink-0" />
                      {s.student.group.name}
                    </span>
                  ) : (
                    <span className="text-ink-muted">—</span>
                  )}
                </td>
                {showTeacher && <td className="px-4 py-4 text-ink-soft">{s.teacher.full_name}</td>}
                <td className="max-w-[240px] px-4 py-4 font-medium text-ink-soft">
                  <span className="line-clamp-2">{s.subject}</span>
                  {s.ticket && (
                    <span className="mt-1 inline-flex rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700 ring-1 ring-inset ring-brand-200">
                      {s.ticket.reserve ? t.ticket.reserveN(s.ticket.number) : t.ticket.ticketN(s.ticket.number)}
                    </span>
                  )}
                </td>
                <td className="px-4 py-4">{live ? <StageBadge s={s} /> : <span className="text-ink-muted">—</span>}</td>
                <td className="px-4 py-4">
                  <div className="flex flex-col items-start gap-1.5">
                    <StatusBadge status={s.status} className="px-3 py-1" />
                    {s.retake_requested && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700 ring-1 ring-amber-200">Qayta topshirish so'rovi</span>}
                  </div>
                </td>
                <td className="px-4 py-4">
                  <ScorePill s={s} />
                </td>
                <td className="px-4 py-4">
                  <GradeBadge s={s} />
                </td>
                <td className="sticky right-0 z-[5] min-w-[390px] bg-white/95 py-4 pl-4 pr-6 shadow-[-8px_0_18px_-16px_rgba(15,27,61,0.45)]">
                  <div className="flex items-center justify-end gap-2">
                    {live && (
                      <Link
                        href={`/teacher/sessions/${s.id}/live`}
                        className={clsx(btnPrimary, s.status === "in_progress" && "ring-4 ring-brand-100")}
                      >
                        <I.headphones className="h-[18px] w-[18px]" />
                        {t.teacher.enter}
                      </Link>
                    )}
                    {editable && (
                      <>
                        <Link
                          href={`/teacher/sessions/${s.id}/edit`}
                          title={t.teacher.editSession}
                          aria-label={t.teacher.editSession}
                          className={clsx(iconBtn, "text-brand-600 hover:border-brand-300 hover:bg-brand-50")}
                        >
                          <I.pencil className="h-[18px] w-[18px]" />
                        </Link>
                      </>
                    )}
                    {done && (
                      <Link
                        href={`/teacher/sessions/${s.id}/review`}
                        className={clsx(btnOutline, s.status === "finished" && "border-brand-200 bg-brand-50/50")}
                      >
                        <I.eye className="h-[18px] w-[18px] text-brand-600" />
                        {t.teacher.review}
                      </Link>
                    )}
                    {trash}
                    {done && (
                      <Button size="sm" variant="secondary" onClick={() => openRetake(s)} className="border-brand-200 text-brand-700">
                        <I.calendar className="h-[17px] w-[17px]" /> {t.teacher.retakeSchedule}
                      </Button>
                    )}
                    {hasMenu ? (
                      <Dropdown
                        align="right"
                        panelClassName="w-60"
                        ariaLabel={t.teacher.moreActions}
                        title={t.teacher.moreActions}
                        className={(open) =>
                          clsx(
                            "grid h-10 w-10 place-items-center rounded-xl border bg-white text-ink transition hover:bg-slate-50",
                            open ? "border-brand-300 ring-2 ring-brand-100" : "border-slate-200",
                          )
                        }
                        trigger={() => <I.dots className="h-5 w-5" />}
                      >
                        {(close) => (
                          <>
                            <MenuItem icon={<I.link className="h-[18px] w-[18px]" />} onClick={() => { close(); copyLink(s); }}>
                              {t.teacher.copyLink}
                            </MenuItem>
                            {editable && (
                              <MenuItem danger icon={<I.ban className="h-[18px] w-[18px]" />} onClick={() => { close(); cancel(s); }}>
                                {t.teacher.cancelSession}
                              </MenuItem>
                            )}

                          </>
                        )}
                      </Dropdown>
                    ) : (
                      <span className="w-10" />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Modal
        open={!!retakeSession}
        onClose={() => !retakeBusy && setRetakeSession(null)}
        title={t.teacher.retakeSchedule}
        footer={<><Button variant="secondary" disabled={retakeBusy} onClick={() => setRetakeSession(null)}>{t.app.cancel}</Button><Button loading={retakeBusy} onClick={scheduleRetake}>{t.app.confirm}</Button></>}
      >
        {retakeSession && <div className="space-y-4">
          <p className="text-sm text-ink-soft"><b>{retakeSession.student.full_name}</b><br />{retakeSession.subject}</p>
          <label className="block"><span className="mb-1.5 block text-sm font-medium text-ink-soft">Yangi sana va vaqt</span><Input type="datetime-local" value={retakeAt} onChange={(e) => setRetakeAt(e.target.value)} /></label>
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{t.teacher.retakeDeletesOld}</div>
          <ErrorBox>{retakeError}</ErrorBox>
        </div>}
      </Modal>
    </div>
  );
}
