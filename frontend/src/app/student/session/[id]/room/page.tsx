"use client";

import { LiveKitRoom, RoomAudioRenderer, VideoTrack, useConnectionState, useLocalParticipant, useRoomContext, useTracks } from "@livekit/components-react";
import clsx from "clsx";
import { ConnectionState, RoomEvent, Track, VideoPresets, type LocalTrack } from "livekit-client";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { DebugOverlay } from "@/components/DebugOverlay";
import { RecordingPill, TopBanner, beep } from "@/components/exam/Banner";
import { StudentStepper } from "@/components/StudentStepper";
import { Button, Card, ErrorBox, Icon, Logo, PageLoader, Spinner } from "@/components/ui";
import { t } from "@/i18n";
import { ApiError, api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { deviceId, loadMediaDevices } from "@/lib/device";
import { AUDIO_CAPTURE, TOPIC_PROCTOR, TOPIC_TEACHER, decode, publish, roomOptions, type TeacherMsg } from "@/lib/live";
import { fmtOffset, serverNow, syncTime } from "@/lib/time";
import type { ExamSession, LiveKitToken } from "@/lib/types";
import { defaultCalibration } from "@/proctoring/calibration";
import { ProctorEngine, type EngineSnapshot } from "@/proctoring/engine";
import { EventReporter } from "@/proctoring/reporter";
import { DEFAULT_SEVERITY } from "@/proctoring/rules";
import type { Calibration, EventType, Thresholds } from "@/proctoring/types";

interface ProctorCfg {
  thresholds: Thresholds;
  calibration: Calibration | null;
  status: string;
  show_questions_to_student: boolean;
}

interface StateResp {
  status: string;
  teacher_connected: boolean;
  recording_started_at: string | null;
  current_question?: number | null;
  started_questions?: number[];
}

function RoomInner() {
  const { id } = useParams<{ id: string }>();
  const debug = useSearchParams().get("debug") === "1";
  const { ready } = useRequireRole(["student"]);
  const { data: session } = useSWR<ExamSession>(ready ? `/sessions/${id}` : null, fetcher, { refreshInterval: 15000 });
  const { data: cfg } = useSWR<ProctorCfg>(ready ? `/sessions/${id}/proctor-config` : null, fetcher);
  const [tok, setTok] = useState<LiveKitToken | null>(null);
  const [tokErr, setTokErr] = useState<{ msg: string; code?: string } | null>(null);

  const getToken = useCallback(async () => {
    setTokErr(null);
    try {
      await syncTime();
      setTok(await api<LiveKitToken>(`/sessions/${id}/token`, { body: { device_id: deviceId() } }));
    } catch (e) {
      setTokErr({ msg: errMsg(e), code: e instanceof ApiError ? e.code : undefined });
    }
  }, [id]);

  useEffect(() => {
    if (ready) getToken();
  }, [ready, getToken]);

  if (!ready || !session || !cfg) return <PageLoader />;

  if (tokErr) {
    return (
      <div className="min-h-screen bg-slate-50">
        <StudentStepper current={4} />
        <main className="mx-auto max-w-xl px-4 py-16">
          <Card className="p-8 text-center">
            <ErrorBox>{tokErr.code === "duplicate_login" ? `${t.room.duplicate}. ${tokErr.msg}` : tokErr.msg}</ErrorBox>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/student"><Button variant="secondary">{t.room.backToList}</Button></Link>
              <Button onClick={getToken}>{t.app.retry}</Button>
            </div>
          </Card>
        </main>
      </div>
    );
  }
  if (!tok) return <PageLoader />;

  const dev = loadMediaDevices();
  return (
    <LiveKitRoom
      serverUrl={tok.ws_url}
      token={tok.token}
      connect
      video={{ deviceId: dev.camera, resolution: VideoPresets.h720.resolution }}
      audio={{ ...AUDIO_CAPTURE, deviceId: dev.mic }}
      options={roomOptions({ disconnectOnPageLeave: true })}
      onError={(e) => console.error(e)}
    >
      <RoomAudioRenderer />
      <StudentRoom session={session} cfg={cfg} debug={debug} />
    </LiveKitRoom>
  );
}

const BANNER_TEXT: Partial<Record<EventType, string>> = {
  look_side: t.banner.look,
  look_down: t.banner.look,
  look_up: t.banner.look,
  no_face: t.banner.no_face,
  multiple_faces: t.banner.multiple_faces,
  phone_detected: t.banner.phone_detected,
  face_out_of_frame: t.banner.face_out_of_frame,
  fullscreen_exit: t.banner.fullscreen_exit,
  tab_hidden: t.banner.tab_hidden,
  window_blur: t.banner.window_blur,
  frequent_glance: t.banner.frequent_glance,
  camera_off: t.banner.camera_off,
  mic_off: t.banner.mic_off,
  reading_pattern: t.banner.reading_pattern,
};

function StudentRoom({ session, cfg, debug }: { session: ExamSession; cfg: ProctorCfg; debug: boolean }) {
  const room = useRoomContext();
  const conn = useConnectionState();
  const { localParticipant } = useLocalParticipant();
  const videoRef = useRef<HTMLVideoElement>(null);
  const engineRef = useRef<ProctorEngine | null>(null);
  const reporterRef = useRef<EventReporter | null>(null);
  const [snap, setSnap] = useState<EngineSnapshot | null>(null);
  const [state, setState] = useState<StateResp>({ status: session.status, teacher_connected: session.teacher_connected, recording_started_at: session.recording_started_at });
  const [isFs, setIsFs] = useState(false);
  const everFs = useRef(false);
  const [camOk, setCamOk] = useState(true);
  const [micOk, setMicOk] = useState(true);
  const [teacherMsg, setTeacherMsg] = useState<string | null>(null);
  const [question, setQuestion] = useState<string | null>(null);
  const [activeQ, setActiveQ] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const ticketQs = session.ticket?.questions ?? [];
  const hasQ = ticketQs.length > 0;
  const ticketLabel = session.ticket ? (session.ticket.reserve ? t.ticket.reserveN(session.ticket.number) : t.ticket.ticketN(session.ticket.number)) : "";
  const [now, setNow] = useState(serverNow());
  const [finishing, setFinishing] = useState(false);
  const [qBusy, setQBusy] = useState(false);
  const lastQStart = useRef(0);
  const autoQ = useRef(false);
  const lastAlertRef = useRef<string>("");

  const phase: "waiting" | "exam" | "ended" =
    state.status === "in_progress" ? "exam" : state.status === "finished" || state.status === "graded" || state.status === "cancelled" ? "ended" : "waiting";

  const teacherIdentity = `teacher-${session.teacher.id}`;
  const teacherTracks = useTracks([Track.Source.Camera], { onlySubscribed: true }).filter((tr) => tr.participant.identity === teacherIdentity);
  const teacherOnline = room.remoteParticipants.has(teacherIdentity) || state.teacher_connected;

  // ---- holat so'rovi (data channel'ga zaxira) ----
  const pollState = useCallback(async () => {
    try {
      const s = await api<StateResp>(`/sessions/${session.id}/state`, { noRedirect: true });
      setState(s);
    } catch {
      /* */
    }
  }, [session.id]);
  useEffect(() => {
    const iv = setInterval(pollState, 3000);
    return () => clearInterval(iv);
  }, [pollState]);

  // ---- savollar: qaysi savolga javob berilayotgani (videoda "bo'lim" belgisi bo'ladi) ----
  useEffect(() => {
    if (typeof state.current_question === "number") setActiveQ(state.current_question);
  }, [state.current_question]);
  const startQuestion = useCallback(async (i: number, silent = false) => {
    setQBusy(true);
    try {
      const r = await api<{ current_question: number | null; started_questions: number[] }>(`/sessions/${session.id}/question-start`, { body: { index: i } });
      setState((s) => ({ ...s, ...r }));
      setActiveQ(r.current_question);
      lastQStart.current = serverNow();
      publish(room, TOPIC_PROCTOR, { kind: "question_started", index: i });
    } catch (e) {
      if (!silent) alert(errMsg(e));
    } finally {
      setQBusy(false);
    }
  }, [session.id, room]);

  useEffect(() => {
    const iv = setInterval(() => setNow(serverNow()), 500);
    return () => clearInterval(iv);
  }, []);

  // ---- o'qituvchidan xabarlar ----
  useEffect(() => {
    const onData = (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== TOPIC_TEACHER) return;
      const m = decode<TeacherMsg>(payload);
      if (!m) return;
      if (m.kind === "warning") {
        setTeacherMsg(m.text);
        setTimeout(() => setTeacherMsg(null), 7000);
      } else if (m.kind === "question") {
        setQuestion(m.text);
        setActiveQ(m.text === null ? null : typeof m.index === "number" ? m.index : null);
      }
      else if (m.kind === "session_started" || m.kind === "session_ended") pollState();
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, pollState]);

  // ---- lokal kamera: tahlil va o'z-o'zini ko'rish uchun bitta <video> ----
  const camPub = localParticipant.getTrackPublication(Track.Source.Camera);
  const micPub = localParticipant.getTrackPublication(Track.Source.Microphone);
  const camTrack = camPub?.track as LocalTrack | undefined;
  const micTrack = micPub?.track as LocalTrack | undefined;

  useEffect(() => {
    const v = videoRef.current;
    const mst = camTrack?.mediaStreamTrack;
    if (!v || !mst) return;
    v.srcObject = new MediaStream([mst]);
    v.play().catch(() => {});
  }, [camTrack, camTrack?.mediaStreamTrack]);

  // ---- track sog'lig'i ----
  useEffect(() => {
    const watch = (tr: LocalTrack | undefined, setOk: (v: boolean) => void) => {
      const mst = tr?.mediaStreamTrack;
      if (!mst) return () => {};
      const bad = () => setOk(false);
      const good = () => setOk(mst.readyState === "live" && !mst.muted);
      setOk(mst.readyState === "live");
      mst.addEventListener("ended", bad);
      mst.addEventListener("mute", bad);
      mst.addEventListener("unmute", good);
      return () => {
        mst.removeEventListener("ended", bad);
        mst.removeEventListener("mute", bad);
        mst.removeEventListener("unmute", good);
      };
    };
    const a = watch(camTrack, setCamOk);
    const b = watch(micTrack, setMicOk);
    return () => {
      a();
      b();
    };
  }, [camTrack, micTrack, camTrack?.mediaStreamTrack, micTrack?.mediaStreamTrack]);

  useEffect(() => {
    const onUnpub = (pub: { source: Track.Source }) => {
      if (pub.source === Track.Source.Camera) setCamOk(false);
      if (pub.source === Track.Source.Microphone) setMicOk(false);
    };
    const onPub = (pub: { source: Track.Source }) => {
      if (pub.source === Track.Source.Camera) setCamOk(true);
      if (pub.source === Track.Source.Microphone) setMicOk(true);
    };
    room.on(RoomEvent.LocalTrackUnpublished, onUnpub);
    room.on(RoomEvent.LocalTrackPublished, onPub);
    return () => {
      room.off(RoomEvent.LocalTrackUnpublished, onUnpub);
      room.off(RoomEvent.LocalTrackPublished, onPub);
    };
  }, [room]);

  const reconnectCamera = async () => {
    try {
      const tr = localParticipant.getTrackPublication(Track.Source.Camera)?.track;
      if (tr && "restartTrack" in tr) await (tr as unknown as { restartTrack: () => Promise<void> }).restartTrack();
      else await localParticipant.setCameraEnabled(true, { deviceId: loadMediaDevices().camera });
      setCamOk(true);
    } catch {
      await localParticipant.setCameraEnabled(true).catch(() => {});
    }
  };
  const reconnectMic = async () => {
    try {
      const tr = localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (tr && "restartTrack" in tr) await (tr as unknown as { restartTrack: () => Promise<void> }).restartTrack();
      else await localParticipant.setMicrophoneEnabled(true, { deviceId: loadMediaDevices().mic });
      setMicOk(true);
    } catch {
      await localParticipant.setMicrophoneEnabled(true).catch(() => {});
    }
  };

  // ---- nazorat dvigateli (faqat suhbat paytida) ----
  useEffect(() => {
    if (phase !== "exam" || engineRef.current || !videoRef.current) return;
    const reporter = new EventReporter(session.id, () => room, () => videoRef.current);
    const engine = new ProctorEngine(videoRef.current, cfg.thresholds, cfg.calibration || defaultCalibration(), serverNow, {
      onStart: (ev) => reporter.onStart(ev),
      onEnd: (ev) => reporter.onEnd(ev),
      onInstant: (ev) => reporter.onInstant(ev),
    });
    engine.debug = debug;
    engineRef.current = engine;
    reporterRef.current = reporter;
    const unsub = engine.subscribe(setSnap);
    engine.init().then(() => engine.start());
    reporter.start();
    // dvigatel yaratilishidan oldin uzilgan track'lar
    if (!camOkRef.current) engine.external("camera_off", true);
    if (!micOkRef.current) engine.external("mic_off", true);
    return () => {
      unsub();
    };
  }, [phase, cfg, session.id, room, debug]);

  // tugaganda
  useEffect(() => {
    if (phase !== "ended") return;
    const e = engineRef.current;
    if (e) {
      e.closeAll();
      e.stop();
    }
    reporterRef.current?.flush().finally(() => reporterRef.current?.stop());
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setTimeout(() => room.disconnect(), 1500);
  }, [phase, room]);

  // unmount
  useEffect(() => {
    return () => {
      engineRef.current?.stop();
      reporterRef.current?.flush();
      reporterRef.current?.stop();
    };
  }, []);

  // ---- brauzer hodisalari ----
  useEffect(() => {
    const ext = (type: EventType, active: boolean) => engineRef.current?.external(type, active);
    const onVis = () => ext("tab_hidden", document.visibilityState === "hidden");
    const onBlur = () => {
      if (document.visibilityState !== "hidden") ext("window_blur", true);
    };
    const onFocus = () => ext("window_blur", false);
    const onFs = () => {
      const fs = !!document.fullscreenElement;
      setIsFs(fs);
      if (fs) everFs.current = true;
      if (everFs.current) ext("fullscreen_exit", !fs);
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("fullscreenchange", onFs);
    setIsFs(!!document.fullscreenElement);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("fullscreenchange", onFs);
    };
  }, []);

  const camOkRef = useRef(camOk);
  const micOkRef = useRef(micOk);
  camOkRef.current = camOk;
  micOkRef.current = micOk;
  useEffect(() => {
    if (phase === "exam") engineRef.current?.external("camera_off", !camOk);
  }, [camOk, phase]);
  useEffect(() => {
    if (phase === "exam") engineRef.current?.external("mic_off", !micOk);
  }, [micOk, phase]);

  // ---- o'qituvchiga holat (har 2 s) ----
  useEffect(() => {
    const iv = setInterval(() => {
      const s = engineRef.current?.snapshot();
      publish(room, TOPIC_PROCTOR, {
        kind: "status",
        level: s?.level ?? "ok",
        gaze: s?.gaze.dir ?? "none",
        faces: s?.gaze.faceCount ?? 0,
        fullscreen: !!document.fullscreenElement,
        camera: camOk,
        mic: micOk,
      }, false);
    }, 2000);
    return () => clearInterval(iv);
  }, [room, camOk, micOk]);

  // ---- banner ----
  const alertType = snap?.alerts[0];
  const bannerText = alertType ? BANNER_TEXT[alertType] : undefined;
  const bannerTone = alertType && DEFAULT_SEVERITY[alertType] === "critical" ? "red" : "yellow";
  useEffect(() => {
    const key = alertType || "";
    if (key && key !== lastAlertRef.current && cfg.thresholds.sound_alert) beep();
    lastAlertRef.current = key;
  }, [alertType, cfg.thresholds.sound_alert]);

  // ---- o'qituvchisiz rejim: suhbatni (yozuvni) boshlash ----
  // Odatda server webhook orqali o'zi boshlaydi; boshlay olmasa (egress band, chala urinish va h.k.)
  // sahifa o'zi qayta-qayta urinadi, xato bo'lsa sababini va "Qayta urinish" tugmasini ko'rsatadi.
  const [tlErr, setTlErr] = useState<string | null>(null);
  const tlBusy = useRef(false);
  const tlFails = useRef(0);
  const tlStart = useCallback(async () => {
    if (tlBusy.current) return;
    tlBusy.current = true;
    try {
      const r = await api<{ status: string; recording_started_at: string | null }>(`/sessions/${session.id}/start-teacherless`, { method: "POST", noRedirect: true });
      tlFails.current = 0;
      setTlErr(null);
      setState((s) => ({ ...s, status: r.status, recording_started_at: r.recording_started_at }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      tlFails.current += 1;
      // "boshlanmoqda" — normal holat; kamera hali ulanmagan bo'lsa ham bir oz kutamiz
      if (code === "starting" || (code === "student_camera_missing" && tlFails.current < 4)) setTlErr(null);
      else setTlErr(errMsg(e));
    } finally {
      tlBusy.current = false;
    }
  }, [session.id]);
  const camPublished = !!camPub;
  useEffect(() => {
    if (!session.teacherless || phase !== "waiting" || conn !== ConnectionState.Connected || !camPublished) return;
    const first = setTimeout(tlStart, 2500);
    const iv = setInterval(tlStart, 6000);
    return () => {
      clearTimeout(first);
      clearInterval(iv);
    };
  }, [session.teacherless, phase, conn, camPublished, tlStart]);

  const level = snap?.level ?? "ok";
  const finishTeacherless = async () => {
    if (finishing || !confirm(t.room.finishTeacherlessConfirm)) return;
    setFinishing(true);
    try { await api(`/sessions/${session.id}/finish-teacherless`, { method: "POST" }); await room.disconnect(); pollState(); }
    catch (e) { alert(errMsg(e)); setFinishing(false); }
  };
  const elapsed = state.recording_started_at ? fmtOffset(now - new Date(state.recording_started_at).getTime()) : "00:00";
  const teacherlessRemaining = session.teacherless && state.recording_started_at
    ? Math.max(0, session.duration_min * 60000 - (now - new Date(state.recording_started_at).getTime())) : null;
  const teacherTrack = teacherTracks[0];

  // Suhbat boshlanganda birinchi savol avtomatik boshlanadi (hali hech biri belgilanmagan bo'lsa)
  useEffect(() => {
    if (phase !== "exam" || !hasQ || autoQ.current || state.current_question !== null) return;
    autoQ.current = true;
    void startQuestion(0, true);
  }, [phase, hasQ, state.current_question, startQuestion]);
  const nextBar = phase === "exam" && hasQ && activeQ !== null ? (
    <NextQuestionBar
      active={activeQ}
      total={ticketQs.length}
      busy={qBusy}
      cooldown={now - lastQStart.current < 3000}
      teacherless={session.teacherless}
      onNext={() => startQuestion(activeQ + 1)}
    />
  ) : null;

  useEffect(() => {
    if (!session.teacherless || phase !== "exam" || teacherlessRemaining === null || teacherlessRemaining > 0 || finishing) return;
    void finishTeacherless();
  }, [session.teacherless, phase, teacherlessRemaining, finishing]);

  if (phase === "ended") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <Card className="max-w-md p-10 text-center">
          <div className="mb-6 flex justify-center"><Logo compact /></div>
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-brand-500 text-white">{Icon.check("h-8 w-8")}</div>
          <h1 className="mb-6 text-2xl font-extrabold text-ink">{t.room.ended}</h1>
          <Link href="/student"><Button>{t.room.backToList}</Button></Link>
        </Card>
      </div>
    );
  }

  return (
    <div className={clsx("relative min-h-screen", phase === "exam" ? "bg-slate-950" : "bg-slate-50")}>
      {phase === "waiting" && <StudentStepper current={4} />}

      {/* Asosiy oyna: o'qituvchi */}
      {phase === "exam" && (
        <div className={clsx("fixed inset-0", hasQ && "lg:right-[400px]")}>
          {session.teacherless ? (
            <TeacherlessStage name={session.teacher.full_name} />
          ) : teacherTrack ? (
            <VideoTrack trackRef={teacherTrack} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-4 text-slate-300">
              <div className="flex h-28 w-28 items-center justify-center rounded-full bg-slate-800 text-4xl font-bold">
                {session.teacher.full_name.split(" ").map((p) => p[0]).slice(0, 2).join("")}
              </div>
              <div>{teacherOnline ? t.room.teacherVideoOff : t.room.connecting}</div>
            </div>
          )}
        </div>
      )}

      {phase === "exam" && <RecordingPill elapsed={elapsed} />}
      {phase === "exam" && session.teacherless && (
        <div className="fixed right-3 top-3 z-40 flex items-center gap-2 rounded-2xl bg-white/95 px-3 py-2 shadow-lg ring-1 ring-brand-200 backdrop-blur sm:right-5 sm:top-5">
          <span className="hidden text-xs font-bold text-brand-700 sm:inline">{t.room.teacherlessTitle}</span>
          <span className="font-mono text-sm font-bold text-ink">{teacherlessRemaining === null ? "--:--" : fmtOffset(teacherlessRemaining)}</span>
          <Button size="sm" variant="danger" loading={finishing} onClick={finishTeacherless}>{t.room.finishTeacherless}</Button>
        </div>
      )}
      {phase === "exam" && level !== "ok" && (
        <div className={clsx("fixed right-4 top-4 z-30 flex items-center gap-2 rounded-full px-5 py-2.5 font-semibold shadow-lg ring-2", hasQ && "lg:right-[420px]", level === "critical" ? "bg-red-600 text-white ring-red-300" : "bg-amber-900/90 text-white ring-amber-400")}>
          <span className="text-amber-300">{Icon.warn()}</span> {t.room.warning}
        </div>
      )}
      {phase === "exam" && bannerText && <TopBanner text={bannerText} tone={bannerTone} />}
      {phase === "exam" && !bannerText && teacherMsg && <TopBanner text={teacherMsg} tone="blue" />}
      {conn === ConnectionState.Reconnecting && <TopBanner text={t.room.reconnecting} tone="red" />}

      {question && phase === "exam" && !hasQ && (
        <div className="fixed left-1/2 top-24 z-30 w-[min(720px,90vw)] -translate-x-1/2 rounded-2xl bg-white/95 p-6 shadow-2xl">
          <div className="mb-1 text-xs font-bold uppercase tracking-wider text-brand-600">{t.room.question}</div>
          <div className="text-xl font-semibold leading-snug text-ink">{question}</div>
        </div>
      )}

      {/* Bilet savollari — kompyuter: o'ng panel */}
      {phase === "exam" && hasQ && (
        <aside className="fixed inset-y-0 right-0 z-20 hidden w-[400px] flex-col border-l border-slate-200 bg-white pb-[318px] lg:flex">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-5">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-brand-600">{t.room.questions}</div>
              <div className="mt-0.5 text-sm text-ink-muted">{session.subject}</div>
            </div>
            <span className="shrink-0 whitespace-nowrap rounded-full bg-brand-600 px-3.5 py-1.5 text-sm font-extrabold text-white">{ticketLabel}</span>
          </div>
          {nextBar && <div className="border-b border-slate-100 px-5 py-4">{nextBar}</div>}
          {/* pastki qism (o'z videosi + ko'rsatkichlar) uchun joy aside padding'ida — ro'yxat ular ostiga kirmaydi */}
          <ol className="flex-1 space-y-3 overflow-y-auto px-5 py-5">
            {ticketQs.map((q, i) => (
              <QuestionItem key={i} n={i + 1} text={q} active={activeQ === i} done={activeQ !== null && i < activeQ} />
            ))}
          </ol>
        </aside>
      )}

      {/* Bilet savollari — telefon: pastki panel */}
      {phase === "exam" && hasQ && (
        <div className="fixed inset-x-0 bottom-0 z-30 rounded-t-3xl bg-white shadow-[0_-10px_40px_-10px_rgba(0,0,0,0.35)] lg:hidden">
          <button type="button" onClick={() => setSheetOpen((v) => !v)} className="flex w-full items-start gap-3 px-4 pb-3 pt-2 text-left">
            <span className="mx-auto mb-1 block h-1.5 w-10 rounded-full bg-slate-200" aria-hidden />
          </button>
          <div className="-mt-2 px-4 pb-4">
            <button type="button" onClick={() => setSheetOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 text-left">
              <span className="text-xs font-bold uppercase tracking-wider text-brand-600">
                {activeQ !== null ? `${t.room.current} · ${activeQ + 1}/${ticketQs.length}` : t.room.questions}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-extrabold text-white">{ticketLabel}</span>
                <span className={clsx("grid h-7 w-7 place-items-center rounded-full bg-slate-100 text-ink-soft transition", sheetOpen && "rotate-180")}>
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 15l6-6 6 6" /></svg>
                </span>
              </span>
            </button>
            {sheetOpen ? (
              <ol className="mt-3 max-h-[55vh] space-y-2.5 overflow-y-auto pb-1">
                {ticketQs.map((q, i) => (
                  <QuestionItem key={i} n={i + 1} text={q} active={activeQ === i} done={activeQ !== null && i < activeQ} compact />
                ))}
              </ol>
            ) : (
              <button type="button" onClick={() => setSheetOpen(true)} className="mt-2 block w-full text-left">
                <span className="line-clamp-3 text-[15px] font-semibold leading-snug text-ink">
                  {activeQ !== null ? `${activeQ + 1}. ${ticketQs[activeQ]}` : `1. ${ticketQs[0]}`}
                </span>
                <span className="mt-1 block text-xs font-semibold text-brand-600">{t.room.showAll} ({ticketQs.length})</span>
              </button>
            )}
            {nextBar && <div className="mt-3">{nextBar}</div>}
          </div>
        </div>
      )}

      {/* O'z videosi (va tahlil manbai) */}
      <div
        className={clsx(
          "overflow-hidden bg-slate-900 transition-all",
          phase === "exam"
            ? clsx(
                "fixed z-20 rounded-2xl border-4 shadow-2xl",
                // telefon: kichik oyna o'ng yuqorida; kompyuter: pastki o'ng burchak (bilet bo'lsa — panel ichida)
                // ogohlantirish banneri (yuqorida) bilan to'qnashmasin
                "right-3 top-[112px] aspect-[3/4] w-28 sm:aspect-video sm:w-56",
                hasQ ? "lg:bottom-[104px] lg:right-[30px] lg:top-auto lg:w-[340px]" : "lg:bottom-5 lg:right-5 lg:top-auto lg:w-[340px]",
                level === "critical" ? "border-red-500" : level === "warn" ? "border-amber-400" : "border-emerald-400/70",
              )
            : "relative mx-auto mt-6 aspect-video w-[min(720px,92vw)] rounded-3xl shadow-card sm:mt-8",
        )}
      >
        <video ref={videoRef} muted playsInline autoPlay className="mirror h-full w-full object-cover" />
        {debug && <DebugOverlay frame={snap?.frame ?? null} snap={snap} cal={cfg.calibration} />}
        {!camOk && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/90 text-white">
            <span className="text-red-400">{Icon.cam("h-8 w-8")}</span>
            <span className="font-semibold">{t.room.cameraLost}</span>
            <Button size="sm" variant="danger" onClick={reconnectCamera}>{t.room.reconnectCamera}</Button>
          </div>
        )}
      </div>

      {/* Mikrofon / kamera ko'rsatkichlari (o'chirib bo'lmaydi) */}
      <div
        className={clsx(
          "z-20 flex items-center gap-3 sm:gap-4",
          phase === "exam"
            ? clsx(
                "fixed rounded-full bg-slate-900/70 px-3 py-2 backdrop-blur sm:px-5 sm:py-3",
                // bilet bo'lsa telefonda pastki panel bilan to'qnashmasin — chap yuqorida
                hasQ
                  ? "left-3 top-[112px] lg:bottom-5 lg:left-auto lg:right-[200px] lg:top-auto lg:translate-x-1/2"
                  : "bottom-6 left-1/2 -translate-x-1/2",
              )
            : "mx-auto mt-5 w-fit",
        )}
      >
        <Indicator ok={micOk} icon={Icon.mic("h-6 w-6")} label={micOk ? t.live.micOn : t.room.micLost} />
        <Indicator ok={camOk} icon={Icon.cam("h-6 w-6")} label={camOk ? t.live.camOn : t.room.cameraLost} />
        {!micOk && <Button size="sm" variant="danger" onClick={reconnectMic}>{t.room.reconnectMic}</Button>}
        {!camOk && <Button size="sm" variant="danger" onClick={reconnectCamera}>{t.room.reconnectCamera}</Button>}
      </div>

      {phase === "waiting" && (
        <div className="mx-auto mt-8 max-w-xl px-4 pb-12 text-center">
          <div className="mb-2 flex items-center justify-center gap-3">
            {conn !== ConnectionState.Connected ? <Spinner className="h-5 w-5 text-brand-600" /> : <span className={clsx("h-3 w-3 rounded-full", teacherOnline || session.teacherless ? "bg-emerald-500" : "animate-pulse2 bg-amber-400")} />}
            <h1 className="text-2xl font-extrabold text-ink">{conn !== ConnectionState.Connected ? t.room.connecting : session.teacherless ? t.room.teacherlessTitle : teacherOnline ? t.room.teacherOnline : t.room.waitingTitle}</h1>
          </div>
          <p className="text-ink-soft">{session.teacherless ? t.room.teacherlessWaiting : t.room.waitingText}</p>
          <p className="mt-2 text-sm text-ink-muted">{session.subject} · {session.teacher.full_name}</p>
          {session.teacherless && conn === ConnectionState.Connected && (
            tlErr ? (
              <div className="mt-5 space-y-3">
                <ErrorBox>{tlErr}</ErrorBox>
                <Button onClick={() => void tlStart()}>{t.room.teacherlessRetry}</Button>
              </div>
            ) : (
              <div className="mt-5 inline-flex items-center gap-2.5 rounded-xl bg-brand-50 px-4 py-2.5 text-sm font-semibold text-brand-700">
                <Spinner className="h-4 w-4" />
                {t.room.teacherlessStarting}
              </div>
            )
          )}
          {hasQ && (
            <div className="mt-6 rounded-3xl border border-brand-200 bg-white p-5 text-left shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-bold uppercase tracking-wider text-brand-700">{t.room.yourTicket}</span>
                <span className="rounded-full bg-brand-600 px-3 py-1 text-sm font-extrabold text-white">{ticketLabel}</span>
              </div>
              <ol className="mt-4 space-y-2.5">
                {ticketQs.map((q, i) => (
                  <QuestionItem key={i} n={i + 1} text={q} active={false} compact />
                ))}
              </ol>
            </div>
          )}
        </div>
      )}

      {/* Fullscreen talabi */}
      {phase === "exam" && !isFs && fullscreenSupported() && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <Card className="max-w-md p-8 text-center">
            <h2 className="mb-2 text-2xl font-extrabold text-ink">{everFs.current ? t.banner.fullscreen_exit : t.room.startedTitle}</h2>
            <p className="mb-6 text-ink-soft">{t.room.startedText}</p>
            <Button size="lg" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}>{t.room.enterFullscreen}</Button>
          </Card>
        </div>
      )}
    </div>
  );
}

