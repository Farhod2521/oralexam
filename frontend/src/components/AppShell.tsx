"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { t } from "@/i18n";
import { useAuth } from "@/lib/auth";
import type { Role } from "@/lib/types";
import { Dropdown, MenuItem } from "./Dropdown";
import { LangSwitcher } from "./LangSwitcher";
import { SupportButton } from "./SupportButton";
import { I } from "./icons";
import { LogoMark } from "./ui";

type NavIcon = keyof typeof I;

const NAV: Record<Role, { href: string; label: string; icon: NavIcon }[]> = {
  student: [{ href: "/student", get label() { return t.nav.mySessions; }, icon: "chat" }],
  teacher: [
    { href: "/teacher", get label() { return t.nav.sessions; }, icon: "chat" },
    { href: "/teacher/groups", get label() { return t.nav.groups; }, icon: "users" },
  ],
  admin: [
    { href: "/admin", get label() { return t.nav.dashboard; }, icon: "grid" },
    { href: "/admin/users", get label() { return t.nav.users; }, icon: "users" },
    { href: "/admin/sessions", get label() { return t.nav.allSessions; }, icon: "calendar" },
    { href: "/admin/results", get label() { return t.nav.results; }, icon: "chart" },
    { href: "/admin/tickets", get label() { return t.nav.tickets; }, icon: "book" },
    { href: "/admin/retake", get label() { return t.nav.retake; }, icon: "send" },
    { href: "/admin/settings", get label() { return t.nav.settings; }, icon: "gear" },
    { href: "/admin/audit", get label() { return t.nav.audit; }, icon: "list" },
  ],
};

export function initials(name: string): string {
  return (name.trim()[0] || "?").toUpperCase();
}

export function AppShell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  const { user, logout } = useAuth();
  const path = usePathname();
  const router = useRouter();
  if (!user) return null;
  const items = NAV[user.role];
  const width = wide ? "max-w-[1600px]" : "max-w-7xl";
  return (
    <div className="min-h-screen bg-[#F6F9FC]">
      <header className="sticky top-0 z-30 border-b border-slate-200/60 bg-white/90 backdrop-blur">
        <div className={clsx("mx-auto flex h-[72px] items-center gap-4 px-4 sm:gap-8 sm:px-6 lg:px-8", width)}>
          <Link href={items[0].href} className="flex shrink-0 items-center gap-2.5">
            <LogoMark size={40} />
            <span className="hidden leading-tight sm:block">
              <span className="block text-[22px] font-extrabold tracking-tight text-ink">{t.app.name}</span>
              <span className="block text-xs text-ink-muted">{t.app.tagline}</span>
            </span>
          </Link>
          <nav className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
            {items.map((i) => {
              const active = i.href === path || (i.href !== items[0].href && path.startsWith(i.href)) || (items.length === 1 && path.startsWith(i.href));
              const Icon = I[i.icon] as (p: { className?: string }) => React.ReactNode;
              return (
                <Link
                  key={i.href}
                  href={i.href}
                  className={clsx(
                    "flex items-center gap-2 whitespace-nowrap rounded-xl px-3.5 py-2.5 text-sm font-semibold transition",
                    active ? "bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-100" : "text-ink-soft hover:bg-slate-100 hover:text-ink",
                  )}
                >
                  <Icon className="h-5 w-5" />
                  {i.label}
                </Link>
              );
            })}
          </nav>
          {user.role === "student" && <SupportButton />}
          <LangSwitcher />
          <div className="hidden h-9 w-px bg-slate-200 sm:block" aria-hidden />
          <Dropdown
            align="right"
            panelClassName="w-60"
            ariaLabel={user.full_name}
            className={(open) =>
              clsx("flex shrink-0 items-center gap-3 rounded-2xl py-1.5 pl-1.5 pr-2 transition hover:bg-slate-100", open && "bg-slate-100")
            }
            trigger={(open) => (
              <>
                <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-50 text-lg font-bold text-brand-700 ring-1 ring-brand-100">
                  {initials(user.full_name)}
                </span>
                <span className="hidden text-left leading-tight md:block">
                  <span className="block max-w-[180px] truncate text-sm font-bold text-ink">{user.full_name}</span>
                  <span className="block text-xs text-ink-muted">{t.roles[user.role]}</span>
                </span>
                <I.chevronDown className={clsx("h-4 w-4 text-ink-muted transition", open && "rotate-180")} />
              </>
            )}
          >
            {(close) => (
              <>
                <div className="px-3 pb-2 pt-1.5 md:hidden">
                  <div className="truncate text-sm font-bold text-ink">{user.full_name}</div>
                  <div className="text-xs text-ink-muted">{t.roles[user.role]}</div>
                </div>
                <MenuItem icon={<I.key className="h-[18px] w-[18px]" />} onClick={() => { close(); router.push("/change-password"); }}>
                  {t.app.changePassword}
                </MenuItem>
                <MenuItem danger icon={<I.logout className="h-[18px] w-[18px]" />} onClick={() => { close(); logout(); }}>
                  {t.app.logout}
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
      </header>
      <main className={clsx("mx-auto px-4 py-6 sm:px-6 lg:px-8", width)}>{children}</main>
    </div>
  );
}

export function PageTitle({ title, actions, sub }: { title: React.ReactNode; actions?: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
        {sub && <div className="mt-1 text-sm text-ink-muted">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
