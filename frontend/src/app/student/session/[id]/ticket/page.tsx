"use client";

import clsx from "clsx";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { I } from "@/components/icons";
import { StudentStepper } from "@/components/StudentStepper";
import { Button, ErrorBox, PageLoader } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { studentNextStep } from "@/lib/steps";
import type { ExamSession, Ticket } from "@/lib/types";

export default function TicketPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { ready } = useRequireRole(["student"]);
  const { data: s } = useSWR<ExamSession>(ready ? `/sessions/${id}` : null, fetcher);
  const { data: tickets, error: tErr } = useSWR<Ticket[]>(ready ? `/sessions/${id}/tickets` : null, fetcher);
  const { mutate } = useSWRConfig();
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (s?.ticket && !sel) setSel(s.ticket.id);
  }, [s?.ticket, sel]);

  const { own, reserve } = useMemo(
    () => ({ own: (tickets || []).filter((x) => !x.reserve), reserve: (tickets || []).filter((x) => x.reserve) }),
    [tickets],
  );

  if (!ready || !s || (!tickets && !tErr)) return <PageLoader />;

  const locked = !["scheduled", "waiting"].includes(s.status);
  const chosen = (tickets || []).find((x) => x.id === sel) || null;
  const label = (x: Ticket) => (x.reserve ? t.ticket.reserveN(x.number) : t.ticket.ticketN(x.number));

  const submit = async () => {
    if (!sel) return setError(t.ticket.pickFirst);
    setBusy(true);
    setError("");
    try {
      const updated = s.ticket?.id === sel ? s : await api<ExamSession>(`/sessions/${id}/ticket`, { body: { ticket_id: sel } });
      // Keyingi sahifalar keshdagi eski sessiyani (biletsiz) ko'rib, bu yerga qaytarmasin
      await mutate(`/sessions/${id}`, updated, { revalidate: false });
      await mutate("/me/sessions");
      router.push(studentNextStep(updated));
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const Grid = ({ items, reserveSet }: { items: Ticket[]; reserveSet?: boolean }) => (
    <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-6 sm:gap-3">
      {items.map((x) => {
        const on = sel === x.id;
        return (
          <button
            key={x.id}
            type="button"
            disabled={locked}
            onClick={() => {
              setSel(x.id);
              setError("");
            }}
            aria-pressed={on}
            className={clsx(
              "relative flex aspect-square flex-col items-center justify-center rounded-2xl border-2 transition disabled:cursor-not-allowed",
              on
                ? "border-brand-500 bg-brand-500 text-white shadow-lg shadow-brand-600/25"
                : "border-slate-200 bg-white text-ink hover:border-brand-300 hover:bg-brand-50/50",
            )}
          >
            {on && (
              <span className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-white text-brand-600">
                <I.check className="h-3 w-3" />
              </span>
            )}
            <span className="text-2xl font-extrabold leading-none tabular-nums sm:text-3xl">
              {reserveSet ? `Z${x.number}` : x.number}
            </span>
            <span className={clsx("mt-1 text-[10px] font-bold uppercase tracking-wider", on ? "text-white/80" : "text-ink-muted")}>
              {reserveSet ? "zaxira" : "bilet"}
            </span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F6F9FC] pb-28 sm:pb-10">
      <StudentStepper current={0} />
      <main className="mx-auto max-w-3xl px-4 pt-5 sm:px-6 sm:pt-8">
        <section className="rounded-3xl border border-slate-200/60 bg-white p-5 shadow-[0_10px_40px_-18px_rgba(15,27,61,0.18)] sm:p-8">
          <div className="flex items-start gap-4">
            <span className="hidden h-14 w-14 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-600 ring-1 ring-brand-100 sm:grid">
              <I.book className="h-7 w-7" />
            </span>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight text-ink sm:text-2xl">{t.ticket.title}</h1>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-muted sm:text-base">{t.ticket.hint}</p>
              <p className="mt-2 text-sm font-medium text-ink-soft">
                {s.subject} · {s.teacher.full_name}
              </p>
            </div>
          </div>

          {locked && <div className="mt-5 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">{t.ticket.locked}</div>}
          {tErr && <div className="mt-5"><ErrorBox>{errMsg(tErr)}</ErrorBox></div>}
          {tickets && !tickets.length && <div className="mt-5 rounded-2xl bg-slate-50 px-4 py-6 text-center text-ink-muted">{t.ticket.noTickets}</div>}

          {own.length > 0 && (
            <div className="mt-6">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-ink">
                <I.users className="h-4 w-4 text-brand-600" />
                {t.ticket.group(own[0].group || s.student.group?.name || "")}
              </div>
              <Grid items={own} />
            </div>
          )}
          {reserve.length > 0 && (
            <div className="mt-6">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-ink-soft">
                <I.layers className="h-4 w-4 text-ink-muted" />
                {t.ticket.reserve}
              </div>
              <Grid items={reserve} reserveSet />
            </div>
          )}
        </section>

        {chosen && (
          <section className="mt-4 rounded-3xl border border-brand-200 bg-gradient-to-br from-brand-50 to-white p-5 shadow-sm sm:p-7">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-bold uppercase tracking-wider text-brand-700">{t.ticket.questions}</div>
              <span className="rounded-full bg-brand-600 px-3 py-1 text-sm font-extrabold text-white">{label(chosen)}</span>
            </div>
            <ol className="mt-4 space-y-3">
              {chosen.questions.map((q, i) => (
                <li key={i} className="flex gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white text-sm font-bold text-brand-700 ring-1 ring-brand-200">
                    {i + 1}
                  </span>
                  <span className="pt-0.5 text-[15px] leading-relaxed text-ink">{q}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        <div className="mt-4">
          <ErrorBox>{error}</ErrorBox>
        </div>

        {/* Tasdiqlash: telefonda pastga yopishgan panel */}
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 p-3 backdrop-blur sm:static sm:mt-5 sm:border-0 sm:bg-transparent sm:p-0">
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            {chosen && (
              <span className="hidden shrink-0 text-sm font-semibold text-ink-soft sm:inline">
                {t.ticket.chosen}: <b className="text-brand-700">{label(chosen)}</b>
              </span>
            )}
            <Button size="lg" className="w-full sm:ml-auto sm:w-auto" disabled={!sel || (locked && !s.ticket)} loading={busy} onClick={submit}>
              {chosen ? `${label(chosen)} — ${t.ticket.confirm}` : t.ticket.pickFirst}
            </Button>
          </div>
        </div>
      </main>
    </div>
  );
}
