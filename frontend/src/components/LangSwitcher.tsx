"use client";

import clsx from "clsx";
import { LANGS, getLang, initLang, setLang, t, type Lang } from "@/i18n";

/** Server (SSR) renderida joriy so'rov tilini o'rnatadi; mijozda cookie bilan bir xil. */
export function LangInit({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  initLang(lang);
  return <>{children}</>;
}

/** UZ | RU almashtirgich. Tanlanganda sahifa yangi tilda qayta yuklanadi. */
export function LangSwitcher({ className }: { className?: string }) {
  const cur = getLang();
  return (
    <div
      role="group"
      aria-label={t.lang.switch}
      title={t.lang.switch}
      className={clsx(
        "inline-flex shrink-0 items-center gap-0.5 rounded-xl bg-white/90 p-1 shadow-sm ring-1 ring-slate-200 backdrop-blur",
        className,
      )}
    >
      <svg className="mx-1 h-[18px] w-[18px] text-ink-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
      </svg>
      {LANGS.map((l) => (
        <button
          key={l.code}
          type="button"
          lang={l.code}
          aria-pressed={cur === l.code}
          title={l.label}
          onClick={() => setLang(l.code)}
          className={clsx(
            "rounded-lg px-2.5 py-1.5 text-sm font-bold transition",
            cur === l.code ? "bg-brand-500 text-white shadow-sm" : "text-ink-soft hover:bg-slate-100 hover:text-ink",
          )}
        >
          {l.short}
        </button>
      ))}
    </div>
  );
}
