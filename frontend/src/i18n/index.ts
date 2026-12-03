// Interfeys tili: o'zbek (lotin) yoki rus. Til cookie'da saqlanadi (server ham o'qiy oladi),
// almashtirilganda sahifa qayta yuklanadi — barcha matnlar yangi tilda chiqadi.
import { ru } from "./ru";
import { uz, type Dict } from "./uz";

export type Lang = "uz" | "ru";
export type { Dict };

export const LANG_COOKIE = "oe_lang";
export const LANGS: { code: Lang; short: string; label: string }[] = [
  { code: "uz", short: "UZ", label: "O'zbekcha" },
  { code: "ru", short: "RU", label: "Русский" },
];

const DICTS: Record<Lang, Dict> = { uz, ru };

export function normalizeLang(v: unknown): Lang {
  return v === "ru" ? "ru" : "uz";
}

let current: Lang | null = null;

function cookieLang(): Lang | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]+)`));
  return m ? normalizeLang(decodeURIComponent(m[1])) : null;
}

export function getLang(): Lang {
  if (current) return current;
  if (typeof document !== "undefined") {
    current = cookieLang() ?? "uz";
    return current;
  }
  return "uz";
}

/** Server tomonda (SSR) joriy so'rov tilini o'rnatadi — LangInit chaqiradi. */
export function initLang(l: Lang) {
  current = l;
}

/** Tilni almashtiradi va sahifani qayta yuklaydi. */
export function setLang(l: Lang) {
  if (l === getLang()) return;
  document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
  try {
    localStorage.setItem(LANG_COOKIE, l);
  } catch {
    /* */
  }
  location.reload();
}

/** Joriy tildagi matnlar. Har bir murojaatda joriy til lug'atidan o'qiladi. */
export const t: Dict = new Proxy({} as Dict, {
  get: (_target, key) => (DICTS[getLang()] as unknown as Record<PropertyKey, unknown>)[key],
});
