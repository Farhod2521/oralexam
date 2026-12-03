"use client";

import clsx from "clsx";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LangSwitcher } from "@/components/LangSwitcher";
import { TelegramIcon } from "@/components/TelegramIcon";
import { ErrorBox, Icon, Logo, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { api, errMsg, setRemember, setToken } from "@/lib/api";
import { homeFor, useAuth } from "@/lib/auth";
import type { User } from "@/lib/types";

interface Opt { id: string; name: string }
interface Found { id: string; full_name: string; registered: boolean }
type Status = "pending" | "linked" | "approved" | "expired";

export default function RegisterPage() {
  const router = useRouter();
  const { user, loading, setUser } = useAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [groups, setGroups] = useState<Opt[]>([]);
  const [groupId, setGroupId] = useState("");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [picked, setPicked] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  const [reg, setReg] = useState<{ token: string; bot_url: string } | null>(null);
  const [status, setStatus] = useState<Status>("pending");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!loading && user) router.replace(homeFor(user.role));
  }, [user, loading, router]);

  useEffect(() => {
    api<{ enabled: boolean }>("/auth/register/config", { noRedirect: true }).then((c) => setEnabled(c.enabled)).catch(() => setEnabled(false));
    api<Opt[]>("/auth/register/groups", { noRedirect: true }).then(setGroups).catch((e) => setError(errMsg(e)));
  }, []);

  // ism bo'yicha qidiruv (debounce)
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    setFound(null);
    if (!groupId || picked || q.trim().replace(/\s/g, "").length < 2) return;
    timer.current = setTimeout(async () => {
      setSearching(true);
      try {
        setFound(await api<Found[]>(`/auth/register/students?group_id=${groupId}&q=${encodeURIComponent(q.trim())}`, { noRedirect: true }));
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setSearching(false);
      }
    }, 300);
  }, [q, groupId, picked]);

  // Telegram'dagi tasdiqni kutish
  useEffect(() => {
    if (!reg) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api<{ status: Status; access_token?: string; user?: User }>(`/auth/register/status/${reg.token}`, { noRedirect: true });
        if (stop) return;
        setStatus(r.status);
        if (r.status === "approved" && r.access_token && r.user) {
          stop = true;
          setRemember(true);
          setToken(r.access_token);
          setUser(r.user);
          router.replace(r.user.must_change_password ? "/change-password" : homeFor(r.user.role));
          return;
        }
        if (r.status === "expired") return;
      } catch {
        /* tarmoq uzilishi — keyingi urinish */
      }
      if (!stop) setTimeout(tick, 2000);
    };
    const first = setTimeout(tick, 1500);
    return () => {
      stop = true;
      clearTimeout(first);
    };
  }, [reg, router, setUser]);

  const start = async () => {
    if (!picked) return;
    setError("");
    setBusy(true);
    try {
      const r = await api<{ token: string; bot_url: string }>("/auth/register/start", { body: { student_id: picked.id }, noRedirect: true });
      setReg(r);
      setStatus("pending");
      window.open(r.bot_url, "_blank", "noopener");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setReg(null);
    setStatus("pending");
  };

  const field = "flex h-[56px] items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 transition focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100";

  return (
    <div className="relative min-h-screen bg-gradient-to-br from-[#F5F9FD] via-[#EFF6FB] to-[#EAF7F6] px-4 pb-8 pt-20 sm:py-14">
      <LangSwitcher className="absolute right-4 top-4 z-20 sm:right-8 sm:top-6" />
      <div className="mx-auto w-full max-w-[520px]">
        <div className="rounded-[32px] border border-white bg-white/95 px-5 py-9 shadow-[0_30px_80px_-24px_rgba(15,27,61,0.22)] sm:px-10 sm:py-11">
          <div className="flex justify-center"><Logo /></div>
          <h1 className="mt-7 text-center text-[28px] font-extrabold tracking-tight text-ink sm:text-[32px]">{t.register.title}</h1>
          <p className="mt-2 text-center text-ink-muted">{t.register.subtitle}</p>

          {enabled === false && <div className="mt-6"><ErrorBox>{t.register.disabled}</ErrorBox></div>}

          {!reg ? (
            <div className="mt-8 space-y-5">
              {/* 1. Guruh */}
              <label className="block">
                <span className="mb-1.5 block text-sm font-semibold text-ink-soft">1. {t.register.group}</span>
                <div className={field}>
                  <span className="text-slate-500"><svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6M16 5.2a3 3 0 010 5.6M17.5 14.6c1.7.5 2.8 1.9 3.2 4.4" /></svg></span>
                  <select
                    className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none"
                    value={groupId}
                    onChange={(e) => { setGroupId(e.target.value); setPicked(null); setQ(""); }}
                  >
                    <option value="">{t.register.pickGroup}</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </div>
              </label>

              {/* 2. Ism-familiya */}
              <div className={clsx(!groupId && "pointer-events-none opacity-50")}>
                <span className="mb-1.5 block text-sm font-semibold text-ink-soft">2. {t.register.name}</span>
                {picked ? (
                  <div className="flex items-center gap-3 rounded-2xl border-2 border-brand-400 bg-brand-50 px-4 py-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-600 text-white">{Icon.check("h-5 w-5")}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold text-ink">{picked.full_name}</span>
                      <span className="block text-xs text-ink-muted">{groups.find((g) => g.id === groupId)?.name}{picked.registered ? ` · ${t.register.registered}` : ""}</span>
                    </span>
                    <button type="button" onClick={() => { setPicked(null); }} className="text-sm font-semibold text-brand-700 hover:underline">{t.register.change}</button>
                  </div>
                ) : (
                  <div className="relative">
                    <div className={field}>
                      <span className="text-slate-500">{Icon.user("h-6 w-6")}</span>
                      <input
                        className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-slate-400"
                        placeholder={t.register.namePh}
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        autoComplete="off"
                        disabled={!groupId}
                      />
                      {searching && <Spinner className="h-5 w-5 text-brand-600" />}
                    </div>
                    {groupId && q.trim().length > 0 && q.trim().replace(/\s/g, "").length < 2 && (
                      <div className="mt-1.5 text-xs text-ink-muted">{t.register.typeMore}</div>
                    )}
                    {found && (
                      <div className="absolute inset-x-0 top-[62px] z-10 max-h-72 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl">
                        {found.length === 0 ? (
                          <div className="px-3 py-3 text-sm text-ink-muted">{t.register.notFound}</div>
                        ) : found.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => { setPicked(s); setFound(null); }}
                            className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-brand-50"
                          >
                            <span className="font-semibold text-ink">{s.full_name}</span>
                            {s.registered && <span className="shrink-0 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700">✈ {t.register.registered}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <ErrorBox>{error}</ErrorBox>

              {/* 3. Telegram */}
              <button
                type="button"
                disabled={!picked || busy || enabled === false}
                onClick={start}
                className="flex h-[58px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#229ED9] text-lg font-bold text-white shadow-lg shadow-sky-500/25 transition hover:brightness-105 disabled:opacity-50"
              >
                {busy ? <Spinner /> : <TelegramIcon />} {t.register.tgButton}
              </button>
            </div>
          ) : (
            <div className="mt-8">
              <div className="flex items-center gap-3 rounded-2xl bg-sky-50 px-4 py-3 ring-1 ring-sky-200">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#229ED9] text-white"><TelegramIcon className="h-6 w-6" /></span>
                <span className="min-w-0">
                  <span className="block font-bold text-ink">{t.register.waitingTitle}</span>
                  <span className="block truncate text-sm text-ink-muted">{picked?.full_name}</span>
                </span>
              </div>
              <ol className="mt-5 space-y-3">
                {t.register.steps.map((s, i) => {
                  const done = (status === "linked" && i < 2) || status === "approved";
                  return (
                    <li key={i} className="flex items-start gap-3">
                      <span className={clsx("grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold", done ? "bg-emerald-500 text-white" : "bg-slate-100 text-ink-soft")}>{done ? "✓" : i + 1}</span>
                      <span className="pt-0.5 text-[15px] leading-snug text-ink">{s}</span>
                    </li>
                  );
                })}
              </ol>
              <div className={clsx("mt-6 flex items-center gap-2.5 rounded-2xl px-4 py-3 text-sm font-semibold",
                status === "expired" ? "bg-red-50 text-red-700" : status === "linked" ? "bg-emerald-50 text-emerald-800" : "bg-slate-50 text-ink-soft")}>
                {status === "expired" ? "⏳" : <Spinner className="h-4 w-4" />}
                {status === "expired" ? t.register.expired : status === "linked" ? t.register.linked : status === "approved" ? t.register.success : t.register.waiting}
              </div>
              <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
                {status === "expired" ? (
                  <button type="button" onClick={reset} className="h-12 rounded-2xl bg-brand-600 font-bold text-white sm:col-span-2">{t.register.restart}</button>
                ) : (
                  <>
                    <a href={reg.bot_url} target="_blank" rel="noopener noreferrer" className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-[#229ED9] font-bold text-white">
                      <TelegramIcon className="h-5 w-5" /> {t.register.openAgain}
                    </a>
                    <button type="button" onClick={reset} className="h-12 rounded-2xl border border-slate-200 font-semibold text-ink-soft hover:bg-slate-50">{t.register.change}</button>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="mt-8 border-t border-slate-100 pt-5 text-center">
            <Link href="/login" className="font-semibold text-brand-700 hover:underline">← {t.register.backToLogin}</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
