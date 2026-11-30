"use client";

import clsx from "clsx";
import { useRef, useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { I } from "@/components/icons";
import { Button, ErrorBox, PageLoader, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import type { Ticket } from "@/lib/types";

interface GroupTickets {
  group_id: string | null;
  group: string | null;
  reserve: boolean;
  tickets: Ticket[];
}

interface ImportResult {
  tickets_created: number;
  tickets_updated: number;
  tickets_removed: number;
  groups_created: string[];
}

export default function AdminTicketsPage() {
  const { ready } = useRequireRole(["admin"]);
  const toast = useToast();
  const { data, error, mutate } = useSWR<GroupTickets[]>(ready ? "/admin/tickets" : null, fetcher);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  if (!ready) return <PageLoader />;

  const upload = async (f: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", f);
      const r = await api<ImportResult>("/admin/tickets/import", { form, method: "POST" });
      toast(t.tickets.done(r.tickets_created, r.tickets_updated, r.tickets_removed));
      if (r.groups_created.length) toast(t.tickets.newGroups(r.groups_created.join(", ")));
      mutate();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const total = (data || []).reduce((n, g) => n + g.tickets.length, 0);

  return (
    <AppShell wide>
      <PageTitle
        title={t.tickets.title}
        sub={t.tickets.sub}
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".docx"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
            />
            <Button loading={busy} onClick={() => fileRef.current?.click()}>
              <I.download className="h-4 w-4 rotate-180" /> {busy ? t.tickets.uploading : t.tickets.upload}
            </Button>
          </>
        }
      />
      <p className="mb-5 rounded-2xl bg-brand-50/70 px-4 py-3 text-sm text-brand-800 ring-1 ring-brand-100">{t.tickets.uploadHint}</p>
      {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
      {!data ? (
        <PageLoader />
      ) : !data.length ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center text-ink-muted">{t.tickets.empty}</div>
      ) : (
        <>
          <div className="mb-4 text-sm font-semibold text-ink-soft">
            {data.length} · {t.tickets.count(total)}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {data.map((g) => {
              const key = g.group_id || "reserve";
              return (
                <section key={key} className="overflow-hidden rounded-2xl border border-slate-200/70 bg-white shadow-card">
                  <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
                    <div className="flex items-center gap-2.5 font-bold text-ink">
                      <span className={clsx("grid h-9 w-9 place-items-center rounded-xl", g.reserve ? "bg-amber-50 text-amber-600" : "bg-brand-50 text-brand-600")}>
                        {g.reserve ? <I.layers className="h-5 w-5" /> : <I.users className="h-5 w-5" />}
                      </span>
                      {g.reserve ? t.tickets.reserve : g.group}
                    </div>
                    <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-ink-soft">{t.tickets.count(g.tickets.length)}</span>
                  </header>
                  <ul className="divide-y divide-slate-100">
                    {g.tickets.map((tk) => {
                      const id = `${key}-${tk.number}`;
                      const isOpen = open === id;
                      return (
                        <li key={tk.id}>
                          <button
                            type="button"
                            onClick={() => setOpen(isOpen ? null : id)}
                            className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-slate-50"
                          >
                            <span className="w-20 shrink-0 text-sm font-extrabold text-brand-700">
                              {g.reserve ? t.ticket.reserveN(tk.number) : t.ticket.ticketN(tk.number)}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-sm text-ink-soft">{tk.questions[0]}</span>
                            <I.chevronDown className={clsx("h-4 w-4 shrink-0 text-ink-muted transition", isOpen && "rotate-180")} />
                          </button>
                          {isOpen && (
                            <ol className="space-y-2 bg-slate-50/60 px-5 pb-4 pt-1">
                              {tk.questions.map((q, i) => (
                                <li key={i} className="flex gap-2.5 text-sm leading-relaxed text-ink">
                                  <b className="text-brand-700">{i + 1}.</b>
                                  {q}
                                </li>
                              ))}
                            </ol>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      )}
    </AppShell>
  );
}
