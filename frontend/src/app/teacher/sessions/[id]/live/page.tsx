"use client";

import { LiveKitRoom, RoomAudioRenderer, VideoTrack, useConnectionState, useLocalParticipant, useRemoteParticipants, useRoomContext, useTracks } from "@livekit/components-react";
import clsx from "clsx";
import { ConnectionState, RoomEvent, Track, VideoPresets } from "livekit-client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { EventFeed, ScoreGauge, type FeedItem } from "@/components/exam/EventFeed";
import { Badge, Button, Card, CardHeader, ErrorBox, Icon, Input, Logo, PageLoader, Select, StatusBadge, Textarea, confirmAsk, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useAuth, useRequireRole } from "@/lib/auth";
import { deviceId } from "@/lib/device";
import { AUDIO_CAPTURE, TOPIC_PROCTOR, TOPIC_TEACHER, decode, publish, roomOptions, type ProctorMsg } from "@/lib/live";
import { fmtOffset, serverNow, syncTime } from "@/lib/time";
import type { EventRow, ExamSession, LiveKitToken, Question, ReviewData, Ticket } from "@/lib/types";

export default function TeacherLivePage() {
  const { id } = useParams<{ id: string }>();
  const { ready } = useRequireRole(["teacher", "admin"]);
  const { user } = useAuth();
  // o'quvchi biletni tanlashi bilan o'qituvchida ham ko'rinsin
  const { data: session, mutate } = useSWR<ExamSession>(ready ? `/sessions/${id}` : null, fetcher, { refreshInterval: 8000 });
  const [tok, setTok] = useState<LiveKitToken | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!ready) return;
    syncTime();
    api<LiveKitToken>(`/sessions/${id}/token`, { body: { device_id: deviceId() } })
      .then(setTok)
      .catch((e) => setErr(errMsg(e)));
  }, [ready, id]);

  if (!ready || !session) return <PageLoader />;
  if (err)
    return (
      <div className="mx-auto max-w-lg p-10">
        <ErrorBox>{err}</ErrorBox>
        <Link href="/teacher" className="mt-4 inline-block"><Button variant="secondary">{t.app.back}</Button></Link>
      </div>
    );
  if (!tok) return <PageLoader />;
  const observer = user?.role === "admin" && session.teacher.id !== user.id;
  return (
    <LiveKitRoom
      serverUrl={tok.ws_url}
      token={tok.token}
      connect
      video={observer ? false : { resolution: VideoPresets.h720.resolution }}
      audio={observer ? false : AUDIO_CAPTURE}
      options={roomOptions()}
    >
      <RoomAudioRenderer />
      <LiveInner session={session} refresh={() => mutate()} observer={observer} />
    </LiveKitRoom>
  );
}

interface StudentStatus {
  level: "ok" | "warn" | "critical";
  gaze: string;
  faces: number;
  fullscreen: boolean;
  camera: boolean;
  mic: boolean;
  at: number;
}

function rowToFeed(e: EventRow): FeedItem {
  return {
    id: e.client_event_id,
    type: e.type,
    severity: e.severity,
    direction: e.direction,
    startedAt: new Date(e.started_at).getTime(),
    endedAt: e.ended_at ? new Date(e.ended_at).getTime() : null,
    thumb: e.screenshot_url,
    source: e.source,
    text: e.type === "teacher_warning" ? `${t.events.teacher_warning}: ${(e.metadata as { text?: string })?.text ?? ""}` : undefined,
  };
}

