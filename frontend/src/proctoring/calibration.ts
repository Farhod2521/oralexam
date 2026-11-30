// 5 nuqtali kalibratsiya: markaz + 4 burchak.
import type { Calibration, FaceData } from "./types";

export interface CalPoint {
  name: "center" | "tl" | "tr" | "bl" | "br";
  x: number; // ekran ulushi
  y: number;
}

export const CAL_POINTS: CalPoint[] = [
  { name: "center", x: 0.5, y: 0.5 },
  { name: "tl", x: 0.1, y: 0.14 },
  { name: "tr", x: 0.9, y: 0.14 },
  { name: "bl", x: 0.1, y: 0.86 },
  { name: "br", x: 0.9, y: 0.86 },
];

export type Samples = Record<CalPoint["name"], FaceData[]>;

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function med(samples: FaceData[], key: keyof FaceData): number {
  return median(samples.map((s) => s[key] as number));
}

function pct(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}

export function computeCalibration(samples: Samples): Calibration {
  const all = Object.values(samples).flat();
  const c = samples.center;
  const yaw0 = med(c, "yaw");
  const pitch0 = med(c, "pitch");

  // Ochiq ko'zli namunalar bo'yicha iris diapazoni (5–95 persentil — chetki qiymatlarsiz)
  const open = all.filter((s) => s.blink < 0.5);
  const hs = open.map((s) => s.irisH);
  const vs = open.map((s) => s.irisV);
  const iris = {
    hMin: pct(hs, 0.05),
    hMax: pct(hs, 0.95),
    vMin: pct(vs, 0.05),
    vMax: pct(vs, 0.95),
    hCenter: med(c, "irisH"),
    vCenter: med(c, "irisV"),
  };

  const leftPts = [...samples.tl, ...samples.bl];
  const rightPts = [...samples.tr, ...samples.br];
  const topPts = [...samples.tl, ...samples.tr];
  const botPts = [...samples.bl, ...samples.br];

  // Ekranning chap tomoniga (o'quvchining chapi) qaraganda irisH qaysi tomonga siljiydi
  const leftIsHigherIrisH = med(leftPts, "irisH") >= med(rightPts, "irisH");

  // Agar o'quvchi kalibratsiyada boshini biroz burgan bo'lsa — ishoralarni aniqlaymiz,
  // aks holda MediaPipe konvensiyasi bo'yicha default.
  const yawDiff = med(leftPts, "yaw") - med(rightPts, "yaw");
  const headLeftSign: 1 | -1 = Math.abs(yawDiff) > 2 ? (yawDiff > 0 ? 1 : -1) : 1;
  const pitchDiff = med(botPts, "pitch") - med(topPts, "pitch");
  const headDownSign: 1 | -1 = Math.abs(pitchDiff) > 2 ? (pitchDiff > 0 ? 1 : -1) : -1;

  const blend = {
    down0: Math.max(med(c, "lookDown"), med(botPts, "lookDown")),
    up0: Math.max(med(c, "lookUp"), med(topPts, "lookUp")),
  };

  return {
    version: 1,
    yaw0,
    pitch0,
    iris,
    blend,
    leftIsHigherIrisH,
    headLeftSign,
    headDownSign,
    h: { min: iris.hMin, max: iris.hMax },
    v: { min: iris.vMin, max: iris.vMax },
    points: (Object.keys(samples) as CalPoint["name"][]).map((n) => ({ name: n, samples: samples[n].length })),
    created_at: new Date().toISOString(),
  };
}

/** Kalibratsiya bo'lmasa (masalan, o'qituvchi debug) — o'rtacha default. */
export function defaultCalibration(): Calibration {
  return {
    version: 1,
    yaw0: 0,
    pitch0: 0,
    iris: { hMin: 0.4, hMax: 0.6, vMin: 0.3, vMax: 0.7, hCenter: 0.5, vCenter: 0.5 },
    blend: { down0: 0.2, up0: 0.1 },
    leftIsHigherIrisH: true,
    headLeftSign: 1,
    headDownSign: -1,
    h: { min: 0.4, max: 0.6 },
    v: { min: 0.3, max: 0.7 },
    points: [],
    created_at: new Date().toISOString(),
  };
}
