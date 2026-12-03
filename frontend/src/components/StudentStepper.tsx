"use client";

import clsx from "clsx";
import { t } from "@/i18n";
import { LangSwitcher } from "./LangSwitcher";
import { Icon, Logo } from "./ui";

const steps = () => [t.steps.ticket, t.steps.consent, t.steps.check, t.steps.calibrate, t.steps.wait];

export function StudentStepper({ current }: { current: 0 | 1 | 2 | 3 | 4 }) {
  return (
    <header className="border-b border-slate-200/70 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-10 gap-y-3 px-3 py-3 sm:px-6 sm:py-4">
        <span className="hidden sm:block">
          <Logo compact />
        </span>
        <ol className="flex flex-1 items-start justify-center">
          {steps().map((label, i) => {
            const done = i < current;
            const active = i === current;
            return (
              <li key={label} className="flex items-start">
                <div className="flex w-[58px] flex-col items-center gap-1.5 sm:w-24">
                  <span
                    className={clsx(
                      "flex h-8 w-8 items-center justify-center rounded-full text-sm font-bold sm:h-10 sm:w-10 sm:text-base",
                      done && "bg-brand-500 text-white",
                      active && "bg-brand-500 text-white ring-4 ring-brand-100",
                      !done && !active && "border-2 border-slate-300 bg-white text-slate-500",
                    )}
                  >
                    {done ? Icon.check("h-5 w-5") : i + 1}
                  </span>
                  <span className={clsx("rounded-lg px-1.5 py-0.5 text-[11px] sm:px-3 sm:text-sm", active ? "bg-brand-100 font-semibold text-ink" : "text-ink-soft")}>{label}</span>
                </div>
                {i < 4 && (
                  <span className={clsx("mt-4 h-[3px] w-2 rounded sm:mt-5 sm:w-14", i < current ? "bg-brand-500" : "bg-slate-200")} />
                )}
              </li>
            );
          })}
        </ol>
        <LangSwitcher className="mx-auto sm:mx-0" />
      </div>
    </header>
  );
}
