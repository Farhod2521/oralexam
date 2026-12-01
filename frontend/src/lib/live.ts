// LiveKit data channel protokoli (o'quvchi <-> o'qituvchi).
import { AudioPresets, type AudioCaptureOptions, type Room, type RoomOptions } from "livekit-client";
import type { Level, ProctorEvent } from "@/proctoring/types";

// ---- Ovoz sifati (o'quvchi va o'qituvchi uchun bir xil) ----
// Mono 48 kHz, brauzerning exo/shovqin/gain ishlovi yoqilgan.
export const AUDIO_CAPTURE: AudioCaptureOptions = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
  sampleRate: 48000,
};

export function roomOptions(extra: Partial<RoomOptions> = {}): RoomOptions {
  return {
    adaptiveStream: true,
    dynacast: true,
    audioCaptureDefaults: AUDIO_CAPTURE,
    publishDefaults: {
      // 48 kbps Opus (standart 32 kbps) — nutq tiniqroq
      audioPreset: AudioPresets.musicHighQuality,
      // DTX o'chiq: jimlikdan keyin so'z boshlari "yutilib", xirillab eshitilmasligi uchun
      dtx: false,
      // RED: paket yo'qolganda ovoz uzilmasligi uchun zaxira
      red: true,
    },
    ...extra,
  };
}

export const TOPIC_PROCTOR = "proctor"; // o'quvchi -> o'qituvchi
export const TOPIC_TEACHER = "teacher"; // o'qituvchi -> o'quvchi

export type ProctorMsg =
  | { kind: "event_start"; ev: ProctorEvent; thumb?: string }
  | { kind: "event_end"; ev: ProctorEvent }
  | { kind: "event_instant"; ev: ProctorEvent; thumb?: string }
  | { kind: "status"; level: Level; gaze: string; faces: number; fullscreen: boolean; camera: boolean; mic: boolean }
  | { kind: "score"; value: number }
  | { kind: "question_started"; index: number };

export type TeacherMsg =
  | { kind: "warning"; text: string }
  | { kind: "question"; text: string | null; index?: number }
  | { kind: "session_started" }
  | { kind: "session_ended" };

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function publish(room: Room | undefined, topic: string, msg: ProctorMsg | TeacherMsg, reliable = true) {
  if (!room || room.state !== "connected") return;
  try {
    await room.localParticipant.publishData(enc.encode(JSON.stringify(msg)), { reliable, topic });
  } catch (e) {
    console.warn("publishData", e);
  }
}

export function decode<T>(payload: Uint8Array): T | null {
  try {
    return JSON.parse(dec.decode(payload)) as T;
  } catch {
    return null;
  }
}

export const isStudentIdentity = (id: string) => id.startsWith("student-");
export const isTeacherIdentity = (id: string) => id.startsWith("teacher-");
