"use client";

import clsx from "clsx";
import { ConnectionQuality, LocalVideoTrack, Room, RoomEvent, Track } from "livekit-client";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { I } from "@/components/icons";
import { StudentStepper } from "@/components/StudentStepper";
import { Button, ErrorBox, Icon, PageLoader, Select, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { api, errMsg } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { browserInfo, saveMediaDevices } from "@/lib/device";
import type { LiveKitToken } from "@/lib/types";
import { captureBlob } from "@/proctoring/capture";
import { vision } from "@/proctoring/vision";

type Key = "camera" | "microphone" | "speaker" | "face" | "network" | "single_monitor";
type State = { state: "pending" | "ok" | "fail"; detail?: string };
type Sub = "face" | "mic" | "speaker" | "final";

const ROWS: { key: Key; label: string; icon: (c?: string) => React.ReactElement }[] = [
  { key: "camera", get label() { return t.check.camera; }, icon: Icon.cam },
  { key: "face", get label() { return t.check.face; }, icon: Icon.face },
  { key: "microphone", get label() { return t.check.microphone; }, icon: Icon.mic },
  { key: "speaker", get label() { return t.check.speaker; }, icon: Icon.speaker },
  { key: "network", get label() { return t.check.network; }, icon: Icon.wifi },
  { key: "single_monitor", get label() { return t.check.single_monitor; }, icon: Icon.monitor },
];

const SUBS: { key: Sub; label: string; icon: (c?: string) => React.ReactElement }[] = [
  { key: "face", get label() { return t.check.stepFace; }, icon: Icon.face },
  { key: "mic", get label() { return t.check.stepMic; }, icon: Icon.mic },
  { key: "speaker", get label() { return t.check.stepSpeaker; }, icon: Icon.speaker },
  { key: "final", get label() { return t.check.stepFinal; }, icon: Icon.wifi },
];

const MIN_BRIGHTNESS = 55;
// Hozircha o'chirilgan: ikkinchi monitor aniqlansa faqat qayd qilinadi, bloklamaydi.
// Qayta yoqish uchun true qiling (backend/app/api/student.py dagi REQUIRED_CHECKS ga ham qo'shing).
const REQUIRE_SINGLE_MONITOR = false;
const AUTO_NEXT_MS = 900;

export default function CheckPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { ready } = useRequireRole(["student"]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoRef = useRef<Blob | null>(null);
  const faceOkSince = useRef<number | null>(null);
  const [checks, setChecks] = useState<Record<Key, State>>(() =>
    Object.fromEntries(ROWS.map((r) => [r.key, { state: "pending" }])) as Record<Key, State>,
  );
  const [sub, setSub] = useState<Sub>("face");
  const visited = useRef<Set<Sub>>(new Set(["face"]));
  const [ratio, setRatio] = useState(4 / 3);
  const [level, setLevel] = useState(0);
  const [faceMsg, setFaceMsg] = useState<string>("");
  const [devices, setDevices] = useState<{ cams: MediaDeviceInfo[]; mics: MediaDeviceInfo[] }>({ cams: [], mics: [] });
  const [camId, setCamId] = useState<string>("");
  const [micId, setMicId] = useState<string>("");
  const [streamVer, setStreamVer] = useState(0);
  const [toneAsked, setToneAsked] = useState(false);
  const [modelState, setModelState] = useState<"loading" | "ready" | "error">("loading");
  const modelStateRef = useRef(modelState);
  modelStateRef.current = modelState;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const set = useCallback((k: Key, v: State) => setChecks((c) => ({ ...c, [k]: v })), []);
  const go = useCallback((s: Sub) => {
    visited.current.add(s);
    setSub(s);
  }, []);

  // 1) monitor (brauzer/qurilma cheklovi yo'q — telefon ham, kompyuter ham bo'ladi)
  useEffect(() => {
    if (!ready) return;
    const monitorState = (ext: boolean | undefined): State => {
      if (ext === true) return REQUIRE_SINGLE_MONITOR ? { state: "fail", detail: t.check.monitorBad } : { state: "ok", detail: t.check.monitorAllowed };
      return { state: "ok", detail: ext === undefined ? t.check.monitorUnknown : undefined };
    };
    set("single_monitor", monitorState((window.screen as Screen & { isExtended?: boolean }).isExtended));
    const onChange = () => set("single_monitor", monitorState((window.screen as Screen & { isExtended?: boolean }).isExtended));
    const scr = window.screen as unknown as EventTarget;
    scr.addEventListener?.("change", onChange);
    return () => scr.removeEventListener?.("change", onChange);
  }, [ready, set]);

  // 2) kamera + mikrofon — alohida so'raladi: biri bloklansa, ikkinchisi baribir ishlaydi
  const openMedia = useCallback(async (cam?: string, mic?: string) => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    const s = new MediaStream();
    const vt = await getTrack("video", cam).catch((e) => {
      set("camera", { state: "fail", detail: mediaErrText(e, "video") });
      return null;
    });
    const at = await getTrack("audio", mic).catch((e) => {
      set("microphone", { state: "fail", detail: mediaErrText(e, "audio") });
      return null;
    });
    if (vt) {
      s.addTrack(vt);
      set("camera", { state: "ok", detail: vt.label });
    }
    if (at) {
      s.addTrack(at);
      setChecks((c) => (c.microphone.state === "ok" ? c : { ...c, microphone: { state: "pending", detail: t.check.speakTip } }));
    }
    streamRef.current = s;
    setStreamVer((n) => n + 1);
    if (videoRef.current) {
      videoRef.current.srcObject = s;
      await videoRef.current.play().catch(() => {});
    }
    setCamId(vt?.getSettings().deviceId || "");
    setMicId(at?.getSettings().deviceId || "");
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    setDevices({
      cams: list.filter((d) => d.kind === "videoinput" && d.deviceId),
      mics: list.filter((d) => d.kind === "audioinput" && d.deviceId),
    });
    return s;
  }, [set]);

  useEffect(() => {
    if (!ready) return;
    openMedia();
    return () => streamRef.current?.getTracks().forEach((tr) => tr.stop());
  }, [ready, openMedia]);

  // kadr nisbati — telefonda kamera vertikal bo'ladi, kesilmasligi uchun konteyner shunga moslashadi
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const upd = () => v.videoWidth && v.videoHeight && setRatio(v.videoWidth / v.videoHeight);
    v.addEventListener("loadedmetadata", upd);
    v.addEventListener("resize", upd);
    upd();
    return () => {
      v.removeEventListener("loadedmetadata", upd);
      v.removeEventListener("resize", upd);
    };
  }, [ready, streamVer]);

  // mikrofon darajasi
  useEffect(() => {
    const s = streamRef.current;
    if (!s || !s.getAudioTracks().length) return;
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(s);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    let peakFrames = 0;
    const iv = setInterval(() => {
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) * (v - 128);
      const rms = Math.sqrt(sum / buf.length) / 128;
      const lv = Math.min(1, rms * 4);
      setLevel(lv);
      if (lv > 0.15) peakFrames++;
      if (peakFrames >= 3) set("microphone", { state: "ok", detail: t.check.micOk });
    }, 100);
    // iOS Safari/Android: AudioContext faqat foydalanuvchi teginishidan keyin ishlaydi
    const wake = () => ctx.resume().catch(() => {});
    window.addEventListener("pointerdown", wake);
    return () => {
      clearInterval(iv);
      window.removeEventListener("pointerdown", wake);
      ctx.close();
    };
  }, [streamVer, set]);

  // 3) yuz tahlili
  useEffect(() => {
    if (!ready) return;
    let stop = false;
    vision()
      .init(true)
      .then(() => setModelState("ready"))
      .catch(() => setModelState("error"));
    const loop = async () => {
      while (!stop) {
        const v = videoRef.current;
        if (v && v.videoWidth && modelStateRef.current === "ready") {
          const r = await vision().analyze(v);
          if (r) {
            const f = r.face;
            let problem = "";
            if (r.faceCount === 0) problem = t.check.noFace;
            else if (r.faceCount > 1) problem = t.check.manyFaces;
            else if (r.brightness < MIN_BRIGHTNESS) problem = t.check.tooDark;
            else if (f && f.bbox.w < 0.16) problem = t.check.tooFar;
            else if (f) {
              const cx = f.bbox.x + f.bbox.w / 2;
              const cy = f.bbox.y + f.bbox.h / 2;
              if (cx < 0.3 || cx > 0.7 || cy < 0.25 || cy > 0.75) problem = t.check.notCentered;
            }
            setFaceMsg(problem);
            if (problem) {
              faceOkSince.current = null;
              setChecks((c) => (c.face.state === "ok" ? c : { ...c, face: { state: "fail", detail: problem } }));
            } else {
              faceOkSince.current ??= Date.now();
              if (Date.now() - faceOkSince.current > 1500) {
                if (!photoRef.current) photoRef.current = await captureBlob(v, 640, 0.85);
                setChecks((c) => (c.face.state === "ok" ? c : { ...c, face: { state: "ok", detail: t.check.faceOk } }));
              }
            }
          }
        }
        await new Promise((res) => setTimeout(res, 250));
      }
    };
    loop();
    return () => {
      stop = true;
    };
  }, [ready]);

  // 4) internet (LiveKit ulanish sifati) — kamera ochilgach fonda tekshiriladi
  const testNetwork = useCallback(async () => {
    const s = streamRef.current;
    if (!s) return;
    set("network", { state: "pending", detail: t.check.netChecking });
    const room = new Room();
    try {
      const tok = await api<LiveKitToken>(`/sessions/${id}/precheck-token`, { method: "POST" });
      await room.connect(tok.ws_url, tok.token);
      const vt = s.getVideoTracks()[0];
      if (vt) await room.localParticipant.publishTrack(new LocalVideoTrack(vt.clone()), { source: Track.Source.Camera });
      const quality = await new Promise<ConnectionQuality>((resolve) => {
        const timer = setTimeout(() => resolve(room.localParticipant.connectionQuality), 8000);
        room.on(RoomEvent.ConnectionQualityChanged, (q, p) => {
          if (p.identity === room.localParticipant.identity && q !== ConnectionQuality.Unknown) {
            clearTimeout(timer);
            setTimeout(() => resolve(room.localParticipant.connectionQuality), 2500);
          }
        });
      });
      const qName = { excellent: "A'lo", good: "Yaxshi", poor: "Past", lost: "Uzildi", unknown: "Ulandi" }[quality] || quality;
      if (quality === ConnectionQuality.Poor || quality === ConnectionQuality.Lost) set("network", { state: "fail", detail: `${t.check.netBad}: ${qName}` });
      else set("network", { state: "ok", detail: qName });
    } catch (e) {
      set("network", { state: "fail", detail: `${t.check.netFail}: ${errMsg(e)}` });
    } finally {
      room.localParticipant.trackPublications.forEach((p) => p.track?.stop());
      await room.disconnect();
    }
  }, [id, set]);

  useEffect(() => {
    if (checks.camera.state === "ok" && checks.network.state === "pending" && !checks.network.detail) testNetwork();
  }, [checks.camera.state, checks.network, testNetwork]);

  // Bosqich o'tganda keyingisiga avtomatik o'tish (foydalanuvchi orqaga qaytgan bo'lsa — yo'q)
  const autoNext = useCallback(
    (from: Sub, to: Sub, ok: boolean) => {
      if (sub !== from || !ok || visited.current.has(to)) return;
      const tm = setTimeout(() => go(to), AUTO_NEXT_MS);
      return () => clearTimeout(tm);
    },
    [sub, go],
  );
  useEffect(() => autoNext("face", "mic", checks.face.state === "ok" && checks.camera.state === "ok"), [autoNext, checks.face.state, checks.camera.state]);
  useEffect(() => autoNext("mic", "speaker", checks.microphone.state === "ok"), [autoNext, checks.microphone.state]);
  useEffect(() => autoNext("speaker", "final", checks.speaker.state === "ok"), [autoNext, checks.speaker.state]);

  // 5) karnay
  const playTone = () => {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 660;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.2);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 1.3);
    setTimeout(() => ctx.close(), 1600);
    setToneAsked(true);
  };

  const allOk = ROWS.every((r) => checks[r.key].state === "ok");

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const v = videoRef.current;
      const photo = photoRef.current || (v ? await captureBlob(v, 640, 0.85) : null);
      if (!photo) throw new Error(t.check.noFace);
      const results = Object.fromEntries(ROWS.map((r) => [r.key, { ok: checks[r.key].state === "ok", detail: checks[r.key].detail }]));
      const form = new FormData();
      // Brauzer ma'lumoti faqat qayd uchun (bloklamaydi)
      const b = browserInfo();
      form.append(
        "results",
        JSON.stringify({
          ...results,
          browser: { ok: true, detail: b.name, mobile: b.mobile },
          user_agent: navigator.userAgent,
          screen: `${screen.width}x${screen.height}`,
        }),
      );
      form.append("face_photo", photo, "face.jpg");
      await api(`/sessions/${id}/precheck`, { form, method: "POST" });
      saveMediaDevices({ camera: camId, mic: micId });
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      router.push(`/student/session/${id}/calibrate`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!ready) return <PageLoader />;

  const faceStep = sub === "face";
  const faceOk = checks.face.state === "ok";
  const camFail = checks.camera.state === "fail";
  const subDone: Record<Sub, boolean> = {
    face: faceOk && checks.camera.state === "ok",
    mic: checks.microphone.state === "ok",
    speaker: checks.speaker.state === "ok",
    final: allOk,
  };
  const segs = 14;
  const lit = Math.round(level * segs);
  const subIdx = SUBS.findIndex((s) => s.key === sub);
  const nextSub = SUBS[subIdx + 1]?.key;
  const prevSub = SUBS[subIdx - 1]?.key;

  // Yuz bosqichida katta, keyin — kichik ko'rinish (bitta <video> element, oqim uzilmaydi)
  const videoBox: React.CSSProperties = faceStep
    ? { aspectRatio: String(ratio), width: `min(100%, calc(58vh * ${ratio}))` }
    : { aspectRatio: String(ratio), height: 132 };

  const statusText = camFail
    ? checks.camera.detail
    : modelState === "loading"
      ? t.check.modelsLoading
      : faceOk
        ? t.check.faceOk
        : faceMsg || t.check.faceSearching;

  return (
    <div className="min-h-screen bg-[#F6F9FC]">
      <StudentStepper current={2} />
      <main className="mx-auto max-w-2xl px-4 pb-10 pt-4 sm:px-6 sm:pt-6">
        {/* Bosqichlar */}
        <ol className="mb-4 grid grid-cols-4 gap-1.5 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70">
          {SUBS.map((s, i) => {
            const reachable = visited.current.has(s.key) || i <= subIdx;
            return (
              <li key={s.key}>
                <button
                  type="button"
                  disabled={!reachable}
                  onClick={() => go(s.key)}
                  className={clsx(
                    "flex w-full flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] font-semibold transition sm:flex-row sm:justify-center sm:gap-2 sm:text-sm",
                    sub === s.key ? "bg-brand-50 text-brand-700 ring-1 ring-brand-200" : subDone[s.key] ? "text-brand-700" : "text-ink-muted",
                    reachable && sub !== s.key && "hover:bg-slate-50",
                  )}
                >
                  <span
                    className={clsx(
                      "grid h-7 w-7 place-items-center rounded-full",
                      subDone[s.key] ? "bg-brand-500 text-white" : sub === s.key ? "bg-white text-brand-600 ring-2 ring-brand-300" : "bg-slate-100",
                    )}
                  >
                    {subDone[s.key] ? Icon.check("h-3.5 w-3.5") : s.icon("h-4 w-4")}
                  </span>
                  {s.label}
                </button>
              </li>
            );
          })}
        </ol>

        {/* Kamera */}
        <div className={clsx("flex flex-col items-center", faceStep ? "mb-4" : "mb-3")}>
          <div
            style={videoBox}
            className={clsx(
              "relative max-w-full overflow-hidden bg-slate-900 shadow-[0_18px_50px_-20px_rgba(15,27,61,0.45)] transition-[height,width] duration-300",
              faceStep ? "rounded-[28px]" : "rounded-2xl ring-4 ring-white",
            )}
          >
            <video ref={videoRef} muted playsInline autoPlay className="mirror h-full w-full object-cover" />
            {faceStep && !camFail && (
              <>
                {/* Oval yo'naltiruvchi */}
                <div className="pointer-events-none absolute inset-0 grid place-items-center">
                  <div
                    className={clsx(
                      "aspect-[3/4] h-[66%] max-w-[86%] rounded-[50%] border-[3px] transition-colors duration-300",
                      faceOk ? "border-emerald-400 shadow-[0_0_0_9999px_rgba(16,185,129,0.12)]" : faceMsg ? "border-amber-300 border-dashed" : "border-white/80 border-dashed",
                    )}
                  />
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
                  <span
                    className={clsx(
                      "flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-white shadow-lg backdrop-blur",
                      faceOk ? "bg-emerald-500/90" : faceMsg ? "bg-amber-500/90" : "bg-slate-900/70",
                    )}
                  >
                    {faceOk ? Icon.check("h-4 w-4") : modelState === "loading" || !faceMsg ? <Spinner className="h-4 w-4" /> : <I.info className="h-4 w-4" />}
                    {statusText}
                  </span>
                </div>
              </>
            )}
            {!faceStep && (
              <span className={clsx("absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full text-white", faceOk ? "bg-emerald-500" : "bg-amber-500")}>
                {faceOk ? Icon.check("h-3 w-3") : <I.info className="h-3 w-3" />}
              </span>
            )}
          </div>
        </div>

        {/* Bosqich kartasi */}
        <section className="rounded-3xl border border-slate-200/60 bg-white p-5 shadow-[0_10px_40px_-18px_rgba(15,27,61,0.18)] sm:p-7">
          {sub === "face" && (
            <div className="text-center">
              <h2 className="text-xl font-extrabold text-ink sm:text-2xl">{t.check.faceTitle}</h2>
              <p className="mt-1.5 text-sm text-ink-muted sm:text-base">{t.check.faceHint}</p>
              {camFail && (
                <div className="mt-4">
                  <ErrorBox>{checks.camera.detail}</ErrorBox>
                  <Button className="mt-3" variant="secondary" onClick={() => openMedia(camId || undefined, micId || undefined)}>
                    {t.app.retry}
                  </Button>
                </div>
              )}
              {devices.cams.length > 1 && (
                <Select value={camId} onChange={(e) => openMedia(e.target.value, micId)} className="mx-auto mt-4 h-10 max-w-xs" aria-label={t.check.cameraSelect}>
                  {devices.cams.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || t.check.cameraSelect}</option>
                  ))}
                </Select>
              )}
            </div>
          )}

          {sub === "mic" && (
            <div className="text-center">
              <h2 className="text-xl font-extrabold text-ink sm:text-2xl">{t.check.micTitle}</h2>
              <p className="mt-1.5 text-sm text-ink-muted sm:text-base">{t.check.micHint}</p>
              <div className="mt-6 flex justify-center">
                <span
                  className={clsx(
                    "grid h-20 w-20 place-items-center rounded-full transition-all duration-100",
                    checks.microphone.state === "ok" ? "bg-emerald-500 text-white" : "bg-brand-50 text-brand-600",
                  )}
                  style={{ boxShadow: `0 0 0 ${Math.round(level * 22)}px rgba(20,168,151,0.18)` }}
                >
                  {Icon.mic("h-9 w-9")}
                </span>
              </div>
              <div className="mt-6 flex h-12 items-end justify-center gap-1.5">
                {Array.from({ length: segs }).map((_, i) => (
                  <span
                    key={i}
                    className={clsx("w-2.5 rounded-full transition-all duration-100 sm:w-3", i < lit ? "bg-emerald-500" : "bg-slate-200")}
                    style={{ height: `${30 + (i / segs) * 70}%` }}
                  />
                ))}
              </div>
              <StatusLine st={checks.microphone} />
              {checks.microphone.state === "fail" && (
                <Button className="mt-3" variant="secondary" onClick={() => openMedia(camId || undefined, micId || undefined)}>
                  {t.app.retry}
                </Button>
              )}
              {devices.mics.length > 1 && (
                <Select value={micId} onChange={(e) => openMedia(camId, e.target.value)} className="mx-auto mt-4 h-10 max-w-xs" aria-label={t.check.micSelect}>
                  {devices.mics.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || t.check.micSelect}</option>
                  ))}
                </Select>
              )}
            </div>
          )}

          {sub === "speaker" && (
            <div className="text-center">
              <h2 className="text-xl font-extrabold text-ink sm:text-2xl">{t.check.speakerTitle}</h2>
              <p className="mt-1.5 text-sm text-ink-muted sm:text-base">{t.check.speakerHint}</p>
              <button
                type="button"
                onClick={playTone}
                className="mx-auto mt-6 flex h-14 items-center gap-3 rounded-2xl bg-brand-50 px-6 text-base font-bold text-brand-700 ring-1 ring-brand-200 transition hover:bg-brand-100"
              >
                {Icon.speaker("h-6 w-6")}
                {t.check.playTest}
              </button>
              {toneAsked && checks.speaker.state !== "ok" && (
                <div className="mt-5">
                  <div className="text-sm font-semibold text-ink">{t.check.heardQ}</div>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Button size="lg" onClick={() => set("speaker", { state: "ok" })}>{t.check.heardYes}</Button>
                    <Button size="lg" variant="secondary" onClick={() => set("speaker", { state: "fail", detail: t.check.speakerTip })}>
                      {t.check.heardNo}
                    </Button>
                  </div>
                </div>
              )}
              <StatusLine st={checks.speaker} hidePending />
            </div>
          )}

          {sub === "final" && (
            <div>
              <div className="text-center">
                <h2 className="text-xl font-extrabold text-ink sm:text-2xl">{t.check.finalTitle}</h2>
                <p className="mt-1.5 text-sm text-ink-muted sm:text-base">{t.check.finalHint}</p>
              </div>
              <ul className="mt-5 divide-y divide-slate-100">
                {ROWS.map((r) => {
                  const st = checks[r.key];
                  const fixTo: Sub | null =
                    r.key === "camera" || r.key === "face" ? "face" : r.key === "microphone" ? "mic" : r.key === "speaker" ? "speaker" : null;
                  return (
                    <li key={r.key} className="flex items-center gap-3 py-3">
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600">{r.icon("h-5 w-5")}</span>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-ink">{r.label}</div>
                        {st.detail && <div className={clsx("text-xs", st.state === "fail" ? "text-red-600" : "truncate text-ink-muted")}>{st.detail}</div>}
                      </div>
                      {st.state === "fail" && fixTo && (
                        <Button size="sm" variant="secondary" onClick={() => go(fixTo)}>{t.check.fix}</Button>
                      )}
                      {st.state === "fail" && r.key === "network" && (
                        <Button size="sm" variant="secondary" onClick={testNetwork}>{t.app.retry}</Button>
                      )}
                      <StateIcon st={st.state} />
                    </li>
                  );
                })}
              </ul>
              <ErrorBox>{error}</ErrorBox>
              <Button size="lg" className="mt-4 w-full" disabled={!allOk} loading={busy} onClick={submit}>
                {t.check.continue} {Icon.arrow()}
              </Button>
            </div>
          )}

          {sub !== "final" && (
            <div className="mt-6 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
              {prevSub ? (
                <Button variant="ghost" onClick={() => go(prevSub)}>{t.check.back}</Button>
              ) : (
                <span />
              )}
              <Button disabled={!subDone[sub]} onClick={() => nextSub && go(nextSub)}>
                {t.check.next} {Icon.arrow()}
              </Button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function StatusLine({ st, hidePending }: { st: State; hidePending?: boolean }) {
  if (!st.detail || (hidePending && st.state === "pending")) return null;
  return (
    <div
      className={clsx(
        "mt-4 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-semibold",
        st.state === "ok" ? "bg-emerald-50 text-emerald-700" : st.state === "fail" ? "bg-red-50 text-red-600" : "bg-slate-100 text-ink-soft",
      )}
    >
      {st.state === "ok" && Icon.check("h-4 w-4")}
      {st.detail}
    </div>
  );
}

async function getTrack(kind: "video" | "audio", deviceId?: string): Promise<MediaStreamTrack> {
  const base: MediaTrackConstraints =
    kind === "video"
      ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: deviceId ? undefined : "user" }
      : { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 };
  const ask = (c: MediaTrackConstraints) =>
    navigator.mediaDevices.getUserMedia({ [kind]: c }).then((s) => s.getTracks()[0]);
  try {
    return await ask(deviceId ? { ...base, deviceId: { exact: deviceId } } : base);
  } catch (e) {
    // tanlangan qurilma endi yo'q bo'lsa — standart qurilma bilan qayta urinamiz
    const name = (e as DOMException)?.name;
    if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) return ask(base);
    throw e;
  }
}

function mediaErrText(e: unknown, kind: "video" | "audio"): string {
  const err = e as DOMException;
  const msg = String(err?.message || "").toLowerCase();
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      if (msg.includes("system")) return kind === "video" ? t.check.camSystemBlocked : t.check.micSystemBlocked;
      return kind === "video" ? t.check.cameraDenied : t.check.micDenied;
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return t.check.deviceBusy;
    case "NotFoundError":
    case "OverconstrainedError":
      return t.check.deviceNotFound;
    default:
      return `${t.check.deviceError}: ${err?.message || String(e)}`;
  }
}

function StateIcon({ st }: { st: State["state"] }) {
  if (st === "ok") return <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white ring-4 ring-emerald-100">{Icon.check()}</span>;
  if (st === "fail") return <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-500 text-white ring-4 ring-red-100">{Icon.x()}</span>;
  return <span className="h-8 w-8 shrink-0 animate-spin rounded-full border-[3px] border-dotted border-amber-400" />;
}
