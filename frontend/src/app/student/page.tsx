"use client";

import clsx from "clsx";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { I } from "@/components/icons";
import { Avatar, GradeBadge } from "@/components/SessionTable";
import { ErrorBox, PageLoader, StatusBadge, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { studentNextStep } from "@/lib/steps";
import { fmtDateTime, fmtTime, serverNow, syncTime } from "@/lib/time";
import type { ExamSession } from "@/lib/types";

const ACTIVE = ["scheduled", "waiting", "in_progress"];
const JOIN_EARLY_MS = 10 * 60_000;

const HERO_MASK: React.CSSProperties = {
  maskImage: "linear-gradient(to right, transparent 0, #000 22%, #000 100%)",
  WebkitMaskImage: "linear-gradient(to right, transparent 0, #000 22%, #000 100%)",
};

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    syncTime().then(() => setNow(serverNow()));
    const id = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Bugun bo'lsa faqat vaqt, aks holda "01.12 08:06". */
function nextLabel(iso: string): string {
  const d = new Date(iso);
  if (d.toDateString() === new Date().toDateString()) return fmtTime(d);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${fmtTime(d)}`;
}

function Countdown({ ms }: { ms: number }) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const parts = [
    ...(d ? [{ v: String(d), l: t.student.days }] : []),
    { v: pad(Math.floor((s % 86400) / 3600)), l: "soat" },
    { v: pad(Math.floor((s % 3600) / 60)), l: "daq" },
    { v: pad(s % 60), l: "son" },
  ];
  return (
    <div className="flex items-end gap-1.5 sm:gap-2">
      {parts.map((p, i) => (
        <div key={i} className="flex items-end gap-1.5 sm:gap-2">
          {i > 0 && <span className="pb-6 text-xl font-bold text-brand-300 sm:text-2xl">:</span>}
          <div className="text-center">
            <div className="min-w-[50px] rounded-2xl bg-white px-2 py-2 text-2xl font-extrabold tabular-nums text-ink shadow-sm ring-1 ring-slate-200/70 sm:min-w-[60px] sm:px-2.5 sm:text-3xl">
              {p.v}
            </div>
            <div className="mt-1 text-xs font-medium text-ink-muted">{p.l}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function Steps({ s }: { s: ExamSession }) {
  const items = [
    ...(s.ticket_required ? [{ label: t.steps.ticket, done: !!s.ticket }] : []),
    { label: t.steps.consent, done: s.consent_done },
    { label: t.steps.check, done: s.precheck_done },
    { label: t.steps.calibrate, done: s.calibration_done },
    { label: t.student.roomStep, done: s.status === "in_progress" },
  ];
  const current = items.findIndex((x) => !x.done);
  return (
    <ol className={clsx("grid gap-1 sm:gap-2", items.length === 5 ? "grid-cols-5" : "grid-cols-4")}>
      {items.map((x, i) => (
        <li key={x.label} className="flex flex-col items-center text-center">
          <div className="flex w-full items-center">
            <span className={clsx("h-0.5 flex-1 rounded", i === 0 ? "opacity-0" : items[i - 1].done ? "bg-brand-400" : "bg-slate-200")} />
            <span
              className={clsx(
                "grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-bold ring-4 transition",
                x.done
                  ? "bg-brand-500 text-white ring-brand-100"
                  : i === current
                    ? "bg-white text-brand-700 ring-brand-200"
                    : "bg-slate-100 text-ink-muted ring-white",
              )}
            >
              {x.done ? <I.check className="h-4 w-4" /> : i + 1}
            </span>
            <span className={clsx("h-0.5 flex-1 rounded", i === items.length - 1 ? "opacity-0" : x.done ? "bg-brand-400" : "bg-slate-200")} />
          </div>
          <span className={clsx("mt-2 text-[11px] font-semibold sm:text-sm", x.done ? "text-brand-700" : i === current ? "text-ink" : "text-ink-muted")}>
            {x.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function EnterButton({ s, now, big }: { s: ExamSession; now: number; big?: boolean }) {
  const opens = new Date(s.scheduled_at).getTime() - JOIN_EARLY_MS;
  const cls = clsx(
    "inline-flex w-full items-center justify-center gap-2.5 rounded-2xl font-bold transition",
    big ? "h-14 text-lg" : "h-12 text-base",
  );
  if (s.can_enter) {
    return (
      <Link
        href={studentNextStep(s)}
        className={clsx(
          cls,
          "bg-gradient-to-r from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-600/25 hover:shadow-xl hover:brightness-105",
          s.status === "in_progress" && "ring-4 ring-brand-200",
        )}
      >
        <I.headphones className="h-5 w-5" />
        {s.consent_done ? t.student.continue : t.student.enter}
        <I.chevronDown className="h-4 w-4 -rotate-90" />
      </Link>
    );
  }
  return (
    <button type="button" disabled className={clsx(cls, "cursor-not-allowed bg-slate-100 text-ink-muted")}>
      <I.clock className="h-5 w-5" />
      {now >= opens ? t.app.loading : t.student.opensAt(fmtTime(new Date(opens)))}
    </button>
  );
}

function NextSessionCard({ s, now }: { s: ExamSession; now: number }) {
  const start = new Date(s.scheduled_at).getTime();
  const opens = start - JOIN_EARLY_MS;
  const live = s.status === "in_progress";
  const waiting = s.status === "waiting";
  return (
    <div className="relative overflow-hidden rounded-3xl border border-slate-200/60 bg-white shadow-[0_18px_50px_-24px_rgba(15,27,61,0.25)]">
      <div className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-brand-400 via-brand-500 to-cyan-400" />
      <div className="p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-brand-700">
            <span className="h-2 w-2 animate-pulse2 rounded-full bg-brand-500" />
            {t.student.nextSession}
          </div>
          <StatusBadge status={s.status} className="px-3 py-1" />
        </div>

        <h2 className="mt-3 text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">{s.subject}</h2>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm text-ink-soft">
          <span className="flex items-center gap-2.5">
            <Avatar name={s.teacher.full_name} className="h-8 w-8 text-sm" />
            <span>
              <span className="block text-xs text-ink-muted">{t.student.teacher}</span>
              <span className="font-semibold text-ink">{s.teacher.full_name}</span>
            </span>
          </span>
          <span className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 font-semibold text-ink">
            <I.calendar className="h-[18px] w-[18px] text-brand-600" />
            {fmtDateTime(s.scheduled_at)}
          </span>
          <span className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 font-semibold text-ink">
            <I.clock className="h-[18px] w-[18px] text-brand-600" />
            {t.student.duration(s.duration_min)}
          </span>
          {s.ticket && (
            <span className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-2 font-bold text-brand-700 ring-1 ring-brand-200">
              <I.book className="h-[18px] w-[18px]" />
              {s.ticket.reserve ? t.ticket.reserveN(s.ticket.number) : t.ticket.ticketN(s.ticket.number)}
            </span>
          )}
        </div>

        <div className="mt-6 rounded-2xl bg-gradient-to-br from-brand-50/80 to-cyan-50/60 p-5 ring-1 ring-brand-100/70">
          {live || waiting ? (
            <div className="flex items-center gap-3 text-lg font-bold text-brand-800">
              <span className="relative flex h-3 w-3">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-brand-500" />
              </span>
              {live ? t.student.liveNow : t.student.waitingNow}
            </div>
          ) : now >= opens ? (
            <div className="flex items-center gap-3 text-lg font-bold text-brand-800">
              <I.check className="h-6 w-6 text-brand-600" />
              {t.student.openNow}
            </div>
          ) : (
            <div>
              <div className="mb-2 text-sm font-semibold text-ink-muted">{t.student.startsIn}</div>
              <Countdown ms={start - now} />
            </div>
          )}
        </div>

        <div className="mt-6">
          <div className="mb-3 text-sm font-semibold text-ink-muted">{t.student.readiness}</div>
          <Steps s={s} />
        </div>

        <div className="mt-7">
          <EnterButton s={s} now={now} big />
        </div>
      </div>
    </div>
  );
}

export default function StudentHome() {
  const { ready, user } = useRequireRole(["student"]);
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR<ExamSession[]>(ready ? "/me/sessions" : null, fetcher, { refreshInterval: 15000 });
  const now = useNow();
  const lastRefresh = useRef(0);

  const active = (data || []).filter((s) => ACTIVE.includes(s.status));
  const past = (data || []).filter((s) => !ACTIVE.includes(s.status)).reverse();
  const next = active[0];

  // Kirish vaqti kelganda serverdan yangi holatni (can_enter) darhol olamiz
  useEffect(() => {
    if (!next || next.can_enter) return;
    const opens = new Date(next.scheduled_at).getTime() - JOIN_EARLY_MS;
    if (now >= opens && now - lastRefresh.current > 5000) {
      lastRefresh.current = now;
      mutate();
    }
  }, [now, next, mutate]);

  if (!ready) return <PageLoader />;
  // F.I.Sh. tartibida ism ikkinchi so'z ("Aliyev Vali Karimovich" -> "Vali")
  const nameParts = (user?.full_name || "").trim().split(/\s+/);
  const firstName = nameParts[1] || nameParts[0] || "";

  return (
    <AppShell>
      {/* Salomlashish banneri */}
      <section className="relative mb-6 overflow-hidden rounded-3xl bg-gradient-to-br from-[#E6FAF6] via-[#E3F5FB] to-[#EAF1FE] ring-1 ring-brand-100/70">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/illustrations/login-hero.webp"
          alt=""
          draggable={false}
          style={HERO_MASK}
          className="pointer-events-none absolute bottom-0 right-0 hidden h-full w-auto max-w-[46%] select-none object-cover object-left md:block"
        />
        <div className="relative max-w-[640px] p-6 sm:p-9">
          <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">{t.student.hello(firstName)}</h1>
          <p className="mt-2 text-base text-ink-soft sm:text-lg">{t.student.heroText}</p>
          <div className="mt-6 grid grid-cols-3 gap-3 sm:max-w-[520px]">
            {[
              { icon: <I.calendar className="h-5 w-5" />, cls: "text-brand-600", v: String(active.length), l: t.student.upcomingCount },
              { icon: <I.check className="h-5 w-5" />, cls: "text-emerald-600", v: String(past.filter((s) => s.status !== "cancelled").length), l: t.student.doneCount },
              { icon: <I.clock className="h-5 w-5" />, cls: "text-amber-500", v: next ? nextLabel(next.scheduled_at) : "—", l: next ? t.student.nextAt : t.student.noNext },
            ].map((x) => (
              <div key={x.l} className="rounded-2xl bg-white/80 p-3 shadow-sm ring-1 ring-white backdrop-blur sm:p-4">
                <span className={x.cls}>{x.icon}</span>
                <div className="mt-1.5 text-xl font-extrabold tabular-nums text-ink sm:text-2xl">{x.v}</div>
                <div className="truncate text-xs font-medium text-ink-muted sm:text-sm">{x.l}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {error && (
        <div className="mb-4">
          <ErrorBox>{errMsg(error)}</ErrorBox>
        </div>
      )}
      {isLoading && !data && <PageLoader />}

      {data && !data.length && (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-brand-50 text-brand-600">
            <I.chat className="h-8 w-8" />
          </span>
          <div className="mt-4 text-xl font-bold text-ink">{t.student.emptyTitle}</div>
          <p className="mt-1 text-ink-muted">{t.student.emptyText}</p>
        </div>
      )}

      {data && data.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
          <div className="min-w-0 space-y-6">
            {next && <NextSessionCard s={next} now={now} />}

            {active.length > 1 && (
              <section>
                <h3 className="mb-3 text-lg font-bold text-ink">{t.student.otherUpcoming}</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  {active.slice(1).map((s) => (
                    <div key={s.id} className="flex min-w-0 flex-col rounded-2xl border border-slate-200/60 bg-white p-5 shadow-[0_8px_30px_-16px_rgba(15,27,61,0.15)]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate text-base font-bold text-ink">{s.subject}</div>
                          <div className="mt-0.5 truncate text-sm text-ink-muted">{s.teacher.full_name}</div>
                        </div>
                        <StatusBadge status={s.status} />
                      </div>
                      <div className="mt-4 flex flex-wrap gap-2 text-sm">
                        <span className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 font-semibold text-ink">
                          <I.calendar className="h-4 w-4 text-brand-600" />
                          {fmtDateTime(s.scheduled_at)}
                        </span>
                        <span className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 font-semibold text-ink">
                          <I.clock className="h-4 w-4 text-brand-600" />
                          {t.student.duration(s.duration_min)}
                        </span>
                      </div>
                      <div className="mt-4">
                        <EnterButton s={s} now={now} />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {past.length > 0 && (
              <section className="overflow-hidden rounded-2xl border border-slate-200/60 bg-white shadow-[0_8px_30px_-16px_rgba(15,27,61,0.15)]">
                <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                  <h3 className="text-lg font-bold text-ink">{t.student.history}</h3>
                  <span className="text-sm text-ink-muted">{t.student.historyHint}</span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {past.map((s, i) => (
                    <li key={s.id} className="flex items-center gap-4 px-5 py-3.5">
                      <span className="w-6 shrink-0 text-center text-sm font-semibold tabular-nums text-ink-muted">{i + 1}</span>
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-50 text-brand-600">
                        <I.chat className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-ink">{s.subject}</div>
                        <div className="truncate text-xs text-ink-muted">
                          {s.teacher.full_name} · {fmtDateTime(s.scheduled_at)}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        {s.grade_score !== null || s.decision === "rejected" ? <GradeBadge s={s} student size="lg" /> : <StatusBadge status={s.status} />}
                        {s.retake_requested ? (
                          <span className="text-xs font-semibold text-amber-700">{t.student.retakeWaiting}</span>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!confirm(t.student.retakeConfirm)) return;
                              try {
                                await api(`/sessions/${s.id}/retake-request`, { method: "POST", body: {} });
                                toast(t.student.retakeSent);
                                mutate();
                              } catch (e) { toast(errMsg(e), "err"); }
                            }}
                            className="text-xs font-bold text-brand-700 hover:underline"
                          >{t.student.retake}</button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          {/* Maslahatlar */}
          <aside className="h-fit rounded-2xl border border-slate-200/60 bg-white p-5 shadow-[0_8px_30px_-16px_rgba(15,27,61,0.15)] lg:sticky lg:top-24">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-50 text-amber-500">
                <I.info className="h-5 w-5" />
              </span>
              <h3 className="text-base font-bold text-ink">{t.student.tipsTitle}</h3>
            </div>
            <ul className="mt-4 space-y-3">
              {t.student.tips.map((tip) => (
                <li key={tip} className="flex gap-3 text-sm text-ink-soft">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600">
                    <I.check className="h-3 w-3" />
                  </span>
                  {tip}
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}
    </AppShell>
  );
}
