"use client";

import clsx from "clsx";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { AppShell } from "@/components/AppShell";
import { I } from "@/components/icons";
import { Avatar, GradeBadge } from "@/components/SessionTable";
import { ErrorBox, PageLoader, StatusBadge } from "@/components/ui";
import { t } from "@/i18n";
import { errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime } from "@/lib/time";
import type { ExamSession } from "@/lib/types";

interface Rec {
  id: string;
  kind: string;
  status: string;
  part: number;
  duration_ms: number | null;
  url: string | null;
  error: string | null;
}

interface Item {
  session: ExamSession;
  recordings: Rec[];
}

interface History {
  student: {
    id: string;
    full_name: string;
    username: string;
    phone: string | null;
    group: string | null;
    is_active: boolean;
    telegram_linked: boolean;
    telegram_username: string | null;
  };
  sessions: Item[];
  archive: Item[];
}

const P = () => t.studentPage;

function fmtDur(ms: number | null) {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function Video({ r, many }: { r: Rec; many: boolean }) {
  const label = `${P().kind[r.kind] || r.kind}${many ? ` · ${P().part(r.part + 1)}` : ""}`;
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-50">
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-ink-soft">
        <span>{label}</span>
        {r.duration_ms ? <span className="tabular-nums text-ink-muted">{fmtDur(r.duration_ms)}</span> : null}
      </div>
      {r.url ? (
        // Videolar faqat bosilganda yuklanadi (preload="none") — sahifa tez ochiladi
        <video src={r.url} controls preload="none" className="aspect-video w-full bg-black" />
      ) : (
        <div className="grid aspect-video place-items-center bg-slate-100 px-4 text-center text-sm text-ink-muted">
          {r.status === "failed" ? (
            <span className="text-red-600">
              {P().videoFailed}
              {r.error ? <span className="mt-1 block text-xs text-red-500/80">{r.error.slice(0, 160)}</span> : null}
            </span>
          ) : r.status === "deleted" ? (
            P().noVideo
          ) : (
            P().videoPending
          )}
        </div>
      )}
    </div>
  );
}

function SessionCard({ it, archived }: { it: Item; archived?: boolean }) {
  const s = it.session;
  const counts = it.recordings.reduce<Record<string, number>>((m, r) => ((m[r.kind] = (m[r.kind] || 0) + 1), m), {});
  return (
    <article className={clsx("rounded-3xl border bg-white p-5 shadow-card", archived ? "border-slate-200" : "border-brand-100")}>
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="inline-flex items-center gap-2 font-bold text-ink">
          <I.calendar className="h-5 w-5 text-slate-400" />
          {fmtDateTime(s.scheduled_at)}
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-sm text-ink-soft">
          <I.file className="h-4 w-4 shrink-0 text-slate-400" />
          <span className="truncate">{s.subject}</span>
        </span>
        {s.ticket && <span className="rounded-md bg-brand-50 px-2 py-0.5 text-[11px] font-bold text-brand-700 ring-1 ring-brand-200">{t.ticket.ticketN(s.ticket.number)}</span>}
        <StatusBadge status={s.status} />
        <GradeBadge s={s} />
        <span className="text-xs text-ink-muted">{s.teacher.full_name}</span>
        <Link
          href={`/teacher/sessions/${s.id}/review`}
          className="ml-auto inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-ink transition hover:bg-slate-50"
        >
          <I.eye className="h-[18px] w-[18px]" /> {P().review}
        </Link>
      </header>
      {archived && s.archived_at && (
        <div className="mb-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-ink-soft">
          <I.layers className="h-3.5 w-3.5" /> {P().archivedAt(fmtDateTime(s.archived_at))}
        </div>
      )}
      {it.recordings.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {it.recordings.map((r) => (
            <Video key={r.id} r={r} many={(counts[r.kind] || 0) > 1} />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-ink-muted">{P().noVideo}</div>
      )}
    </article>
  );
}

export default function StudentPage() {
  const { ready } = useRequireRole(["teacher", "admin"]);
  const { id } = useParams<{ id: string }>();
  const { data, error } = useSWR<History>(ready && id ? `/teacher/students/${id}/history` : null, fetcher);
  const [tab, setTab] = useState<"sessions" | "archive">("sessions");

  if (!ready) return <PageLoader />;
  if (error)
    return (
      <AppShell wide>
        <ErrorBox>{errMsg(error)}</ErrorBox>
      </AppShell>
    );
  if (!data) return <PageLoader />;

  const st = data.student;
  const list = tab === "sessions" ? data.sessions : data.archive;
  const tabs = [
    { key: "sessions" as const, label: P().sessions, n: data.sessions.length, icon: <I.chat className="h-5 w-5" /> },
    { key: "archive" as const, label: P().archive, n: data.archive.length, icon: <I.layers className="h-5 w-5" /> },
  ];

  return (
    <AppShell wide>
      <Link href="/teacher" className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-soft hover:text-brand-700">
        <I.chevronDown className="h-4 w-4 rotate-90" /> {P().back}
      </Link>

      {/* Talaba ma'lumotlari */}
      <section className="mb-6 flex flex-wrap items-center gap-5 rounded-3xl border border-slate-200/70 bg-white p-6 shadow-card">
        <Avatar name={st.full_name} className="h-16 w-16 text-2xl" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-extrabold tracking-tight text-ink">{st.full_name}</h1>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-ink-soft">
            {st.group && (
              <span className="inline-flex items-center gap-1.5">
                <I.users className="h-4 w-4 text-slate-400" /> {st.group}
              </span>
            )}
            <span>
              {P().login}: <span className="font-mono">{st.username}</span>
            </span>
            {st.phone && (
              <span>
                {P().phone}: {st.phone}
              </span>
            )}
            <span className={st.telegram_linked ? "text-brand-700" : "text-amber-700"}>
              <I.send className="mr-1 inline h-4 w-4" />
              {P().telegram}: {st.telegram_linked ? (st.telegram_username ? `@${st.telegram_username}` : P().linked) : P().notLinked}
            </span>
            {!st.is_active && <span className="font-semibold text-red-600">{P().blocked}</span>}
          </div>
        </div>
      </section>

      {/* Bo'limlar */}
      <div className="mb-4 inline-flex gap-1 rounded-2xl bg-slate-100 p-1">
        {tabs.map((x) => (
          <button
            key={x.key}
            type="button"
            onClick={() => setTab(x.key)}
            className={clsx(
              "inline-flex h-11 items-center gap-2 rounded-xl px-5 text-[15px] font-bold transition",
              tab === x.key ? "bg-white text-brand-700 shadow-sm ring-1 ring-brand-100" : "text-ink-soft hover:text-ink",
            )}
          >
            {x.icon}
            {x.label}
            <span className={clsx("rounded-full px-2 py-0.5 text-xs", tab === x.key ? "bg-brand-50 text-brand-700" : "bg-white text-ink-muted")}>{x.n}</span>
          </button>
        ))}
      </div>

      {tab === "archive" && (
        <p className="mb-4 flex items-start gap-2 rounded-2xl bg-cyan-50/80 px-4 py-3 text-sm text-cyan-900 ring-1 ring-cyan-100">
          <I.info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-600" />
          {P().archiveHint}
        </p>
      )}

      {list.length ? (
        <div className="space-y-4">
          {list.map((it) => (
            <SessionCard key={it.session.id} it={it} archived={tab === "archive"} />
          ))}
        </div>
      ) : (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center text-ink-muted">
          {tab === "sessions" ? P().emptySessions : P().emptyArchive}
        </div>
      )}
    </AppShell>
  );
}
