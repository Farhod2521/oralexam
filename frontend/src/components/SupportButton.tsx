"use client";

import clsx from "clsx";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import useSWR from "swr";
import { t } from "@/i18n";
import { api, errMsg, fetcher } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";
import type { SupportList } from "@/lib/types";
import { I } from "./icons";
import { Button, Modal, Textarea, useToast } from "./ui";

const MAX = 2000;

/** O'quvchi uchun "Savol berish": savol Telegram'dagi supportga ketadi, javob savol ostida chiqadi. */
export function SupportButton() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const { data, mutate } = useSWR<SupportList>("/student/support", fetcher, {
    refreshInterval: open ? 8000 : 60000,
  });
  const unread = data?.unread ?? 0;

  // Oyna ochiq bo'lsa yangi javoblar "ko'rildi" deb belgilanadi, lekin oyna yopilguncha ajratib ko'rsatiladi
  useEffect(() => {
    if (!open || !data || unread === 0) return;
    const ids = data.items.filter((q) => q.answer && !q.answer_seen).map((q) => q.id);
    setFresh((s) => new Set([...s, ...ids]));
    api("/student/support/seen", { method: "POST" }).then(() => mutate()).catch(() => {});
  }, [open, data, unread, mutate]);

  const close = () => {
    setOpen(false);
    setFresh(new Set());
  };

  const send = async () => {
    const v = text.trim();
    if (v.length < 3) return;
    setSending(true);
    try {
      await api("/student/support", { body: { text: v } });
      setText("");
      toast(t.support.sent);
      await mutate();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setSending(false);
    }
  };

  const disabled = data ? !data.enabled : false;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative flex shrink-0 items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm font-semibold text-amber-800 transition hover:bg-amber-100"
        aria-label={t.support.button}
      >
        <I.help className="h-5 w-5" />
        <span className="hidden lg:inline">{t.support.button}</span>
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold text-white ring-2 ring-white">
            {unread}
          </span>
        )}
      </button>
      {open && createPortal(
      <Modal open onClose={close} title={t.support.title}>
        <p className="mb-3 text-sm text-ink-muted">{t.support.hint}</p>
        {disabled ? (
          <p className="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{t.support.disabled}</p>
        ) : (
          <div className="mb-4">
            <Textarea
              value={text}
              maxLength={MAX}
              placeholder={t.support.placeholder}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
              }}
              autoFocus
            />
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="text-xs text-ink-muted">{text.length}/{MAX}</span>
              <Button onClick={send} loading={sending} disabled={text.trim().length < 3}>
                {t.support.send}
              </Button>
            </div>
          </div>
        )}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-muted">{t.support.history}</div>
          {!data?.items.length ? (
            <p className="py-4 text-center text-sm text-ink-muted">{t.support.empty}</p>
          ) : (
            <ul className="max-h-[45vh] space-y-3 overflow-y-auto pr-1">
              {data.items.map((q) => (
                <li key={q.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="whitespace-pre-wrap break-words text-sm text-ink">{q.text}</div>
                  <div className="mt-1 text-[11px] text-ink-muted">{fmtDateTime(q.created_at)}</div>
                  {q.answer ? (
                    <div className={clsx("mt-2 rounded-lg px-3 py-2", fresh.has(q.id) ? "bg-emerald-100 ring-1 ring-emerald-300" : "bg-emerald-50")}>
                      <div className="mb-0.5 flex items-center gap-2 text-xs font-bold text-emerald-800">
                        <I.check className="h-4 w-4" />
                        {t.support.answer}
                        {fresh.has(q.id) && <span className="rounded bg-emerald-600 px-1.5 py-px text-[10px] text-white">{t.support.newAnswer}</span>}
                        <span className="ml-auto font-normal text-emerald-700/70">{fmtDateTime(q.answered_at)}</span>
                      </div>
                      <div className="whitespace-pre-wrap break-words text-sm text-emerald-950">{q.answer}</div>
                    </div>
                  ) : (
                    <div className="mt-2 text-xs italic text-ink-muted">{t.support.waiting}</div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>,
      document.body, // header backdrop-blur ichida fixed oyna qisilib qolmasin
      )}
    </>
  );
}
