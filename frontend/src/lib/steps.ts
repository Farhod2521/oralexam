import type { ExamSession } from "./types";

/** O'quvchi qaysi bosqichdan davom etishi kerak. */
export function studentNextStep(s: ExamSession): string {
  if (!s.consent_done) return `/student/session/${s.id}/consent`;
  if (!s.precheck_done) return `/student/session/${s.id}/check`;
  if (!s.calibration_done) return `/student/session/${s.id}/calibrate`;
  return `/student/session/${s.id}/room`;
}
