"use client";

import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppShell, PageTitle } from "@/components/AppShell";
import { Check, DateTimeField, NameList } from "@/components/BulkRetakeModal";
import { I } from "@/components/icons";
import { Badge, Button, ErrorBox, PageLoader, StatusBadge, Toggle, confirmAsk, useToast } from "@/components/ui";
import { t } from "@/i18n";
import { api, errMsg } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime, isoToLocalInput, localInputToIso } from "@/lib/time";
import type { SessionStatus } from "@/lib/types";

type Action = "reopen" | "new" | "restart" | "retake" | "live" | "no_teacher" | "open" | "retaken";

interface PlanRow {
  student_id: string;
  full_name: string;
  username: string;
  action: Action;
  reason: "problem" | "retake" | "pending";
  listed: string | null;
  how: string | null;
  written_as: string | null;
  note: string | null;
  moved_from: string | null;
  reactivate: boolean;
  telegram_linked: boolean;
  status: SessionStatus | null;
  subject: string | null;
  teacher: string | null;
}

interface PlanGroup {
  group_id: string;
  group: string;
  all: boolean;
  auto: boolean;
  teacherless: boolean;
  rows: PlanRow[];
  unmatched: { name: string; reason: string; detail: string | null }[];
}

interface PlanTeacher {
  id: string;
  full_name: string;
  notify_chat_id: string | null;
  groups: string[];
  count: number;
}

interface Plan {
  groups: PlanGroup[];
  warnings: string[];
  teachers: PlanTeacher[];
  telegram_enabled: boolean;
  admin_chats: number;
}

interface ApplyResult {
  scheduled: number;
  counts: Record<string, number>;
  failed: { group: string; name: string; error: string }[];
  skipped: { group: string; name: string; action: string }[];
  telegram_enabled: boolean;
  telegram_sent: number;
  not_linked: string[];
  telegram_failed: string[];
  admin_chats: number;
  admin_messages: number;
  teachers: { name: string; groups: string[]; sent: boolean; reason: string | null }[];
}

const ACTIONABLE: Action[] = ["reopen", "new", "restart", "retake"];

const ACTION_TONE: Record<Action, string> = {
  reopen: "bg-brand-50 text-brand-700 ring-brand-200",
  new: "bg-sky-50 text-sky-700 ring-sky-200",
  restart: "bg-amber-50 text-amber-800 ring-amber-200",
  retake: "bg-rose-50 text-rose-700 ring-rose-200",
  live: "bg-slate-100 text-slate-600 ring-slate-200",
  no_teacher: "bg-red-50 text-red-700 ring-red-200",
  open: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  retaken: "bg-emerald-50 text-emerald-700 ring-emerald-200",
};

const REASON_TONE = { problem: "red", retake: "purple", pending: "blue" } as const;

function defaultWindow() {
  const s = new Date();
  s.setSeconds(0, 0);
  s.setMinutes(Math.ceil((s.getMinutes() + 1) / 5) * 5);
  const e = new Date(s);
  e.setDate(e.getDate() + 1);
  e.setHours(23, 59, 0, 0);
  return { start: isoToLocalInput(s), end: isoToLocalInput(e) };
}

const T = () => t.adminRetake;

function unmatchedText(u: { reason: string; detail: string | null }) {
  const r = T().unmatchedReason[u.reason] ?? T().unmatchedReason.none;
  return typeof r === "function" ? r(u.detail || "") : r;
}

function TeacherRow({ tch, onSaved }: { tch: PlanTeacher; onSaved: (chat: string | null) => void }) {
  const toast = useToast();
  const [v, setV] = useState(tch.notify_chat_id || "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ notify_chat_id: string | null }>(`/admin/retake/teachers/${tch.id}/chat`, {
        method: "PUT",
        body: { chat_id: v.trim() || null },
      });
      onSaved(r.notify_chat_id);
      toast(T().chatSaved, "ok");
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-ink">{tch.full_name}</div>
        <div className="text-xs text-ink-muted">
          {tch.groups.join(", ")} · {T().total(tch.count)}
        </div>
      </div>
      {tch.notify_chat_id ? (
        <Badge color="green">
          <I.check className="h-3.5 w-3.5" /> {T().chatOk}
        </Badge>
      ) : (
        <Badge color="yellow">{T().chatMissing}</Badge>
      )}
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder={T().chatId}
        inputMode="numeric"
        className="h-10 w-40 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
      />
      <Button size="sm" variant="secondary" loading={busy} disabled={(v.trim() || null) === tch.notify_chat_id} onClick={save}>
        {T().saveChat}
      </Button>
    </div>
  );
}