/** iPhone Safari va ba'zi mobil brauzerlarda to'liq ekran API yo'q — u holda talab qilinmaydi. */
function fullscreenSupported(): boolean {
  return typeof document !== "undefined" && !!document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === "function";
}

function QuestionItem({ n, text, active, done, compact }: { n: number; text: string; active: boolean; done?: boolean; compact?: boolean }) {
  return (
    <li
      className={clsx(
        "flex gap-3 rounded-2xl border transition-colors",
        compact ? "p-3" : "p-4",
        active ? "border-brand-400 bg-brand-50 ring-2 ring-brand-200" : done ? "border-slate-200 bg-slate-50 opacity-70" : "border-slate-200 bg-white",
      )}
    >
      <span
        className={clsx(
          "grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold",
          active ? "bg-brand-600 text-white" : done ? "bg-emerald-500 text-white" : "bg-slate-100 text-ink-soft",
        )}
      >
        {done ? "✓" : n}
      </span>
      <span className="min-w-0">
        {active && <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-brand-600">{t.room.current}</span>}
        {done && <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-emerald-600">{t.room.answered}</span>}
        <span className={clsx("block leading-relaxed text-ink", compact ? "text-[14px]" : "text-[15px]", active && "font-semibold")}>{text}</span>
      </span>
    </li>
  );
}

function NextQuestionBar({ active, total, busy, cooldown, teacherless, onNext }: {
  active: number; total: number; busy: boolean; cooldown: boolean; teacherless: boolean; onNext: () => void;
}) {
  const last = active >= total - 1;
  return (
    <div className="rounded-2xl border border-brand-200 bg-brand-50/70 p-3">
      <div className="flex items-center gap-2 text-[13px] font-bold text-brand-800">
        <span className="h-2.5 w-2.5 animate-pulse2 rounded-full bg-red-500" />
        {t.room.nowAnswering(active + 1, total)}
      </div>
      {last ? (
        <p className="mt-1.5 text-[13px] leading-snug text-ink-soft">{teacherless ? t.room.lastQuestionTl : t.room.lastQuestion}</p>
      ) : (
        <Button className="mt-2.5 w-full whitespace-normal py-2.5 text-left leading-snug" loading={busy} disabled={cooldown} onClick={onNext}>
          ✓ {t.room.doneNext(active + 1, active + 2)}
        </Button>
      )}
    </div>
  );
}

/** O'qituvchisiz rejim: o'qituvchi "online", ostida o'quvchiga qisqa tushuntirish. */
function TeacherlessStage({ name }: { name: string }) {
  const initials = name.split(" ").map((p) => p[0]).slice(0, 2).join("");
  return (
    <div className="flex h-full w-full flex-col items-center justify-start gap-4 overflow-y-auto px-4 pb-56 pt-28 text-slate-200 lg:justify-center lg:pb-10 lg:pt-10">
      <div className="relative">
        <div className="flex h-24 w-24 items-center justify-center rounded-full bg-slate-800 text-3xl font-bold sm:h-28 sm:w-28 sm:text-4xl">{initials}</div>
        <span className="absolute bottom-1.5 right-1.5 h-5 w-5 rounded-full bg-emerald-500 ring-4 ring-slate-950" />
      </div>
      <div className="text-center">
        <div className="text-lg font-bold text-white">{name}</div>
        <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-bold text-emerald-300 ring-1 ring-emerald-400/30">
          <span className="h-2 w-2 rounded-full bg-emerald-400" /> {t.room.online}
        </span>
      </div>
      <div className="w-full max-w-md rounded-2xl bg-white/[0.06] p-4 ring-1 ring-white/10 sm:p-5">
        <div className="mb-2.5 flex items-center gap-2 text-sm font-bold text-amber-300">🤖 {t.room.teacherlessNoticeTitle}</div>
        <ul className="space-y-1.5 text-[13px] leading-snug text-slate-300 sm:text-sm">
          {t.room.teacherlessNotice.map((x, i) => (
            <li key={i} className="flex gap-2"><span className="text-emerald-400">•</span><span>{x}</span></li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Indicator({ ok, icon, label }: { ok: boolean; icon: React.ReactNode; label: string }) {
  return (
    <span
      title={label}
      className={clsx("flex h-11 w-11 items-center justify-center rounded-full ring-2 sm:h-14 sm:w-14", ok ? "bg-slate-700/80 text-white ring-white/10" : "bg-red-600 text-white ring-red-300")}
    >
      {icon}
    </span>
  );
}

export default function StudentRoomPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <RoomInner />
    </Suspense>
  );
}
