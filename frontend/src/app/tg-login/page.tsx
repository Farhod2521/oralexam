"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { TelegramIcon } from "@/components/TelegramIcon";
import { ErrorBox, Logo, Spinner } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, setRemember, setToken } from "@/lib/api";
import { homeFor, useAuth } from "@/lib/auth";
import type { User } from "@/lib/types";

/** Telegram botdagi "🚀 Saytga kirish" havolasi: bir martalik token bilan darhol kirish. */
function TgLoginInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { setUser } = useAuth();
  const [error, setError] = useState("");
  const once = useRef(false);

  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const tok = params.get("t");
    if (!tok) {
      setError(t.tgLogin.noToken);
      return;
    }
    api<{ access_token: string; user: User }>("/auth/telegram/claim", { body: { t: tok }, noRedirect: true })
      .then((r) => {
        setRemember(true);
        setToken(r.access_token);
        setUser(r.user);
        router.replace(homeFor(r.user.role));
      })
      .catch((e) => setError(errMsg(e)));
  }, [params, router, setUser]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#F5F9FD] via-[#EFF6FB] to-[#EAF7F6] px-4">
      <div className="w-full max-w-md rounded-[28px] border border-white bg-white/95 px-6 py-10 text-center shadow-[0_30px_80px_-24px_rgba(15,27,61,0.22)]">
        <div className="flex justify-center"><Logo /></div>
        <div className="mx-auto mt-8 grid h-16 w-16 place-items-center rounded-full bg-[#229ED9] text-white">
          <TelegramIcon className="h-8 w-8" />
        </div>
        {error ? (
          <>
            <div className="mt-6"><ErrorBox>{error}</ErrorBox></div>
            <div className="mt-6 flex flex-col gap-2.5">
              <Link href="/login" className="flex h-12 items-center justify-center rounded-2xl bg-brand-600 font-bold text-white">{t.register.backToLogin}</Link>
              <Link href="/register" className="flex h-12 items-center justify-center rounded-2xl border border-slate-200 font-semibold text-ink-soft">{t.register.cta}</Link>
            </div>
          </>
        ) : (
          <div className="mt-6 flex items-center justify-center gap-2.5 text-lg font-bold text-ink">
            <Spinner className="h-5 w-5 text-brand-600" /> {t.tgLogin.signingIn}
          </div>
        )}
      </div>
    </div>
  );
}

export default function TgLoginPage() {
  return (
    <Suspense fallback={null}>
      <TgLoginInner />
    </Suspense>
  );
}
