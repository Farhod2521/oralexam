// Yuz geometriyasi: transformatsiya matritsasidan bosh burchaklari va iris holati.
import type { BBox, FaceData } from "./types";

type Pt = { x: number; y: number; z?: number };
type Cat = { categoryName: string; score: number };

const DEG = 180 / Math.PI;

// MediaPipe Face Mesh indekslari (iris bilan 478 nuqta)
// "R" — o'quvchining o'ng ko'zi (rasmda chapda), "L" — chap ko'zi.
const R = { a: 33, b: 133, up: 159, low: 145, iris: 468 };
const L = { a: 362, b: 263, up: 386, low: 374, iris: 473 };

export const DEBUG_POINTS = [
  33, 133, 159, 145, 468, 362, 263, 386, 374, 473, 1, 152, 10, 234, 454, 61, 291,
];

/** 4x4 column-major matritsadan Euler burchaklari (gradus). */
export function matrixToEuler(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  // R[row][col] = m[col*4 + row]
  const r00 = m[0], r10 = m[1], r20 = m[2];
  const r01 = m[4], r11 = m[5], r21 = m[6];
  const r02 = m[8], r12 = m[9], r22 = m[10];
  void r00; void r20; void r01; void r21;
  const yaw = Math.atan2(r02, r22) * DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, r12))) * DEG;
  const roll = Math.atan2(r10, r11) * DEG;
  return { yaw, pitch, roll };
}

function eyeRatios(lm: Pt[], e: typeof R): { h: number; v: number; open: number } {
  const a = lm[e.a], b = lm[e.b], up = lm[e.up], low = lm[e.low], iris = lm[e.iris];
  const left = Math.min(a.x, b.x);
  const width = Math.abs(b.x - a.x) || 1e-6;
  const height = Math.abs(low.y - up.y) || 1e-6;
  return {
    h: (iris.x - left) / width,
    v: (iris.y - up.y) / height,
    open: height / width,
  };
}

function blend(cats: Cat[] | undefined, name: string): number {
  if (!cats) return 0;
  const c = cats.find((x) => x.categoryName === name);
  return c ? c.score : 0;
}

export function bboxOf(lm: Pt[]): BBox {
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const p of lm) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function faceDataFrom(lm: Pt[], matrix: ArrayLike<number> | null, cats: Cat[] | undefined): FaceData {
  const { yaw, pitch, roll } = matrix ? matrixToEuler(matrix) : { yaw: 0, pitch: 0, roll: 0 };
  const hasIris = lm.length > 473;
  let irisH = 0.5, irisV = 0.5, eyeOpen = 0.3;
  if (hasIris) {
    const r = eyeRatios(lm, R);
    const l = eyeRatios(lm, L);
    irisH = (r.h + l.h) / 2;
    irisV = (r.v + l.v) / 2;
    eyeOpen = (r.open + l.open) / 2;
  }
  const blink = (blend(cats, "eyeBlinkLeft") + blend(cats, "eyeBlinkRight")) / 2;
  const lookDown = (blend(cats, "eyeLookDownLeft") + blend(cats, "eyeLookDownRight")) / 2;
  const lookUp = (blend(cats, "eyeLookUpLeft") + blend(cats, "eyeLookUpRight")) / 2;
  return { yaw, pitch, roll, irisH, irisV, eyeOpen, blink, lookDown, lookUp, bbox: bboxOf(lm) };
}
