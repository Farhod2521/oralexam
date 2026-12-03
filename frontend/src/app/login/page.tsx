"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LangSwitcher } from "@/components/LangSwitcher";
import { TelegramIcon } from "@/components/TelegramIcon";
import { ErrorBox, Icon, Logo, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { errMsg } from "@/lib/api";
import { homeFor, useAuth } from "@/lib/auth";

// Illyustratsiyani almashtirish uchun shu faylni almashtiring:
const ILLUSTRATION = "/illustrations/login-hero.webp";

// Illyustratsiya chetlarini fon bilan silliq qo'shib yuborish uchun niqob
const HERO_MASK: React.CSSProperties = {
  maskImage:
    "linear-gradient(to right, transparent 0, #000 14%, #000 88%, transparent 100%), linear-gradient(to bottom, transparent 0, #000 16%, #000 88%, transparent 100%)",
  maskComposite: "intersect",
  WebkitMaskImage:
    "linear-gradient(to right, transparent 0, #000 14%, #000 88%, transparent 100%), linear-gradient(to bottom, transparent 0, #000 16%, #000 88%, transparent 100%)",
  WebkitMaskComposite: "source-in",
};

const FEATURE_ICONS = [
  {
    tile: "from-violet-100 to-violet-50 text-violet-500",
    icon: (
      <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <rect x="9" y="2.5" width="6" height="12" rx="3" fill="currentColor" stroke="none" />
        <path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21" />
      </svg>
    ),
  },
  {
    tile: "from-blue-100 to-sky-50 text-blue-500",
    icon: (
      <svg className="h-7 w-7" viewBox="0 0 24 24" fill="currentColor">
        <rect x="4" y="12" width="4" height="8" rx="1.5" />
        <rect x="10" y="8" width="4" height="12" rx="1.5" />
        <rect x="16" y="4" width="4" height="16" rx="1.5" />
      </svg>
    ),
  },
  {
    tile: "from-emerald-100 to-emerald-50 text-emerald-500",
    icon: (
      <svg className="h-7 w-7" viewBox="0 0 24 24">
        <path d="M12 2.5l7.5 3v6c0 4.6-3.2 8.6-7.5 10-4.3-1.4-7.5-5.4-7.5-10v-6l7.5-3z" fill="currentColor" />
        <path d="M8.5 12l2.5 2.5 4.5-5" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
];

function Backdrop() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
    >
      <defs>
        <linearGradient id="bd-tr" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#CFF6F0" />
          <stop offset="1" stopColor="#7FE5D7" />
        </linearGradient>
        <linearGradient id="bd-bl" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#C9F3EC" />
          <stop offset="1" stopColor="#74DFCF" />
        </linearGradient>
        <linearGradient id="bd-mid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#E3F8F6" stopOpacity="0" />
          <stop offset="1" stopColor="#C6F1EC" stopOpacity="0.7" />
        </linearGradient>
      </defs>
      <path d="M1130 0C1190 70 1290 120 1440 118V0Z" fill="url(#bd-tr)" opacity="0.85" />
      <path d="M560 900C600 700 760 640 830 480 900 320 820 160 960 0H1180C1030 170 1120 360 1030 540 940 720 800 780 790 900Z" fill="url(#bd-mid)" />
      <path d="M0 610C130 630 250 740 300 900H0Z" fill="url(#bd-bl)" opacity="0.9" />
    </svg>
  );
}

export default function LoginPage() {
  const { login, user, loading } = useAuth();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!loading && user) router.replace(user.must_change_password ? "/change-password" : homeFor(user.role));
  }, [user, loading, router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const u = await login(username.trim(), password, remember);
      router.replace(u.must_change_password ? "/change-password" : homeFor(u.role));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const field =
    "flex h-[60px] items-center gap-3.5 rounded-2xl border border-slate-200 bg-white px-5 transition focus-within:border-brand-400 focus-within:ring-4 focus-within:ring-brand-100";

  return (
    <div className="relative min-h-screen overflow-hidden bg-gradient-to-br from-[#F5F9FD] via-[#EFF6FB] to-[#EAF7F6]">
      <Backdrop />

      <div className="relative mx-auto flex min-h-screen max-w-[1520px] items-center gap-10 px-4 py-8 sm:px-10 lg:px-14 xl:px-20">
        {/* Chap tomon: tanishtiruv + illyustratsiya */}
        <section className="relative hidden min-h-[680px] flex-1 self-stretch lg:flex lg:flex-col lg:py-6">
          <Logo />

          <div className="relative z-10 mt-14 max-w-[460px]">
            <h1 className="text-[44px] font-extrabold leading-[1.1] tracking-tight text-ink xl:text-[54px]">
              {t.login.heroTitle}{" "}
              <span className="bg-gradient-to-r from-[#1FCBA9] to-[#0E9484] bg-clip-text text-transparent">{t.login.heroAccent}</span>
            </h1>
            <p className="mt-6 max-w-[420px] text-lg leading-relaxed text-ink-muted">{t.login.heroText}</p>

            <ul className="mt-10 space-y-5">
              {t.login.features.map((f, i) => (
                <li key={f.title} className="flex items-center gap-4">
                  <span
                    className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br shadow-sm ring-1 ring-white ${FEATURE_ICONS[i].tile}`}
                  >
                    {FEATURE_ICONS[i].icon}
                  </span>
                  <span className="leading-snug">
                    <span className="block font-bold text-ink">{f.title}</span>
                    <span className="block text-sm text-ink-muted">{f.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={ILLUSTRATION}
            alt=""
            draggable={false}
            style={HERO_MASK}
            className="pointer-events-none absolute -right-6 bottom-0 hidden w-[70%] max-w-[720px] select-none xl:block"
          />
        </section>

        {/* O'ng tomon: kirish kartasi */}
        <section className="mx-auto w-full max-w-[520px] shrink-0 lg:mx-0 lg:w-[440px] xl:w-[520px]">
          <div className="mb-3 flex justify-end">
            <LangSwitcher />
          </div>
          <div className="rounded-[32px] border border-white bg-white/95 px-5 py-10 shadow-[0_30px_80px_-24px_rgba(15,27,61,0.22)] backdrop-blur sm:px-12 sm:py-12">
            <div className="flex justify-center">
              <Logo />
            </div>

            <h2 className="mt-9 text-center text-[32px] font-extrabold tracking-tight text-ink sm:text-[36px]">{t.login.title}</h2>
            <p className="mt-2 text-center text-ink-muted">{t.login.subtitle}</p>

            <form onSubmit={submit} className="mt-9 space-y-5">
              <div className={field}>
                <span className="text-slate-500">{Icon.user("h-6 w-6")}</span>
                <input
                  autoFocus
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-slate-400"
                  placeholder={t.login.username}
                  aria-label={t.login.username}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                />
              </div>

              <div className={field}>
                <span className="text-slate-500">{Icon.lock("h-6 w-6")}</span>
                <input
                  type={show ? "text" : "password"}
                  autoComplete="current-password"
                  className="h-full min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-slate-400"
                  placeholder={t.login.password}
                  aria-label={t.login.password}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShow((s) => !s)}
                  className="rounded-lg p-1 text-slate-500 transition hover:text-ink"
                  aria-label={show ? t.login.hidePassword : t.login.showPassword}
                >
                  {show ? Icon.eye("h-6 w-6") : Icon.eyeOff("h-6 w-6")}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex cursor-pointer select-none items-center gap-2.5 text-sm text-ink-soft sm:gap-3 sm:text-base">
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  <span className="grid h-[22px] w-[22px] place-items-center rounded-md border-2 border-slate-300 bg-white text-white transition peer-checked:border-brand-500 peer-checked:bg-brand-500 peer-focus-visible:ring-4 peer-focus-visible:ring-brand-100 [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100">
                    {Icon.check("h-3.5 w-3.5")}
                  </span>
                  {t.login.remember}
                </label>
                <button
                  type="button"
                  onClick={() => setForgotOpen((v) => !v)}
                  aria-expanded={forgotOpen}
                  className="text-sm font-medium text-brand-600 transition sm:text-base hover:text-brand-700 hover:underline"
                >
                  {t.login.forgot}
                </button>
              </div>

              {forgotOpen && (
                <div className="rounded-2xl border border-brand-100 bg-brand-50 px-4 py-3 text-sm leading-relaxed text-brand-800">
                  {t.login.forgotHint}
                </div>
              )}

              <ErrorBox>{error}</ErrorBox>

              <button
                type="submit"
                disabled={busy}
                className="group mt-2 flex h-[60px] w-full items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-[#22C3A6] to-[#0E9484] text-lg font-bold text-white shadow-lg shadow-brand-600/25 transition hover:shadow-xl hover:shadow-brand-600/30 hover:brightness-105 focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-200 disabled:opacity-70"
              >
                {busy && <Spinner />}
                {t.login.submit}
                {!busy && <span className="transition-transform group-hover:translate-x-1">{Icon.arrow("h-5 w-5")}</span>}
              </button>
            </form>

            <div className="my-5 flex items-center gap-3 text-sm text-ink-muted">
              <span className="h-px flex-1 bg-slate-200" />
              {t.register.or}
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <Link
              href="/register"
              className="flex h-[56px] w-full items-center justify-center gap-2.5 rounded-2xl border-2 border-[#229ED9]/30 bg-sky-50 text-base font-bold text-[#1A86BA] transition hover:border-[#229ED9] hover:bg-sky-100"
            >
              <TelegramIcon className="h-6 w-6 text-[#229ED9]" /> {t.register.cta}
            </Link>

            <div className="mt-8 flex items-center justify-center gap-2.5 border-t border-slate-100 pt-6 text-ink-soft">
              <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5.5M12 7.6v.2" strokeWidth="2.2" />
              </svg>
              {t.login.hint}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
