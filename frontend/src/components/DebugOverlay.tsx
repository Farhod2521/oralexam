"use client";

// Debug rejimi: yuz nuqtalari, burchaklar va joriy yo'nalish — chegaralarni sozlash uchun.
import type { EngineSnapshot } from "@/proctoring/engine";
import type { Calibration, FrameResult } from "@/proctoring/types";

export function DebugOverlay({ frame, snap, cal, mirror = true }: { frame: FrameResult | null; snap?: EngineSnapshot | null; cal?: Calibration | null; mirror?: boolean }) {
  if (!frame) return null;
  const mx = (x: number) => (mirror ? 1 - x : x) * 100;
  const f = frame.face;
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {frame.faces.map((b, i) => (
          <rect key={i} x={mx(b.x + (mirror ? b.w : 0))} y={b.y * 100} width={b.w * 100} height={b.h * 100} fill="none" stroke={i === 0 ? "#22c55e" : "#ef4444"} strokeWidth="0.4" />
        ))}
        {frame.landmarks?.map(([x, y], i) => <circle key={i} cx={mx(x)} cy={y * 100} r="0.5" fill="#facc15" />)}
        {frame.phone && (
          <rect x={mx(frame.phone.bbox.x + (mirror ? frame.phone.bbox.w : 0))} y={frame.phone.bbox.y * 100} width={frame.phone.bbox.w * 100} height={frame.phone.bbox.h * 100} fill="none" stroke="#ef4444" strokeWidth="0.6" strokeDasharray="1.5 1" />
        )}
      </svg>
      <div className="pointer-events-none absolute left-2 top-2 rounded-lg bg-black/70 p-2 font-mono text-[11px] leading-4 text-green-300">
        <div>faces: {frame.faceCount} · light: {frame.brightness.toFixed(0)} · {frame.procMs.toFixed(0)} ms</div>
        {f && (
          <>
            <div>yaw {f.yaw.toFixed(1)}° pitch {f.pitch.toFixed(1)}° roll {f.roll.toFixed(1)}°</div>
            <div>iris H {f.irisH.toFixed(3)} V {f.irisV.toFixed(3)} open {f.eyeOpen.toFixed(2)}</div>
            <div>blend ↓{f.lookDown.toFixed(2)} ↑{f.lookUp.toFixed(2)} blink {f.blink.toFixed(2)}</div>
          </>
        )}
        {snap && (
          <>
            <div className="text-yellow-300">
              dir: {snap.gaze.dir} · Δyaw {snap.gaze.yawDev.toFixed(1)} · Δpitch {snap.gaze.pitchDev.toFixed(1)}
            </div>
            <div>level: {snap.level} · open: {snap.open.map((e) => e.type).join(", ") || "—"}</div>
          </>
        )}
        {frame.phone && <div className="text-red-300">phone {frame.phone.score.toFixed(2)}</div>}
        {cal && (
          <div className="text-sky-300">
            cal H[{cal.iris.hMin.toFixed(2)}–{cal.iris.hMax.toFixed(2)}] V[{cal.iris.vMin.toFixed(2)}–{cal.iris.vMax.toFixed(2)}] yaw0 {cal.yaw0.toFixed(1)} pitch0 {cal.pitch0.toFixed(1)}
          </div>
        )}
      </div>
    </>
  );
}
