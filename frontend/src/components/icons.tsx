// Interfeys ikonkalari (24x24, chiziqli). Rang — currentColor.

type P = { className?: string };

const base = (className = "h-5 w-5") => ({
  className,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.9,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export const I = {
  chat: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M12 3.5c-4.97 0-9 3.47-9 7.75 0 2.2 1.07 4.18 2.79 5.6L5 20.5l4.07-1.9c.92.26 1.9.4 2.93.4 4.97 0 9-3.47 9-7.75S16.97 3.5 12 3.5z" />
      <path d="M8 11.3h.01M12 11.3h.01M16 11.3h.01" strokeWidth={2.6} />
    </svg>
  ),
  calendar: ({ className }: P) => (
    <svg {...base(className)}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4M7.5 13.2h.01M12 13.2h.01M16.5 13.2h.01M7.5 16.8h.01M12 16.8h.01" />
    </svg>
  ),
  clock: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  ),
  layers: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8 12 3.5z" />
      <path d="M3.5 12.2l8.5 4.5 8.5-4.5M3.5 16.2l8.5 4.5 8.5-4.5" />
    </svg>
  ),
  check: ({ className }: P) => (
    <svg {...base(className)} strokeWidth={2.6}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  ),
  xCircle: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </svg>
  ),
  bars: ({ className }: P) => (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="4" y="13" width="3.6" height="7" rx="1.2" />
      <rect x="10.2" y="9" width="3.6" height="11" rx="1.2" />
      <rect x="16.4" y="4.5" width="3.6" height="15.5" rx="1.2" />
    </svg>
  ),
  filter: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2L4 5.5z" />
    </svg>
  ),
  cap: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M2.5 9.5L12 5l9.5 4.5L12 14 2.5 9.5z" />
      <path d="M6.5 11.5V16c1.5 1.5 3.4 2.2 5.5 2.2s4-.7 5.5-2.2v-4.5M21.5 9.5v5" />
    </svg>
  ),
  book: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M12 6.5C10.2 5.2 7.8 4.5 4 4.5v13.5c3.8 0 6.2.7 8 2 1.8-1.3 4.2-2 8-2V4.5c-3.8 0-6.2.7-8 2zM12 6.5V20" />
    </svg>
  ),
  pulse: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M3 12h4l2.5-6 4.5 12 2.5-6H21" />
    </svg>
  ),
  chevronDown: ({ className }: P) => (
    <svg {...base(className)} strokeWidth={2.2}>
      <path d="M6.5 9.5l5.5 5.5 5.5-5.5" />
    </svg>
  ),
  sort: ({ className, dir }: P & { dir?: "asc" | "desc" | null }) => (
    <svg {...base(className)} strokeWidth={2.2}>
      <path d="M8 10l4-4 4 4" opacity={dir === "desc" ? 0.3 : 1} />
      <path d="M8 14l4 4 4-4" opacity={dir === "asc" ? 0.3 : 1} />
    </svg>
  ),
  headphones: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M4 15v-3a8 8 0 0116 0v3" />
      <rect x="3.5" y="14" width="4.5" height="6.5" rx="1.8" />
      <rect x="16" y="14" width="4.5" height="6.5" rx="1.8" />
    </svg>
  ),
  pencil: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M15.2 5.2l3.6 3.6M4.5 19.5l1-4.4L15.6 5a1.8 1.8 0 012.6 0l.8.8a1.8 1.8 0 010 2.6L8.9 18.5l-4.4 1z" />
    </svg>
  ),
  eye: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
  eyeOff: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M10.2 5.7A9.6 9.6 0 0112 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 01-2.6 3.4M6.4 6.9C3.9 8.6 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.5M9.9 9.9a3 3 0 004.2 4.2M3.5 3.5l17 17" />
    </svg>
  ),
  dots: ({ className }: P) => (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <circle cx="5.5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="18.5" cy="12" r="1.9" />
    </svg>
  ),
  link: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M10 14a4.5 4.5 0 006.4 0l3-3A4.5 4.5 0 0013 4.6l-1.2 1.2M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1.2-1.2" />
    </svg>
  ),
  ban: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M5.8 5.8l12.4 12.4" />
    </svg>
  ),
  trash: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M4.5 6.5h15M9.5 6.5V4.8c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v1.7M6.5 6.5l.8 12.2c.1 1 .9 1.8 1.9 1.8h5.6c1 0 1.8-.8 1.9-1.8l.8-12.2M10 10.5v6M14 10.5v6" />
    </svg>
  ),
  plus: ({ className }: P) => (
    <svg {...base(className)} strokeWidth={2.5}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  help: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.3a2.5 2.5 0 014.85.85c0 1.7-2.45 2.2-2.45 3.6M12 16.9h.01" />
    </svg>
  ),
  info: ({ className }: P) => (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 2.5a9.5 9.5 0 100 19 9.5 9.5 0 000-19zm1 14.5h-2v-6h2v6zm0-8h-2V7h2v2z" />
    </svg>
  ),
  download: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M4.5 19.5h15" />
    </svg>
  ),
  key: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="8" cy="15" r="4" />
      <path d="M10.9 12.1L19 4M16 7l2.5 2.5M14 9l2 2" />
    </svg>
  ),
  logout: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M14.5 4.5h-8a2 2 0 00-2 2v11a2 2 0 002 2h8M10 12h10.5M17 8.5l3.5 3.5-3.5 3.5" />
    </svg>
  ),
  grid: ({ className }: P) => (
    <svg {...base(className)}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </svg>
  ),
  users: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="9" cy="8.5" r="3.5" />
      <path d="M2.5 19.5a6.5 6.5 0 0113 0M16 5.2a3.5 3.5 0 010 6.6M18 14.2a6.5 6.5 0 013.5 5.3" />
    </svg>
  ),
  chart: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M4 4v16h16M8 16v-4M12 16V8M16 16v-6" />
    </svg>
  ),
  gear: ({ className }: P) => (
    <svg {...base(className)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 13.5a7.6 7.6 0 000-3l2-1.6-2-3.4-2.4.9a7.5 7.5 0 00-2.6-1.5L14 2.5h-4l-.4 2.4A7.5 7.5 0 007 6.4l-2.4-.9-2 3.4 2 1.6a7.6 7.6 0 000 3l-2 1.6 2 3.4 2.4-.9a7.5 7.5 0 002.6 1.5l.4 2.4h4l.4-2.4a7.5 7.5 0 002.6-1.5l2.4.9 2-3.4-2-1.6z" />
    </svg>
  ),
  list: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth={2.2} />
    </svg>
  ),
  send: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M20.5 3.5L3.8 10.3c-.6.25-.55 1.1.07 1.28l6.13 1.8 1.8 6.13c.18.62 1.03.67 1.28.07L20.5 3.5zM10 13.4l4.2-4.2" />
    </svg>
  ),
  file: ({ className }: P) => (
    <svg {...base(className)}>
      <path d="M14 3.5H7.5a2 2 0 00-2 2v13a2 2 0 002 2h9a2 2 0 002-2V8L14 3.5z" />
      <path d="M14 3.5V8h4.5M9 12.5h6M9 16h4" />
    </svg>
  ),
  close: ({ className }: P) => (
    <svg {...base(className)} strokeWidth={2.2}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </svg>
  ),
  excel: ({ className }: P) => (
    <svg className={className} viewBox="0 0 24 24" aria-hidden>
      <rect x="2" y="3" width="20" height="18" rx="3" fill="#1D7A45" />
      <path d="M7.5 8l3.2 4.2L7.4 16.5h2.3l2.1-2.9 2.1 2.9h2.4l-3.3-4.3L16.2 8h-2.3l-2 2.8L9.9 8H7.5z" fill="#fff" />
    </svg>
  ),
  word: ({ className }: P) => (
    <svg className={className} viewBox="0 0 24 24" aria-hidden>
      <rect x="2" y="3" width="20" height="18" rx="3" fill="#2B5CD6" />
      <path d="M6 8h1.9l1.2 5.6L10.6 8h1.8l1.5 5.6L15.1 8H17l-2.2 8.5h-1.8L11.5 11 10 16.5H8.2L6 8z" fill="#fff" />
    </svg>
  ),
};
