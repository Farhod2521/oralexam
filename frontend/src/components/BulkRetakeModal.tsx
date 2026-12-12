"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { t } from "@/i18n";
import { api, errMsg, fetcher } from "@/lib/api";
import { isoToLocalInput } from "@/lib/time";
import type { SessionStatus } from "@/lib/types";
import { I } from "./icons";
import { Button, ErrorBox, Spinner, useToast } from "./ui";

type Candidate = {
  session_id: string;
  student_id: string;
  full_name: string;
  username: string;
  group: string | null;
  subject: string;
  status: SessionStatus;
  scheduled_at: string;
  telegram_linked: boolean;
  live: boolean;
};

type Result = {
  scheduled: number;
  telegram_sent: number;
  telegram_enabled: boolean;
  not_linked: string[];
  telegram_failed: string[];
  skipped: string[];
};

const AVATAR = [
  "bg-brand-50 text-brand-700",
  "bg-indigo-50 text-indigo-700",
  "bg-amber-50 text-amber-700",
  "bg-sky-50 text-sky-700",
  "bg-rose-50 text-rose-700",
  "bg-violet-50 text-violet-700",
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

function defaultWindow() {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 5) * 5);
  const end = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return { start: isoToLocalInput(d), end: isoToLocalInput(end) };
}

export function Check({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      onClick={onChange}
      className={clsx(
        "grid h-[18px] w-[18px] place-items-center rounded-[5px] border-[1.5px] transition",
        checked || indeterminate ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 bg-white hover:border-brand-400",
      )}
    >
      {indeterminate ? <span className="h-0.5 w-2 rounded bg-white" /> : checked && <I.check className="h-3 w-3" />}
    </button>
  );
}

export function NameList({ title, names, tone }: { title: string; names: string[]; tone: "amber" | "red" | "slate" }) {
  if (!names.length) return null;
  return (
    <div
      className={clsx(
        "rounded-xl border px-4 py-3 text-sm",
        tone === "amber" && "border-amber-200 bg-amber-50 text-amber-800",
        tone === "red" && "border-red-200 bg-red-50 text-red-700",
        tone === "slate" && "border-slate-200 bg-slate-50 text-ink-soft",
      )}
    >
      <div className="mb-1 font-semibold">
        {title} ({names.length})
      </div>
      <div className="leading-relaxed">{names.join(", ")}</div>
    </div>
  );
}

export function DateTimeField({ label, value, onChange, min, max }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string }) {
  return (
    <label className="block">
      <span className="mb-2 flex items-center gap-2 text-[15px] font-bold text-ink">
        <I.clock className="h-5 w-5 text-brand-600" />
        {label}
      </span>
      <span className="relative block">
        <I.calendar className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-muted" />
        <input
          type="datetime-local"
          value={value}
          min={min || undefined}
          max={max || undefined}
          onChange={(e) => onChange(e.target.value)}
          className="h-12 w-full rounded-xl border border-slate-200 bg-white pl-12 pr-4 text-[15px] text-ink outline-none transition focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
        />
      </span>
    </label>
  );
}