export default function AdminRetakePage() {
  const { ready } = useRequireRole(["admin"]);
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<string | null>(null);
  const [win, setWin] = useState(defaultWindow);
  const [message, setMessage] = useState("");
  const [allGroups, setAllGroups] = useState(false);
  const [planAll, setPlanAll] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planText, setPlanText] = useState("");
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!ready) return;
    api<{ text: string; sent_at: string | null }>("/admin/retake/draft")
      .then((d) => {
        setText(d.text);
        setSentAt(d.sent_at);
      })
      .catch((e) => {
        setText("");
        setErr(errMsg(e));
      });
  }, [ready]);

  const onText = (v: string) => {
    setText(v);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api("/admin/retake/draft", { method: "PUT", body: { text: v } }).catch(() => {});
    }, 800);
  };

  const check = async () => {
    if (text === null) return;
    setChecking(true);
    setErr(null);
    try {
      const p = await api<Plan>("/admin/retake/preview", { method: "POST", body: { text, all_groups: allGroups } });
      setPlan(p);
      setPlanText(text);
      setPlanAll(allGroups);
      // Jonli yoki o'qituvchisi yo'q qatorlar baribir bajarilmaydi
      setExcluded(new Set());
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setChecking(false);
    }
  };

  const stale = !!plan && (planText !== text || planAll !== allGroups);
  const selected = useMemo(
    () => (plan ? plan.groups.flatMap((g) => g.rows).filter((r) => ACTIONABLE.includes(r.action) && !excluded.has(r.student_id)) : []),
    [plan, excluded],
  );

  const toggle = (ids: string[], on: boolean) =>
    setExcluded((prev) => {
      const n = new Set(prev);
      ids.forEach((id) => (on ? n.delete(id) : n.add(id)));
      return n;
    });

  const send = async () => {
    if (!plan || stale) return;
    if (!win.start || !win.end) return setErr(T().needWindow);
    if (new Date(win.end) <= new Date(win.start)) return setErr(T().badWindow);
    if (!confirmAsk(T().confirm(selected.length))) return;
    clearTimeout(saveTimer.current); // yuborilgandan keyin eski qoralama qayta saqlanib qolmasin
    setSending(true);
    setErr(null);
    try {
      const r = await api<ApplyResult>("/admin/retake/apply", {
        method: "POST",
        body: {
          text: planText,
          start_at: localInputToIso(win.start),
          end_at: localInputToIso(win.end),
          message,
          exclude: Array.from(excluded),
          all_groups: planAll,
        },
      });
      setResult(r);
      setPlan(null);
      setText("");
      setSentAt(new Date().toISOString());
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  if (!ready || text === null) return <PageLoader />;

  return (
    <AppShell wide>
      <PageTitle title={T().title} sub={T().sub} />

      {result ? (
        <ResultView r={result} onAgain={() => setResult(null)} />
      ) : (
        <>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            {/* 1. Ro'yxat */}
            <section className="rounded-3xl border border-slate-200/70 bg-white p-5 shadow-card">
              <h2 className="mb-1 text-lg font-extrabold text-ink">{T().step1}</h2>
              <p className="mb-3 text-sm text-ink-muted">{T().textHint}</p>
              <textarea
                value={text}
                onChange={(e) => onText(e.target.value)}
                rows={20}
                spellCheck={false}
                className="w-full resize-y rounded-2xl border border-slate-200 bg-slate-50/60 px-4 py-3 font-mono text-[13px] leading-relaxed text-ink outline-none transition focus:border-brand-400 focus:bg-white focus:ring-4 focus:ring-brand-100"
              />
              {sentAt && <div className="mt-2 text-xs text-ink-muted">{T().lastSent(fmtDateTime(sentAt))}</div>}
            </section>

            {/* 2. Oyna va xabar */}
            <section className="flex flex-col gap-4 rounded-3xl border border-slate-200/70 bg-white p-5 shadow-card">
              <h2 className="text-lg font-extrabold text-ink">{T().step2}</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <DateTimeField label={T().start} value={win.start} max={win.end} onChange={(v) => setWin((w) => ({ ...w, start: v }))} />
                <DateTimeField label={T().end} value={win.end} min={win.start} onChange={(v) => setWin((w) => ({ ...w, end: v }))} />
              </div>
              <label className="block">
                <span className="mb-2 flex items-center gap-2 text-[15px] font-bold text-ink">
                  <I.send className="h-5 w-5 text-brand-600" />
                  {T().message}
                </span>
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={2000}
                  rows={3}
                  placeholder={T().messagePlaceholder}
                  className="w-full resize-y rounded-xl border border-slate-200 px-4 py-3 text-[15px] text-ink outline-none transition focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
                />
                <span className="mt-1.5 flex items-start gap-1.5 text-xs text-ink-muted">
                  <I.info className="mt-px h-4 w-4 shrink-0 text-slate-400" />
                  {T().messageHint}
                </span>
              </label>
              <div className="rounded-2xl border border-brand-100 bg-brand-50/50 px-4 py-3">
                <Toggle checked={allGroups} onChange={setAllGroups} label={<span className="font-semibold text-ink">{T().allGroups}</span>} />
                <p className="mt-1.5 pl-14 text-xs text-ink-muted">{T().allGroupsHint}</p>
              </div>
              <ul className="space-y-2 rounded-2xl bg-cyan-50/80 px-4 py-3 text-sm text-cyan-900 ring-1 ring-cyan-100">
                {T().rules.map((r, i) => (
                  <li key={i} className="flex gap-2">
                    <I.check className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                    {r}
                  </li>
                ))}
              </ul>
              <Button className="mt-auto h-12 text-base" loading={checking} onClick={check} disabled={!text.trim() && !allGroups}>
                <I.eye className="h-5 w-5" /> {checking ? T().checking : T().check}
              </Button>
            </section>
          </div>

          {err && (
            <div className="mt-5">
              <ErrorBox>{err}</ErrorBox>
            </div>
          )}

          {plan && (
            <div className="mt-6 space-y-5">
              <h2 className="text-lg font-extrabold text-ink">{T().step3}</h2>
              {stale && <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">{T().stale}</div>}
              {!plan.telegram_enabled && <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{T().tgOff}</div>}
              {plan.warnings.length > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  <div className="mb-1 font-bold">{T().warnings}</div>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {plan.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {plan.groups.map((g) => (
                <GroupCard key={g.group_id} g={g} excluded={excluded} toggle={toggle} />
              ))}

              {plan.teachers.length > 0 && (
                <section className="overflow-hidden rounded-3xl border border-slate-200/70 bg-white shadow-card">
                  <header className="border-b border-slate-100 px-5 py-4">
                    <div className="flex items-center gap-2 text-lg font-extrabold text-ink">
                      <I.users className="h-5 w-5 text-brand-600" /> {T().teachers}
                    </div>
                    <p className="mt-1 text-sm text-ink-muted">{T().teachersHint}</p>
                  </header>
                  <div className="divide-y divide-slate-100">
                    {plan.teachers.map((tch) => (
                      <TeacherRow
                        key={tch.id}
                        tch={tch}
                        onSaved={(chat) =>
                          setPlan((p) => p && { ...p, teachers: p.teachers.map((x) => (x.id === tch.id ? { ...x, notify_chat_id: chat } : x)) })
                        }
                      />
                    ))}
                  </div>
                </section>
              )}

              <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200/70 bg-white/95 px-5 py-4 shadow-lg backdrop-blur">
                <div className="flex items-center gap-2 text-sm text-ink-soft">
                  <I.send className="h-4 w-4 text-brand-600" />
                  {T().adminChats(plan.telegram_enabled ? plan.admin_chats : 0)}
                </div>
                <button
                  type="button"
                  onClick={send}
                  disabled={sending || stale || !selected.length}
                  className="inline-flex h-14 items-center gap-2.5 rounded-2xl bg-gradient-to-r from-brand-500 to-brand-700 px-7 text-lg font-bold text-white shadow-lg shadow-brand-600/25 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {sending ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <I.send className="h-5 w-5" />}
                  {T().send(selected.length)}
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}

function GroupCard({ g, excluded, toggle }: { g: PlanGroup; excluded: Set<string>; toggle: (ids: string[], on: boolean) => void }) {
  const actionable = g.rows.filter((r) => ACTIONABLE.includes(r.action));
  const ids = actionable.map((r) => r.student_id);
  const on = ids.filter((id) => !excluded.has(id)).length;
  const counts = g.rows.reduce<Record<string, number>>((m, r) => ((m[r.reason] = (m[r.reason] || 0) + 1), m), {});
  return (
    <section className="overflow-hidden rounded-3xl border border-slate-200/70 bg-white shadow-card">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-600">
          <I.users className="h-5 w-5" />
        </span>
        <div className="text-lg font-extrabold text-ink">{g.group}</div>
        <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700">{T().total(on)}</span>
        {g.all && <Badge color="purple">{T().all}</Badge>}
        {g.auto && <Badge color="slate">{T().autoGroup}</Badge>}
        {g.teacherless && <Badge color="blue">{T().teacherless}</Badge>}
        <div className="ml-auto flex flex-wrap gap-1.5">
          {(Object.keys(counts) as PlanRow["reason"][]).map((k) => (
            <Badge key={k} color={REASON_TONE[k]}>
              {T().reason[k]}: {counts[k]}
            </Badge>
          ))}
        </div>
      </header>
      {g.rows.length === 0 ? (
        <div className="px-5 py-6 text-sm text-ink-muted">{T().empty}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-bold uppercase tracking-wide text-ink-muted">
              <tr>
                <th className="w-12 px-5 py-3">
                  <Check
                    checked={on === ids.length && ids.length > 0}
                    indeterminate={on > 0 && on < ids.length}
                    onChange={() => toggle(ids, on < ids.length)}
                    label={g.group}
                  />
                </th>
                <th className="w-10 py-3">#</th>
                <th className="py-3 pr-4">{T().colStudent}</th>
                <th className="py-3 pr-4">{T().colReason}</th>
                <th className="py-3 pr-4">{T().colNow}</th>
                <th className="py-3 pr-5">{T().colAction}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {g.rows.map((r, i) => {
                const can = ACTIONABLE.includes(r.action);
                const checked = can && !excluded.has(r.student_id);
                return (
                  <tr key={r.student_id} className={clsx(!checked && "bg-slate-50/60 text-ink-muted")}>
                    <td className="px-5 py-3">
                      {can && <Check checked={checked} onChange={() => toggle([r.student_id], !checked)} label={r.full_name} />}
                    </td>
                    <td className="py-3 tabular-nums text-ink-muted">{i + 1}</td>
                    <td className="py-3 pr-4">
                      <div className={clsx("flex items-center gap-1.5 font-semibold", checked ? "text-ink" : "text-ink-muted line-through")}>
                        {r.full_name}
                        {!r.telegram_linked && (
                          <span title={T().noTelegram} className="grid h-5 w-5 place-items-center rounded-full bg-amber-50 text-amber-600">
                            <I.send className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-1.5 text-xs">
                        {r.how === "fuzzy" && r.written_as && <Badge color="yellow">{T().fuzzy(r.written_as)}</Badge>}
                        {r.moved_from && <Badge color="purple">{T().movedFrom(r.moved_from)}</Badge>}
                        {r.reactivate && <Badge color="yellow">{T().reactivate}</Badge>}
                        {r.note && <span className="text-ink-muted">({r.note})</span>}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <Badge color={REASON_TONE[r.reason]}>{T().reason[r.reason]}</Badge>
                    </td>
                    <td className="py-3 pr-4">{r.status ? <StatusBadge status={r.status} /> : <span className="text-xs text-ink-muted">{T().noSession}</span>}</td>
                    <td className="py-3 pr-5">
                      <span className={clsx("inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset", ACTION_TONE[r.action])}>
                        {T().action[r.action]}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {g.unmatched.length > 0 && (
        <div className="border-t border-red-100 bg-red-50/70 px-5 py-3 text-sm text-red-700">
          <div className="mb-1 font-bold">
            {T().unmatched} ({g.unmatched.length})
          </div>
          <ul className="space-y-0.5">
            {g.unmatched.map((u, i) => (
              <li key={i}>
                <b>{u.name}</b> — {unmatchedText(u)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ResultView({ r, onAgain }: { r: ApplyResult; onAgain: () => void }) {
  return (
    <section className="space-y-4 rounded-3xl border border-slate-200/70 bg-white p-6 shadow-card">
      <div className="flex items-center gap-3">
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600">
          <I.check className="h-6 w-6" />
        </span>
        <div>
          <h2 className="text-xl font-extrabold text-ink">{T().resultTitle}</h2>
          <p className="text-sm text-ink-soft">{T().resultDone(r.scheduled, r.telegram_sent)}</p>
        </div>
      </div>
      {!r.telegram_enabled && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{T().tgOff}</div>}
      <div className="flex flex-wrap gap-2">
        {Object.entries(r.counts).map(([k, n]) => (
          <span key={k} className={clsx("rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset", ACTION_TONE[k as Action])}>
            {T().action[k]}: {n}
          </span>
        ))}
      </div>
      {r.telegram_enabled && <div className="text-sm text-ink-soft">{T().adminSent(r.admin_messages)}</div>}
      {r.teachers.length > 0 && (
        <ul className="space-y-1 text-sm">
          {r.teachers.map((tc) => (
            <li key={tc.name} className="flex flex-wrap items-center gap-2">
              <b className="text-ink">{tc.name}</b>
              <span className="text-ink-muted">{tc.groups.join(", ")}</span>
              {tc.sent ? <Badge color="green">{T().teacherSent}</Badge> : <Badge color="yellow">{T().teacherReason[tc.reason || ""] || "—"}</Badge>}
            </li>
          ))}
        </ul>
      )}
      <NameList title={T().notLinked} names={r.not_linked} tone="amber" />
      <NameList title={T().failed} names={r.telegram_failed} tone="red" />
      <NameList title={T().purgeFailed} names={r.failed.map((f) => `${f.name} (${f.group}): ${f.error}`)} tone="red" />
      <NameList title={T().skipped} names={r.skipped.map((s) => `${s.name} (${s.group}) — ${T().action[s.action] || s.action}`)} tone="slate" />
      <Button variant="secondary" onClick={onAgain}>
        {T().again}
      </Button>
    </section>
  );
}