function LiveInner({ session, refresh, observer }: { session: ExamSession; refresh: () => void; observer: boolean }) {
  const room = useRoomContext();
  const router = useRouter();
  const toast = useToast();
  const conn = useConnectionState();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const remotes = useRemoteParticipants();
  const studentIdentity = `student-${session.student.id}`;
  const studentOnline = remotes.some((p) => p.identity === studentIdentity);
  const camTracks = useTracks([Track.Source.Camera], { onlySubscribed: false });
  const studentTrack = camTracks.find((tr) => tr.participant.identity === studentIdentity && tr.publication);
  const selfTrack = camTracks.find((tr) => tr.participant.identity === localParticipant.identity && tr.publication);

  const [status, setStatus] = useState(session.status);
  const [recAt, setRecAt] = useState<string | null>(session.recording_started_at);
  const [feed, setFeed] = useState<Record<string, FeedItem>>({});
  const [score, setScore] = useState(session.suspicion_score ?? 0);
  const [st, setSt] = useState<StudentStatus | null>(null);
  const [now, setNow] = useState(serverNow());
  const [busy, setBusy] = useState(false);

  const { data: questions, mutate: mutateQuestions } = useSWR<Question[]>(`/sessions/${session.id}/questions`, fetcher, { refreshInterval: 8000 });
  const { data: tickets } = useSWR<Ticket[]>(`/sessions/${session.id}/tickets`, fetcher);
  const ticketKey = session.ticket?.id;
  useEffect(() => {
    mutateQuestions();
  }, [ticketKey, mutateQuestions]);
  const changeTicket = async (ticketId: string) => {
    if (!ticketId || ticketId === session.ticket?.id) return;
    try {
      await api(`/sessions/${session.id}/ticket`, { body: { ticket_id: ticketId } });
      refresh();
      mutateQuestions();
      setAsked({});
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };
  const [asked, setAsked] = useState<Record<string, number>>({});
  const questionsRef = useRef<Question[] | undefined>(undefined);
  questionsRef.current = questions;
  const [shownQ, setShownQ] = useState<string | null>(null);
  const [notes, setNotes] = useState<string>("");
  const [notesState, setNotesState] = useState<"idle" | "saving" | "saved">("idle");
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bmOpen, setBmOpen] = useState(false);
  const [bmNote, setBmNote] = useState("");
  const [warnText, setWarnText] = useState<string>(t.live.presets[0]);

  // dastlabki ma'lumotlar (sahifa qayta yuklansa ham)
  useEffect(() => {
    api<ReviewData>(`/sessions/${session.id}/review`).then((r) => {
      setNotes(r.teacher_notes || "");
      setFeed(Object.fromEntries(r.events.map((e) => [e.client_event_id, rowToFeed(e)])));
      const a: Record<string, number> = {};
      for (const m of r.markers) if (m.kind === "question" && m.question_id) a[m.question_id] = new Date(m.at).getTime();
      setAsked(a);
      if (r.session.suspicion_score !== null) setScore(r.session.suspicion_score);
    }).catch(() => {});
  }, [session.id]);

  useEffect(() => {
    const iv = setInterval(() => setNow(serverNow()), 500);
    return () => clearInterval(iv);
  }, []);

  // holat so'rovi
  useEffect(() => {
    const iv = setInterval(async () => {
      try {
        const s = await api<{ status: ExamSession["status"]; recording_started_at: string | null; suspicion_score: number | null }>(`/sessions/${session.id}/state`, { noRedirect: true });
        setStatus(s.status);
        setRecAt(s.recording_started_at);
        if (s.suspicion_score !== null) setScore(s.suspicion_score);
      } catch {
        /* */
      }
    }, 4000);
    return () => clearInterval(iv);
  }, [session.id]);

  // o'quvchidan data channel
  useEffect(() => {
    const onData = (payload: Uint8Array, p?: { identity: string }, _k?: unknown, topic?: string) => {
      if (topic !== TOPIC_PROCTOR || p?.identity !== studentIdentity) return;
      const m = decode<ProctorMsg>(payload);
      if (!m) return;
      if (m.kind === "status") setSt({ level: m.level, gaze: m.gaze, faces: m.faces, fullscreen: m.fullscreen, camera: m.camera, mic: m.mic, at: Date.now() });
      else if (m.kind === "score") setScore(m.value);
      else if (m.kind === "question_started") {
        // o'quvchi o'zi keyingi savolni boshladi — ro'yxatda belgilanadi
        const q = questionsRef.current?.find((x) => x.order === m.index);
        if (q) setAsked((a) => (a[q.id] ? a : { ...a, [q.id]: serverNow() }));
      }
      else if (m.kind === "event_start" || m.kind === "event_instant") {
        const ev = m.ev;
        setFeed((f) => ({ ...f, [ev.id]: { id: ev.id, type: ev.type, severity: ev.severity, direction: ev.direction, startedAt: ev.startedAt, endedAt: ev.endedAt ?? null, thumb: m.thumb } }));
      } else if (m.kind === "event_end") {
        const ev = m.ev;
        setFeed((f) => ({ ...f, [ev.id]: { ...(f[ev.id] || { id: ev.id, type: ev.type, direction: ev.direction, startedAt: ev.startedAt }), severity: ev.severity, endedAt: ev.endedAt ?? Date.now() } }));
      }
    };
    room.on(RoomEvent.DataReceived, onData as never);
    return () => {
      room.off(RoomEvent.DataReceived, onData as never);
    };
  }, [room, studentIdentity]);

  const items = useMemo(() => Object.values(feed).sort((a, b) => b.startedAt - a.startedAt), [feed]);
  const stale = !st || Date.now() - st.at > 7000;
  const level = !studentOnline ? "offline" : stale ? "unknown" : st!.level;
  const frame =
    level === "critical" ? "ring-red-500" : level === "warn" ? "ring-amber-400" : level === "ok" ? "ring-emerald-500" : "ring-slate-300";

  const start = async () => {
    setBusy(true);
    try {
      const s = await api<ExamSession>(`/sessions/${session.id}/start`, { method: "POST" });
      setStatus(s.status);
      setRecAt(s.recording_started_at);
      publish(room, TOPIC_TEACHER, { kind: "session_started" });
      refresh();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const end = async () => {
    if (!confirmAsk(t.live.endConfirm)) return;
    setBusy(true);
    try {
      await saveNotes(notes);
      await api(`/sessions/${session.id}/end`, { method: "POST" });
      publish(room, TOPIC_TEACHER, { kind: "session_ended" });
      setTimeout(() => {
        room.disconnect();
        router.push(`/teacher/sessions/${session.id}/review`);
      }, 800);
    } catch (e) {
      toast(errMsg(e), "err");
      setBusy(false);
    }
  };

  const saveNotes = useCallback(
    async (text: string) => {
      setNotesState("saving");
      try {
        await api(`/sessions/${session.id}/notes`, { method: "PUT", body: { text } });
        setNotesState("saved");
      } catch {
        setNotesState("idle");
      }
    },
    [session.id],
  );

  const onNotes = (v: string) => {
    setNotes(v);
    if (notesTimer.current) clearTimeout(notesTimer.current);
    notesTimer.current = setTimeout(() => saveNotes(v), 1200);
  };

  const markQuestion = async (q: Question) => {
    try {
      await api(`/sessions/${session.id}/markers`, { body: { kind: "question", question_id: q.id } });
      setAsked((a) => ({ ...a, [q.id]: serverNow() }));
      // o'quvchi ekranida shu savol ajralib turadi
      if (session.ticket) {
        publish(room, TOPIC_TEACHER, { kind: "question", text: q.text, index: q.order });
        setShownQ(q.id);
      }
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const showQuestion = (q: Question | null) => {
    publish(room, TOPIC_TEACHER, { kind: "question", text: q ? q.text : null, index: q?.order });
    setShownQ(q?.id ?? null);
  };

  const bookmark = async () => {
    try {
      await api(`/sessions/${session.id}/markers`, { body: { kind: "bookmark", note: bmNote || null } });
      toast(t.live.bookmarkSaved);
      setBmNote("");
      setBmOpen(false);
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const sendWarning = async () => {
    if (!warnText.trim()) return;
    publish(room, TOPIC_TEACHER, { kind: "warning", text: warnText.trim() });
    try {
      await api(`/sessions/${session.id}/teacher-warning`, { body: { text: warnText.trim() } });
    } catch {
      /* */
    }
    const id = `tw-local-${Date.now()}`;
    setFeed((f) => ({ ...f, [id]: { id, type: "teacher_warning", severity: "info", startedAt: serverNow(), endedAt: serverNow(), text: `${t.events.teacher_warning}: ${warnText.trim()}` } }));
    toast(t.live.sendWarning);
  };

  const inProgress = status === "in_progress";
  const elapsed = recAt ? fmtOffset(now - new Date(recAt).getTime()) : "00:00";

  return (
    <div className="flex min-h-screen flex-col bg-slate-100">
      {/* Yuqori panel */}
      <header className="flex flex-wrap items-center gap-4 border-b border-slate-200 bg-white px-5 py-3">
        <Link href="/teacher"><Logo compact /></Link>
        <div className="mx-2 h-8 w-px bg-slate-200" />
        <div>
          <div className="font-bold text-ink">{session.student.full_name}</div>
          <div className="text-xs text-ink-muted">{session.subject} · {session.student.group?.name || session.student.username}</div>
        </div>
        <StatusBadge status={status} />
        {observer && <Badge color="purple">{t.live.observer}</Badge>}
        {conn !== ConnectionState.Connected && <Badge color="yellow">{t.room.connecting}</Badge>}
        <div className="ml-auto flex items-center gap-3">
          {inProgress && (
            <div className="flex items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
              <span className="h-2.5 w-2.5 animate-pulse2 rounded-full bg-red-500" /> {t.live.recording} <span className="font-mono">{elapsed}</span>
            </div>
          )}
          {(status === "scheduled" || status === "waiting") && (
            <Button size="lg" loading={busy} disabled={!studentOnline} onClick={start} title={t.live.startHint}>
              ● {t.live.start}
            </Button>
          )}
          {inProgress && (
            <Button size="lg" variant="danger" loading={busy} onClick={end}>
              ■ {t.live.end}
            </Button>
          )}
          {(status === "finished" || status === "graded") && (
            <Link href={`/teacher/sessions/${session.id}/review`}><Button>{t.live.goReview}</Button></Link>
          )}
        </div>
      </header>

      <div className="grid flex-1 gap-4 p-4 xl:grid-cols-[280px_1fr_340px]">
        {/* Chap: savollar */}
        <Card className="flex max-h-[calc(100vh-110px)] flex-col overflow-hidden">
          <CardHeader
            title={t.live.questions}
            actions={
              session.ticket ? (
                <Badge color="teal" className="px-3 py-1 text-sm">
                  {session.ticket.reserve ? t.ticket.reserveN(session.ticket.number) : t.ticket.ticketN(session.ticket.number)}
                </Badge>
              ) : undefined
            }
          />
          {tickets && tickets.length > 0 && !observer && status !== "finished" && status !== "graded" && (
            <div className="border-b border-slate-100 px-3 py-2.5">
              <Select
                className="h-9 text-sm"
                value={session.ticket?.id || ""}
                onChange={(e) => {
                  if (confirmAsk(t.live.ticketChangeConfirm)) changeTicket(e.target.value);
                }}
                aria-label={t.live.ticketSelect}
              >
                <option value="">{session.ticket ? t.live.ticketSelect : t.live.ticketNotChosen}</option>
                {tickets.map((x) => (
                  <option key={x.id} value={x.id}>{x.reserve ? t.ticket.reserveN(x.number) : t.ticket.ticketN(x.number)}</option>
                ))}
              </Select>
            </div>
          )}
          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {!questions?.length && <div className="py-6 text-center text-sm text-ink-muted">{t.app.empty}</div>}
            {questions?.map((q, i) => (
              <div key={q.id} className={clsx("rounded-xl border p-3", asked[q.id] ? "border-brand-200 bg-brand-50/60" : "border-slate-200")}>
                <div className="mb-2 text-sm text-ink"><b>{i + 1}.</b> {q.text}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {asked[q.id] ? (
                    <Badge color="teal">{Icon.check("h-3 w-3")} {recAt ? fmtOffset(asked[q.id] - new Date(recAt).getTime()) : ""} {t.live.asked}</Badge>
                  ) : (
                    <Button size="sm" variant="secondary" disabled={!inProgress || observer} onClick={() => markQuestion(q)}>{t.live.ask}</Button>
                  )}
                  {session.show_questions_to_student && inProgress && !observer && (
                    shownQ === q.id ? (
                      <Button size="sm" variant="ghost" onClick={() => showQuestion(null)}>{t.live.hideFromStudent}</Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => showQuestion(q)}>{t.live.showToStudent}</Button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>

        {/* Markaz: video */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className={clsx("relative aspect-video overflow-hidden rounded-2xl bg-slate-900 ring-[6px] transition-colors", frame)}>
            {studentTrack ? (
              <VideoTrack trackRef={studentTrack} className="h-full w-full object-contain" />
            ) : (
              <div className="flex h-full items-center justify-center text-slate-400">{studentOnline ? t.room.connecting : t.live.waitingStudent}</div>
            )}
            <div className="absolute left-3 top-3 flex flex-wrap gap-2">
              <Badge color={studentOnline ? "green" : "red"}>{studentOnline ? t.live.studentOnline : t.live.studentDisconnected}</Badge>
              {st && !stale && (
                <>
                  <Badge color={st.level === "ok" ? "green" : st.level === "warn" ? "yellow" : "red"}>
                    {st.level === "ok" ? t.live.statusNormal : st.level === "warn" ? t.live.statusWarn : t.live.statusCritical}
                  </Badge>
                  <Badge>👁 {t.direction[st.gaze] || st.gaze}</Badge>
                  {!st.fullscreen && inProgress && <Badge color="yellow">{t.events.fullscreen_exit}</Badge>}
                  {!st.camera && <Badge color="red">{t.events.camera_off}</Badge>}
                  {!st.mic && <Badge color="red">{t.events.mic_off}</Badge>}
                </>
              )}
            </div>
            {selfTrack && (
              <div className="absolute bottom-3 right-3 aspect-video w-56 overflow-hidden rounded-xl border-2 border-white/80 shadow-xl">
                <VideoTrack trackRef={selfTrack} className="mirror h-full w-full object-cover" />
              </div>
            )}
          </div>

          {/* Boshqaruv */}
          <Card className="flex flex-wrap items-center gap-2 p-3">
            {!observer && (
              <>
                <Button variant={isMicrophoneEnabled ? "secondary" : "danger"} onClick={() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled)}>
                  {Icon.mic("h-4 w-4")} {t.live.micOn}
                </Button>
                <Button variant={isCameraEnabled ? "secondary" : "danger"} onClick={() => localParticipant.setCameraEnabled(!isCameraEnabled)}>
                  {Icon.cam("h-4 w-4")} {t.live.camOn}
                </Button>
                <div className="mx-1 h-7 w-px bg-slate-200" />
              </>
            )}
            <Button variant="warning" disabled={!inProgress} onClick={() => setBmOpen((x) => !x)}>
              {Icon.bookmark("h-4 w-4")} {t.live.bookmark}
            </Button>
            <div className="ml-auto flex items-center gap-2">
              <Select value={warnText} onChange={(e) => setWarnText(e.target.value)} className="h-10 w-64 py-1">
                {t.live.presets.map((p) => <option key={p}>{p}</option>)}
              </Select>
              <Button variant="secondary" disabled={!studentOnline || observer} onClick={sendWarning}>{t.live.sendWarning}</Button>
            </div>
            {bmOpen && (
              <div className="flex w-full gap-2 pt-2">
                <Input autoFocus placeholder={t.live.bookmarkNote} value={bmNote} onChange={(e) => setBmNote(e.target.value)} onKeyDown={(e) => e.key === "Enter" && bookmark()} />
                <Button onClick={bookmark}>{t.app.save}</Button>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title={t.live.notes}
              actions={<span className="text-xs text-ink-muted">{notesState === "saving" ? t.check.sending : notesState === "saved" ? t.live.notesSaved : ""}</span>}
            />
            <div className="p-3">
              <Textarea rows={4} placeholder={t.live.notesPlaceholder} value={notes} onChange={(e) => onNotes(e.target.value)} disabled={observer} />
            </div>
          </Card>
        </div>

        {/* O'ng: shubha balli + lenta */}
        <Card className="flex max-h-[calc(100vh-110px)] flex-col overflow-hidden">
          <div className="border-b border-slate-100 p-4">
            <div className="mb-2 text-sm font-semibold text-ink-soft">{t.live.score}</div>
            <ScoreGauge value={score} />
          </div>
          <CardHeader title={t.live.feed} actions={<Badge>{items.length}</Badge>} />
          <div className="flex-1 overflow-y-auto p-3">
            <EventFeed items={items} now={now} />
          </div>
        </Card>
      </div>
    </div>
  );
}
