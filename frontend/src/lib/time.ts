// Server bilan vaqt sinxroni — hodisalar vaqti yozuvga aniq mos tushishi uchun.
let skew = 0; // server - mijoz (ms)
let synced = false;

export async function syncTime(rounds = 4): Promise<number> {
  const samples: { rtt: number; off: number }[] = [];
  for (let i = 0; i < rounds; i++) {
    try {
      const t0 = Date.now();
      const r = await fetch("/api/v1/time", { cache: "no-store" });
      const t1 = Date.now();
      const { now } = await r.json();
      samples.push({ rtt: t1 - t0, off: now - (t0 + t1) / 2 });
    } catch {
      /* keyingi urinish */
    }
  }
  if (samples.length) {
    samples.sort((a, b) => a.rtt - b.rtt);
    skew = samples[0].off;
    synced = true;
  }
  return skew;
}

export const serverNow = () => Date.now() + skew;
export const isSynced = () => synced;

export function fmtDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtClock(iso: string | Date | number): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** mm:ss yoki h:mm:ss */
export function fmtOffset(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 0 && ms > -1000) ms = 0;
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${neg ? "-" : ""}${h ? `${h}:${p(m)}` : p(m)}:${p(sec)}`;
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** datetime-local input qiymati -> ISO (lokal vaqt) */
export function localInputToIso(v: string): string {
  return new Date(v).toISOString();
}

export function isoToLocalInput(iso: string | Date): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const tzOffsetMin = () => new Date().getTimezoneOffset();
