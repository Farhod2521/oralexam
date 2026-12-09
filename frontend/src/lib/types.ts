export type Role = "admin" | "teacher" | "student";
export type SessionStatus = "scheduled" | "waiting" | "in_progress" | "finished" | "graded" | "cancelled";
export type Decision = "accepted" | "suspicious" | "rejected";

export interface TeacherGroup {
  id: string;
  name: string;
  teacherless_enabled: boolean;
  student_count: number;
  active_count: number;
  submitted_count: number;
  teacherless_start_at: string | null;
  teacherless_end_at: string | null;
  scheduled_count?: number | null;
}

export interface GroupStudent extends UserBrief {
  scheduled_at: string | null;
  session_status: string | null;
  telegram_linked: boolean;
  telegram_username: string | null;
}

export interface Group {
  id: string;
  name: string;
}

export interface User {
  id: string;
  role: Role;
  username: string;
  phone: string | null;
  full_name: string;
  group: Group | null;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at?: string | null;
  created_at?: string | null;
}

export interface UserBrief {
  id: string;
  full_name: string;
  username: string;
  phone: string | null;
  group: Group | null;
}

export interface ExamSession {
  id: string;
  subject: string;
  scheduled_at: string;
  duration_min: number;
  status: SessionStatus;
  room_name: string;
  show_questions_to_student: boolean;
  teacher: UserBrief;
  student: UserBrief;
  started_at: string | null;
  ended_at: string | null;
  recording_started_at: string | null;
  review_ready: boolean;
  suspicion_score: number | null;
  student_connected: boolean;
  teacher_connected: boolean;
  student_stage: string | null;
  can_enter: boolean;
  entry_opens_at?: string | null;
  entry_closes_at?: string | null;
  consent_done: boolean;
  precheck_done: boolean;
  calibration_done: boolean;
  threshold_overrides: Record<string, unknown> | null;
  grade_score: number | null;
  grade_scale_max: number | null;
  decision: Decision | null;
  ticket: Ticket | null;
  ticket_required: boolean;
  retake_requested_at: string | null;
  retake_requested: boolean;
  archived_at?: string | null;
  teacherless: boolean;
  teacherless_remaining_ms: number | null;
}

export interface Ticket {
  id: string;
  number: number;
  reserve: boolean;
  group: string | null;
  questions: string[];
}

export interface Question {
  id: string;
  order: number;
  text: string;
}

export interface EventRow {
  id: string;
  client_event_id: string;
  type: string;
  severity: "info" | "warning" | "critical";
  direction: string | null;
  started_at: string;
  ended_at: string | null;
  duration_ms: number;
  offset_ms: number | null;
  metadata: Record<string, unknown> | null;
  screenshot_url: string | null;
  source: string;
  label: "violation" | "false_positive" | null;
}

export interface MarkerRow {
  id: string;
  kind: "question" | "bookmark" | "system";
  question_id: string | null;
  at: string;
  offset_ms: number | null;
  note: string | null;
}

export interface RecordingRow {
  id: string;
  kind: "composite" | "student_cam";
  status: "starting" | "active" | "complete" | "failed" | "deleted";
  part: number;
  duration_ms: number | null;
  size_bytes: number | null;
  url: string | null;
  error: string | null;
  started_at: string | null;
}

export interface ReviewData {
  session: ExamSession;
  teacher_notes: string | null;
  questions: Question[];
  recordings: RecordingRow[];
  events: EventRow[];
  markers: MarkerRow[];
  checks: {
    consent_at: string | null;
    consent_ip: string | null;
    precheck: Record<string, { ok: boolean; detail?: string }> | null;
    precheck_passed_at: string | null;
    calibration: Record<string, unknown> | null;
    face_photo_url: string | null;
    user_agent: string | null;
  };
  grade: {
    score: number;
    original_score: number;
    original_scale_max: number;
    decision: Decision;
    comment: string | null;
    per_question: Record<string, string>;
    graded_at: string;
  } | null;
  grading: { scale: string; scale_max: number; pass_percent: number };
}

export interface LiveKitToken {
  token: string;
  ws_url: string;
  room: string;
  identity: string;
}

export interface Credentials {
  batch_id: string;
  credentials: { full_name: string; role: Role; group: string | null; username: string; phone: string; password: string }[];
  errors: string[];
  created: number;
}

export interface SupportQuestion {
  id: number;
  text: string;
  answer: string | null;
  answered_at: string | null;
  answer_seen: boolean;
  created_at: string;
}

export interface SupportList {
  enabled: boolean;
  unread: number;
  items: SupportQuestion[];
}
