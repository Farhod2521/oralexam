// Qurilma identifikatori — bitta o'quvchi bir vaqtda faqat bitta qurilmadan ulanishi uchun.
const KEY = "oe_device_id";

export function deviceId(): string {
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
      localStorage.setItem(KEY, id);
    }
    // Bir brauzerdagi ikkinchi tab ham "boshqa ulanish" hisoblanadi
    let tab = sessionStorage.getItem(KEY);
    if (!tab) {
      tab = Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(KEY, tab);
    }
    return `${id}-${tab}`.slice(0, 64);
  } catch {
    return `nostorage-${Math.random().toString(36).slice(2)}`;
  }
}

const DEV_KEY = "oe_media_devices";
export function saveMediaDevices(v: { camera?: string; mic?: string }) {
  try {
    sessionStorage.setItem(DEV_KEY, JSON.stringify(v));
  } catch {
    /* */
  }
}
export function loadMediaDevices(): { camera?: string; mic?: string } {
  try {
    return JSON.parse(sessionStorage.getItem(DEV_KEY) || "{}");
  } catch {
    return {};
  }
}

/** Brauzer va qurilma haqida ma'lumot (faqat qayd uchun — hech qanday brauzer bloklanmaydi). */
export function browserInfo(): { name: string; mobile: boolean } {
  const ua = navigator.userAgent;
  const uad = (navigator as Navigator & { userAgentData?: { mobile: boolean; brands: { brand: string }[] } }).userAgentData;
  const mobile =
    uad?.mobile ||
    /Mobi|Android|iPhone|iPad|iPod|Tablet/i.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const brands = uad?.brands?.map((b) => b.brand) || [];
  const isEdge = brands.includes("Microsoft Edge") || /Edg\//.test(ua);
  const isChrome = brands.includes("Google Chrome") || (/Chrome\//.test(ua) && !/Edg\/|OPR\/|YaBrowser|SamsungBrowser|Vivaldi/.test(ua));
  const isSafari = /Safari\//.test(ua) && !/Chrome\/|CriOS\/|Edg\//.test(ua);
  const name = isEdge ? "Microsoft Edge" : isChrome ? "Google Chrome" : isSafari ? "Safari" : "Boshqa brauzer";
  return { name: mobile ? `${name} (mobil)` : name, mobile: Boolean(mobile) };
}
