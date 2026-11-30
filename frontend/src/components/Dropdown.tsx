"use client";

import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Pos = { top: number; left?: number; right?: number; maxHeight: number };

/**
 * Tugma + ochiladigan panel. Panel body'ga portal qilinadi, shuning uchun jadvalning
 * overflow konteyneri uni kesib qo'ymaydi. Tashqariga bosish, Esc, sahifa scroll'ida yopiladi.
 */
export function Dropdown({
  trigger,
  children,
  align = "left",
  className,
  panelClassName,
  disabled,
  title,
  ariaLabel,
}: {
  trigger: (open: boolean) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  align?: "left" | "right";
  className?: string | ((open: boolean) => string);
  panelClassName?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Pos | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const top = r.bottom + 8;
    setPos({
      top,
      maxHeight: Math.max(160, window.innerHeight - top - 12),
      ...(align === "right" ? { right: Math.max(8, window.innerWidth - r.right) } : { left: Math.max(8, r.left) }),
    });
  }, [align]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const inside = (n: EventTarget | null) =>
      n instanceof Node && (btn.current?.contains(n) || panel.current?.contains(n));
    const onDown = (e: MouseEvent) => !inside(e.target) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onScroll = (e: Event) => !inside(e.target) && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={typeof className === "function" ? className(open) : className}
      >
        {trigger(open)}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            role="menu"
            style={{ top: pos.top, left: pos.left, right: pos.right, maxHeight: pos.maxHeight }}
            className={clsx(
              "fixed z-[70] overflow-auto rounded-2xl border border-slate-200/80 bg-white p-1.5 shadow-[0_18px_50px_-12px_rgba(15,27,61,0.25)]",
              panelClassName,
            )}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  );
}

export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  active,
  hint,
}: {
  icon?: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  active?: boolean;
  hint?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition",
        danger ? "text-red-600 hover:bg-red-50" : active ? "bg-brand-50 text-brand-700" : "text-ink-soft hover:bg-slate-50 hover:text-ink",
      )}
    >
      {icon && <span className={clsx("shrink-0", danger ? "text-red-500" : active ? "text-brand-600" : "text-slate-400")}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{children}</span>
        {hint && <span className="block text-xs font-normal text-ink-muted">{hint}</span>}
      </span>
    </button>
  );
}