export function BulkRetakeModal({
  open,
  onClose,
  groupId,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  /** Sahifada guruh filtri tanlangan bo'lsa — faqat shu guruh talabalari chiqadi. */
  groupId?: string;
  onDone?: () => void;
}) {
  const T = t.teacher.bulkRetake;
  const toast = useToast();
  const { data, error, isLoading } = useSWR<Candidate[]>(
    open ? `/teacher/retake/candidates${groupId ? `?group_id=${encodeURIComponent(groupId)}` : ""}` : null,
    fetcher,
    // Modal ochiq turganda ro'yxat o'z-o'zidan yangilanmaydi — ko'rinib turgan ro'yxat = yuboriladigan ro'yxat
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  // Har ochilganda toza holat
  useEffect(() => {
    if (!open) return;
    const w = defaultWindow();
    setStart(w.start);
    setEnd(w.end);
    setRemoved(new Set());
    setChecked(new Set());
    setMessage("");
    setErr("");
    setResult(null);
  }, [open]);

  // Hozir jonli ketayotgan suhbatlar avvaldan chiqarib qo'yiladi (server ularni baribir o'tkazib yuboradi).
  // Faqat QO'SHAMIZ: ro'yxat serverdan qayta kelganda o'qituvchi o'chirgan talabalar qaytib kelmasligi kerak.
  useEffect(() => {
    if (!data) return;
    const live = data.filter((c) => c.live).map((c) => c.session_id);
    if (live.length) setRemoved((prev) => new Set([...prev, ...live]));
  }, [data]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, busy, onClose]);

  const rows = useMemo(() => (data || []).filter((c) => !removed.has(c.session_id)), [data, removed]);
  const allChecked = rows.length > 0 && rows.every((c) => checked.has(c.session_id));
  const someChecked = rows.some((c) => checked.has(c.session_id));
  const checkedCount = rows.filter((c) => checked.has(c.session_id)).length;

  const removeIds = (ids: string[]) => {
    setRemoved((prev) => new Set([...prev, ...ids]));
    setChecked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
  };
  const toggleCheck = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(rows.map((c) => c.session_id)));

  const submit = async () => {
    setErr("");
    if (!rows.length) return setErr(T.needStudents);
    if (!start || !end) return setErr(T.needWindow);
    const a = new Date(start);
    const b = new Date(end);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return setErr(T.needWindow);
    if (b <= a) return setErr(T.badWindow);
    setBusy(true);
    try {
      const r = await api<Result>("/teacher/retake/bulk", {
        method: "POST",
        body: { session_ids: rows.map((c) => c.session_id), start_at: a.toISOString(), end_at: b.toISOString(), message },
      });
      setResult(r);
      toast(T.done(r.scheduled, r.telegram_sent));
      onDone?.();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  const close = () => !busy && onClose();

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/45 p-4 backdrop-blur-[2px] sm:pt-[5vh]" onMouseDown={close}>
      <div className="w-full max-w-[1080px] overflow-hidden rounded-[28px] bg-white shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        {/* Sarlavha */}
        <div className="flex items-center gap-4 border-b border-slate-100 px-6 py-5">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100">
            <I.calendar className="h-7 w-7" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-2xl font-extrabold tracking-tight text-ink">{result ? T.resultTitle : T.title}</h3>
            <p className="mt-0.5 text-sm text-ink-muted sm:text-[15px]">{T.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label={t.app.close}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-slate-100 text-ink-soft transition hover:bg-slate-200 hover:text-ink"
          >
            <I.close className="h-5 w-5" />
          </button>
        </div>

        {result ? (
          <>
            <div className="space-y-3 px-6 py-6">
              <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
                <I.check className="h-5 w-5 shrink-0" />
                {T.done(result.scheduled, result.telegram_sent)}
              </div>
              {!result.telegram_enabled && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{T.tgOff}</div>
              )}
              <NameList title={T.notLinked} names={result.not_linked} tone="amber" />
              <NameList title={T.failed} names={result.telegram_failed} tone="red" />
              <NameList title={T.skipped} names={result.skipped} tone="slate" />
            </div>
            <div className="flex justify-end border-t border-slate-100 px-6 py-5">
              <Button size="lg" className="rounded-2xl px-8 text-base" onClick={onClose}>
                {t.app.close}
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-6 px-6 py-5">
              {/* Izoh */}
              <div className="flex items-start gap-3 rounded-2xl bg-cyan-50/80 px-5 py-4 text-[15px] text-ink">
                <I.info className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
                <span>{T.intro}</span>
              </div>

              {/* Talabalar ro'yxati */}
              <div>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <h4 className="text-xl font-extrabold text-ink">{T.students}</h4>
                  <span className="rounded-full bg-brand-50 px-3 py-1 text-sm font-bold text-brand-700">{T.countPill(rows.length)}</span>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {checkedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => removeIds(rows.filter((c) => checked.has(c.session_id)).map((c) => c.session_id))}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-semibold text-red-600 transition hover:bg-red-100"
                      >
                        <I.trash className="h-4 w-4" />
                        {T.removeSelected(checkedCount)}
                      </button>
                    )}
                    {removed.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setRemoved(new Set())}
                        className="rounded-xl px-3 py-1.5 text-sm font-semibold text-brand-700 transition hover:bg-brand-50"
                      >
                        {T.restoreN(removed.size)}
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-hidden rounded-2xl border border-slate-200/80">
                  <div className="max-h-[340px] overflow-auto">
                    <table className="w-full min-w-[640px] text-left">
                      <thead className="sticky top-0 z-10 bg-slate-50 text-[13px] font-bold text-ink">
                        <tr>
                          <th className="w-12 px-4 py-3.5">
                            <Check checked={allChecked} indeterminate={someChecked && !allChecked} onChange={toggleAll} label={T.colStudent} />
                          </th>
                          <th className="w-10 px-2 py-3.5">#</th>
                          <th className="px-3 py-3.5">{T.colStudent}</th>
                          <th className="px-3 py-3.5">{T.colGroup}</th>
                          <th className="px-3 py-3.5">{T.colSubject}</th>
                          <th className="w-24 px-4 py-3.5 text-right">{T.colActions}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((c, i) => (
                          <tr key={c.session_id} className="border-t border-slate-100 transition hover:bg-slate-50/60">
                            <td className="px-4 py-3">
                              <Check checked={checked.has(c.session_id)} onChange={() => toggleCheck(c.session_id)} label={c.full_name} />
                            </td>
                            <td className="px-2 py-3 text-sm font-bold text-ink">{i + 1}</td>
                            <td className="px-3 py-3">
                              <div className="flex items-center gap-3">
                                <span className={clsx("grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-bold", AVATAR[i % AVATAR.length])}>
                                  {initials(c.full_name)}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="truncate text-sm font-bold text-ink">{c.full_name}</span>
                                    {!c.telegram_linked && (
                                      <span title={T.noTelegram} className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-amber-50 text-amber-600 ring-1 ring-amber-200">
                                        <I.send className="h-3 w-3" />
                                      </span>
                                    )}
                                  </div>
                                  <div className="truncate text-xs text-ink-muted">{c.group || c.username}</div>
                                </div>
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-3 text-sm text-ink-soft">{c.group || "—"}</td>
                            <td className="max-w-[280px] px-3 py-3">
                              <div className="flex items-center gap-2 text-sm text-ink-soft">
                                <I.file className="h-[18px] w-[18px] shrink-0 text-ink-muted" />
                                <span className="truncate" title={c.subject}>{c.subject}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => removeIds([c.session_id])}
                                  title={T.remove}
                                  aria-label={T.remove}
                                  className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 text-red-500 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                                >
                                  <I.trash className="h-[18px] w-[18px]" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {isLoading && (
                      <div className="flex justify-center py-10 text-brand-600">
                        <Spinner />
                      </div>
                    )}
                    {error && (
                      <div className="p-4">
                        <ErrorBox>{errMsg(error)}</ErrorBox>
                      </div>
                    )}
                    {data && !rows.length && <div className="py-10 text-center text-sm text-ink-muted">{T.empty}</div>}
                  </div>
                </div>
              </div>

              {/* Vaqt oralig'i */}
              <div className="grid gap-5 sm:grid-cols-2">
                <DateTimeField label={T.start} value={start} onChange={setStart} max={end} />
                <DateTimeField label={T.end} value={end} onChange={setEnd} min={start} />
              </div>

              {/* Telegram xabari */}
              <label className="block">
                <span className="mb-2 flex items-center gap-2 text-[15px] font-bold text-ink">
                  <I.send className="h-5 w-5 text-brand-600" />
                  {T.message}
                </span>
                <textarea
                  value={message}
                  maxLength={2000}
                  rows={3}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={T.messagePlaceholder}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-[15px] text-ink outline-none transition placeholder:text-slate-400 focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
                />
                <span className="mt-2 flex items-center gap-2 text-sm text-ink-muted">
                  <I.info className="h-[18px] w-[18px] shrink-0 text-slate-400" />
                  {T.messageHint}.
                </span>
              </label>

              <ErrorBox>{err}</ErrorBox>
            </div>

            {/* Pastki tugmalar */}
            <div className="flex flex-wrap justify-end gap-3 border-t border-slate-100 px-6 py-5">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="h-14 rounded-2xl border border-slate-200 bg-white px-8 text-base font-bold text-ink transition hover:bg-slate-50 disabled:opacity-60"
              >
                {t.app.cancel}
              </button>
              <button
                type="button"
                disabled={busy || !rows.length}
                onClick={submit}
                className="inline-flex h-14 items-center gap-2.5 rounded-2xl bg-gradient-to-r from-brand-600 to-brand-700 px-8 text-base font-bold text-white shadow-lg shadow-brand-600/25 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy ? <Spinner className="h-5 w-5" /> : <I.send className="h-5 w-5" />}
                {T.submit(rows.length)}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
