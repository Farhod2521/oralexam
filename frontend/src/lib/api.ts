// Backend bilan ishlash: JWT, avtomatik refresh, xatolarni o'zbekcha ko'rsatish.
import { t } from "@/i18n";

const BASE = "/api/v1";
const TOKEN_KEY = "oe_access";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public data?: Record<string, unknown>) {
    super(message);
  }
}

// Ba'zi ilova ichidagi brauzerlar (Telegram mijozlari, iOS WebView) localStorage'ga yozishni
// jimgina rad etadi. Shunda token sahifa xotirasida turadi — aks holda kirgandan keyingi
// har bir so'rov tokensiz ketib, "Tizimga kiring" xatosi chiqadi.
let memToken: string | null = null;

export function getToken(): string | null {
  try {
    return memToken ?? localStorage.getItem(TOKEN_KEY);
  } catch {
    return memToken;
  }
}

export function setToken(tok: string | null) {
  memToken = tok;
  try {
    if (tok) localStorage.setItem(TOKEN_KEY, tok);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private rejim / WebView — memToken ishlaydi */
  }
}

// "Meni eslab qolish" o'chirilgan bo'lsa: brauzer yopilganda sessiya tugaydi.
// Belgi — muddatsiz (sessiya) cookie: barcha tablarda umumiy, brauzer yopilganda o'chadi.
const EPHEMERAL_KEY = "oe_ephemeral";
const ALIVE_COOKIE = "oe_alive";

export function setRemember(remember: boolean | null) {
  try {
    if (remember === false) {
      localStorage.setItem(EPHEMERAL_KEY, "1");
      document.cookie = `${ALIVE_COOKIE}=1; path=/; SameSite=Lax`;
    } else {
      localStorage.removeItem(EPHEMERAL_KEY);
    }
  } catch {
    /* */
  }
}

/** Eslab qolinmagan sessiya va brauzer qayta ochilgan bo'lsa — true. */
export function sessionExpired(): boolean {
  try {
    return localStorage.getItem(EPHEMERAL_KEY) === "1" && !document.cookie.split("; ").some((c) => c.startsWith(`${ALIVE_COOKIE}=`));
  } catch {
    return false;
  }
}

let refreshing: Promise<boolean> | null = null;

async function refresh(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch(`${BASE}/auth/refresh`, { method: "POST", credentials: "include" })
      .then(async (r) => {
        if (!r.ok) return false;
        const data = await r.json();
        setToken(data.access_token);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
  }
  return refreshing;
}

type Opts = {
  method?: string;
  body?: unknown;
  form?: FormData;
  raw?: boolean;
  noRedirect?: boolean;
  signal?: AbortSignal;
};

export async function api<T = unknown>(path: string, opts: Opts = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  const tok = getToken();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: opts.method || (body ? "POST" : "GET"),
      headers,
      body,
      credentials: "include",
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, t.app.networkError, "network");
  }
  if (res.status === 401 && !retried && !path.startsWith("/auth/login")) {
    if (await refresh()) return api<T>(path, opts, true);
    setToken(null);
    if (!opts.noRedirect && typeof window !== "undefined" && !location.pathname.startsWith("/login")) {
      location.href = "/login";
    }
  }
  if (!res.ok) {
    let data: Record<string, unknown> = {};
    try {
      data = await res.json();
    } catch {
      /* bo'sh */
    }
    const code = data.code as string | undefined;
    if (code === "password_change_required" && typeof window !== "undefined" && !location.pathname.startsWith("/change-password")) {
      location.href = "/change-password";
    }
    const translated = code ? t.errors[code] : undefined;
    throw new ApiError(res.status, translated || (data.detail as string) || `${t.app.error} (${res.status})`, code, data);
  }
  if (opts.raw) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Fayl yuklab olish (Authorization bilan). */
export async function downloadFile(path: string, fallbackName: string) {
  const res = await api<Response>(path, { raw: true });
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") || "";
  const m = /filename="?([^";]+)"?/.exec(cd);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export const fetcher = <T,>(path: string) => api<T>(path);

export function errMsg(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return t.app.error;
}
