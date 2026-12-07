"use client";

import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { t } from "@/i18n";
import { api, errMsg, fetcher } from "@/lib/api";
import { fmtDateTime, isoToLocalInput } from "@/lib/time";
import type { SessionStatus } from "@/lib/types";
import { I } from "./icons";
import { Button, ErrorBox, Input, Modal, Spinner, StatusBadge, Textarea, useToast } from "./ui";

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

function defaultWindow() {
  const d = new Date();
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 5) * 5);
  const end = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  return { start: isoToLocalInput(d), end: isoToLocalInput(end) };
}

function NameList({ title, names, tone }: { title: string; names: string[]; tone: "amber" | "red" | "slate" }) {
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
    { revalidateOnFocus: false },
  );
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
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
    setSearch("");
    setMessage("");
    setErr("");
    setResult(null);
  }, [open]);

  // Jonli ketayotgan suhbatlar avvaldan chiqarib qo'yiladi
  useEffect(() => {
    if (data) setRemoved(new Set(data.filter((c) => c.live).map((c) => c.session_id)));
  }, [data]);

  const rows = data || [];
  const selected = rows.filter((c) => !removed.has(c.session_id));
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? rows.filter((c) => `${c.full_name} ${c.username} ${c.group || ""}`.toLowerCase().includes(q)) : rows;
  }, [rows, search]);

  const toggle = (id: string) =>
    setRemoved((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const close = () => !busy && onClose();

  const submit = async () => {
    setErr("");
    if (!selected.length) return setErr(T.needStudents);
    if (!start || !end) return setErr(T.needWindow);
    const a = new Date(start);
    const b = new Date(end);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return setErr(T.needWindow);
    if (b <= a) return setErr(T.badWindow);
    setBusy(true);
    try {
      const r = await api<Result>("/teacher/retake/bulk", {
        method: "POST",
        body: {
          session_ids: selected.map((c) => c.session_id),
          start_at: a.toISOString(),
          end_at: b.toISOString(),
          message,
        },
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

  if (result) {
    return (
      <Modal open={open} onClose={close} title={T.resultTitle} footer={<Button onClick={onClose}>{t.app.close}</Button>}>
        <div className="space-y-3">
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
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={close}
      wide
      title={
        <span className="flex items-center gap-2.5">
          <I.calendar className="h-5 w-5 text-brand-600" />
          {T.title}
        </span>
      }
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t.app.cancel}
          </Button>
          <Button loading={busy} disabled={!selected.length} onClick={submit}>
            {T.submit(selected.length)}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-sm text-ink-muted">{T.intro}</p>

        {/* Talabalar ro'yxati */}
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-ink">
              {T.students}{" "}
              <span className="font-normal text-ink-muted">· {T.count(selected.length, rows.length)}</span>
            </div>
            <div className="flex items-center gap-2">
              {removed.size > 0 && (
                <button
                  type="button"
                  onClick={() => setRemoved(new Set())}
                  className="rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50"
                >
                  {T.restore}
                </button>
              )}
              {rows.length > 8 && (
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t.app.search}
                  className="h-8 w-44 py-1 text-xs"
                />
              )}
            </div>
          </div>
          <div className="max-h-[320px] overflow-y-auto rounded-xl border border-slate-200">
            {isLoading && (
              <div className="flex justify-center py-8 text-brand-600">
                <Spinner />
              </div>
            )}
            {error && (
              <div className="p-3">
                <ErrorBox>{errMsg(error)}</ErrorBox>
              </div>
            )}
            {data && !rows.length && <div className="py-8 text-center text-sm text-ink-muted">{T.empty}</div>}
            {shown.map((c) => {
              const off = removed.has(c.session_id);
              return (
                <div
                  key={c.session_id}
                  className={clsx(
                    "flex items-center gap-3 border-b border-slate-100 px-3.5 py-2.5 last:border-b-0",
                    off && "bg-slate-50/80",
                  )}
                >
                  <div className={clsx("min-w-0 flex-1", off && "opacity-45")}>
                    <div className={clsx("truncate text-sm font-semibold text-ink", off && "line-through")}>{c.full_name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                      {c.group && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-ink-soft">{c.group}</span>}
                      <span className="truncate">{c.subject}</span>
                      <span>· {fmtDateTime(c.scheduled_at)}</span>
                    </div>
                  </div>
                  <div className={clsx("flex shrink-0 flex-wrap items-center justify-end gap-1.5", off && "opacity-45")}>
                    {c.live ? (
                      <span title={T.liveHint} className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-600 ring-1 ring-red-200">
                        {T.live}
                      </span>
                    ) : (
                      <span title={c.status === "in_progress" ? T.stuckHint : undefined}>
                        <StatusBadge status={c.status} />
                      </span>
                    )}
                    {!c.telegram_linked && (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200">
                        {T.noTelegram}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => toggle(c.session_id)}
                    title={off ? T.restore : T.remove}
                    aria-label={off ? T.restore : T.remove}
                    className={clsx(
                      "grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition",
                      off
                        ? "border-brand-200 text-brand-600 hover:bg-brand-50"
                        : "border-slate-200 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600",
                    )}
                  >
                    {off ? <I.plus className="h-4 w-4" /> : <I.trash className="h-4 w-4" />}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Vaqt oralig'i */}
        <div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-ink-soft">{T.start}</span>
              <Input type="datetime-local" value={start} max={end || undefined} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-ink-soft">{T.end}</span>
              <Input type="datetime-local" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
          <p className="mt-1.5 text-xs text-ink-muted">{T.windowHint}</p>
        </div>

        {/* Xabar */}
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-ink-soft">{T.message}</span>
          <Textarea
            value={message}
            maxLength={2000}
            rows={4}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={T.messagePlaceholder}
          />
          <span className="mt-1 block text-xs text-ink-muted">{T.messageHint}</span>
        </label>

        <ErrorBox>{err}</ErrorBox>
      </div>
    </Modal>
  );
}
