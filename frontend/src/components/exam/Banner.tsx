"use client";

import clsx from "clsx";
import { Icon } from "@/components/ui";

export function TopBanner({ text, tone }: { text: string; tone: "yellow" | "red" | "blue" }) {
  return (
    <div
      role="alert"
      className={clsx(
        "fixed left-1/2 top-4 z-40 flex min-w-[min(640px,90vw)] -translate-x-1/2 animate-slide-down items-center justify-center gap-4 rounded-full px-8 py-4 text-xl font-bold shadow-xl ring-4",
        tone === "yellow" && "bg-amber-300 text-ink ring-amber-200/60",
        tone === "red" && "bg-red-500 text-white ring-red-300/60",
        tone === "blue" && "bg-sky-500 text-white ring-sky-300/60",
      )}
    >
      {tone === "red" ? Icon.warn("h-7 w-7") : Icon.eye("h-8 w-8")}
      {text}
    </div>
  );
}

export function RecordingPill({ elapsed }: { elapsed: string }) {
  return (
    <div className="fixed left-4 top-4 z-30 flex items-center gap-3 rounded-full bg-slate-900/80 px-5 py-2.5 text-white shadow-lg ring-1 ring-white/10 backdrop-blur">
      <span className="h-3.5 w-3.5 animate-pulse2 rounded-full bg-red-500" />
      <span className="font-semibold">Yozilmoqda</span>
      <span className="font-mono tabular-nums">{elapsed}</span>
    </div>
  );
}

export function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = 520;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.45);
    setTimeout(() => ctx.close(), 700);
  } catch {
    /* */
  }
}
