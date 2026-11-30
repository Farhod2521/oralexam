export interface BBox {
  x: number; // 0..1 (kadr kengligiga nisbatan)
  y: number;
  w: number;
  h: number;
}

export interface FaceData {
  yaw: number; // gradus
  pitch: number;
  roll: number;
  irisH: number; // 0..1, rasm koordinatalarida (chapdan o'ngga)
  irisV: number; // 0..1, yuqoridan pastga
  eyeOpen: number; // ko'z ochiqligi (balandlik/kenglik)
  blink: number; // 0..1
  lookDown: number; // blendshape 0..1
  lookUp: number;
  bbox: BBox;
}

export interface FrameResult {
  ts: number;
  faceCount: number;
  face: FaceData | null;
  faces: BBox[];
  brightness: number; // 0..255
  phone?: { score: number; bbox: BBox } | null; // undefined = bu kadrda tekshirilmadi
  landmarks?: [number, number][]; // debug uchun (kichik to'plam)
  procMs: number;
}

export interface Calibration {
  version: 1;
  yaw0: number;
  pitch0: number;
  iris: { hMin: number; hMax: number; vMin: number; vMax: number; hCenter: number; vCenter: number };
  blend: { down0: number; up0: number };
  leftIsHigherIrisH: boolean; // o'quvchi chapga qaraganda irisH oshadimi
  headLeftSign: 1 | -1; // yaw ishorasi: o'quvchining chapi
  headDownSign: 1 | -1; // pitch ishorasi: past
  // backend validatsiyasi uchun umumiy diapazonlar
  h: { min: number; max: number };
  v: { min: number; max: number };
  points: { name: string; samples: number }[];
  created_at: string;
}

export interface Thresholds {
  analysis_fps: number;
  phone_fps: number;
  look_side_ms: number;
  look_down_ms: number;
  look_up_ms: number;
  no_face_ms: number;
  face_out_ms: number;
  frequent_glance_count: number;
  frequent_glance_window_s: number;
  glance_min_ms: number;
  phone_confidence: number;
  phone_consecutive: number;
  cooldown_s: number;
  banner_hide_ms: number;
  yaw_limit_deg: number;
  pitch_down_limit_deg: number;
  pitch_up_limit_deg: number;
  iris_margin_frac: number;
  iris_margin_min: number;
  blend_down_delta: number;
  blend_up_delta: number;
  min_face_width: number;
  face_center_margin: number;
  reading_pattern_enabled: boolean;
  reading_pattern_alert: boolean;
  sound_alert: boolean;
}

export type Severity = "info" | "warning" | "critical";

export type EventType =
  | "look_side"
  | "look_down"
  | "look_up"
  | "frequent_glance"
  | "reading_pattern"
  | "no_face"
  | "multiple_faces"
  | "phone_detected"
  | "face_out_of_frame"
  | "tab_hidden"
  | "window_blur"
  | "fullscreen_exit"
  | "camera_off"
  | "mic_off";

export interface ProctorEvent {
  id: string; // client_event_id
  type: EventType;
  severity: Severity;
  direction?: string;
  startedAt: number; // server vaqti (ms)
  endedAt?: number;
  metadata?: Record<string, unknown>;
  alert: boolean; // o'quvchiga banner ko'rsatilsinmi (cooldown hisobga olingan)
}

export type GazeDir = "center" | "left" | "right" | "down" | "up" | "none";

export interface GazeState {
  dir: GazeDir;
  yawDev: number;
  pitchDev: number;
  irisH: number;
  irisV: number;
  faceCount: number;
}

export type Level = "ok" | "warn" | "critical";
