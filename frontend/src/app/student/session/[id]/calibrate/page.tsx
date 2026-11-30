"use client";

import clsx from "clsx";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { DebugOverlay } from "@/components/DebugOverlay";
import { StudentStepper } from "@/components/StudentStepper";
import { Button, Card, ErrorBox, PageLoader, Spinner } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { loadMediaDevices } from "@/lib/device";
import { CAL_POINTS, computeCalibration, type Samples } from "@/proctoring/calibration";
import type { Calibration, FaceData, FrameResult } from "@/proctoring/types";
import { vision } from "@/proctoring/vision";

const SETTLE_MS = 600;
const COLLECT_MS = 1500;
const MIN_SAMPLES = 5;

function CalibrateInner() {
  const { id } = useParams<{ id: string }>();
  const debug = useSearchParams().get("debug") === "1";
  const router = useRouter();
  const { ready } = useRequireRole(["student"]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [phase, setPhase] = useState<"intro" | "run" | "saving" | "done">("intro");
  const [idx, setIdx] = useState(0);
  const [progress, setProgress] = useState(0);
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const [frame, setFrame] = useState<FrameResult | null>(null);
  const [cal, setCal] = useState<Calibration | null>(null);
  const [modelReady, setModelReady] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let stream: MediaStream | null = null;
    const dev = loadMediaDevices();
    navigator.mediaDevices
      .getUserMedia({ video: { deviceId: dev.camera ? { ideal: dev.camera } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } } })
      .then((s) => {
        stream = s;
        streamRef.current = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          videoRef.current.play().catch(() => {});
        }
      })
      .catch((e) => setError(errMsg(e)));
    vision().init(true).then(() => setModelReady(true)).catch((e) => setError(errMsg(e)));
    return () => stream?.getTracks().forEach((tr) => tr.stop());
  }, [ready]);

  // intro va run fazalarida turli <video> elementlari — oqimni qayta ulaymiz
  useEffect(() => {
    const v = videoRef.current;
    if (v && streamRef.current && v.srcObject !== streamRef.current) {
      v.srcObject = streamRef.current;
      v.play().catch(() => {});
    }
  }, [phase]);

  const run = async () => {
    setError("");
    try {
      await document.documentElement.requestFullscreen?.();
    } catch {
      /* ixtiyoriy */
    }
    setPhase("run");
    const samples = { center: [], tl: [], tr: [], bl: [], br: [] } as Samples;
    for (let i = 0; i < CAL_POINTS.length; i++) {
      const p = CAL_POINTS[i];
      setIdx(i);
      let attempt = 0;
      while (true) {
        setProgress(0);
        setHint(attempt ? t.calibrate.repeat : "");
        await new Promise((r) => setTimeout(r, SETTLE_MS));
        const got: FaceData[] = [];
        const t0 = performance.now();
        while (performance.now() - t0 < COLLECT_MS) {
          const v = videoRef.current;
          const r = v ? await vision().analyze(v, { wantLandmarks: debug }) : null;
          if (r) {
            setFrame(r);
            if (r.faceCount === 1 && r.face) got.push(r.face);
            else setHint(t.calibrate.noFace);
          }
          setProgress(Math.min(1, (performance.now() - t0) / COLLECT_MS));
          await new Promise((res) => setTimeout(res, 60));
        }
        if (got.length >= MIN_SAMPLES || attempt >= 3) {
          samples[p.name] = got;
          break;
        }
        attempt++;
      }
    }
    if (Object.values(samples).some((s) => s.length < 2)) {
      setPhase("intro");
      setError(t.calibrate.noFace);
      return;
    }
    const c = computeCalibration(samples);
    setCal(c);
    setPhase("saving");
    try {
      await api(`/sessions/${id}/calibration`, { body: { calibration: c } });
      setPhase("done");
      setTimeout(() => router.push(`/student/session/${id}/room${debug ? "?debug=1" : ""}`), debug ? 4000 : 800);
    } catch (e) {
      setPhase("intro");
      setError(errMsg(e));
    }
  };

  if (!ready) return <PageLoader />;

  if (phase === "intro") {
    return (
      <div className="min-h-screen bg-slate-50">
        <StudentStepper current={3} />
        <main className="mx-auto max-w-3xl px-4 py-10">
          <Card className="p-8 text-center">
            <h1 className="mb-3 text-2xl font-extrabold text-ink">{t.steps.calibrate}</h1>
            <p className="mx-auto mb-6 max-w-xl text-ink-soft">{t.calibrate.intro}</p>
            <div className="relative mx-auto mb-6 aspect-video w-full max-w-md overflow-hidden rounded-2xl bg-slate-900">
              <video ref={videoRef} muted playsInline className="mirror h-full w-full object-cover" />
            </div>
            <ErrorBox>{error}</ErrorBox>
            <Button size="lg" className="mt-4" disabled={!modelReady} onClick={run}>
              {!modelReady && <Spinner className="h-4 w-4" />}
              {t.calibrate.start}
            </Button>
          </Card>
        </main>
      </div>
    );
  }

  const R = 26;
  const C = 2 * Math.PI * R;
  return (
    <div className="fixed inset-0 overflow-hidden bg-[#F7F8FB]">
      <div className="absolute left-1/2 top-5 -translate-x-1/2 text-center">
        <span className="inline-block rounded-full bg-brand-100 px-5 py-1.5 text-lg font-bold text-ink">
          {Math.min(idx + 1, 5)} / 5
        </span>
        <h1 className="mt-3 whitespace-nowrap text-3xl font-extrabold text-ink">
          {phase === "run" ? t.calibrate.title : phase === "saving" ? t.calibrate.saving : t.calibrate.done}
        </h1>
        {hint && phase === "run" && <div className="mt-2 font-medium text-amber-600">{hint}</div>}
      </div>

      {CAL_POINTS.map((q, i) => (
        <div key={q.name} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${q.x * 100}%`, top: `${q.y * 100}%` }}>
          {i === idx && phase === "run" ? (
            <div className="relative flex h-32 w-32 items-center justify-center">
              <div className="absolute inset-0 rounded-full bg-brand-200/40 blur-xl" />
              <svg className="absolute inset-0 -rotate-90" viewBox="0 0 64 64">
                <circle cx="32" cy="32" r={R} fill="white" stroke="#E2E8F0" strokeWidth="3" />
                <circle cx="32" cy="32" r={R} fill="none" stroke="#13A897" strokeWidth="3" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - progress)} />
              </svg>
              <span className="relative h-12 w-12 rounded-full bg-brand-400" />
            </div>
          ) : (
            <span className={clsx("block h-12 w-12 rounded-full", i < idx || phase !== "run" ? "bg-brand-200" : "bg-slate-300")} />
          )}
        </div>
      ))}

      <div className="absolute bottom-6 left-1/2 aspect-video w-80 -translate-x-1/2 overflow-hidden rounded-2xl border-4 border-white bg-slate-900 shadow-xl">
        <video ref={videoRef} muted playsInline className="mirror h-full w-full object-cover" />
        {debug && <DebugOverlay frame={frame} cal={cal} />}
      </div>
    </div>
  );
}

export default function CalibratePage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <CalibrateInner />
    </Suspense>
  );
}
