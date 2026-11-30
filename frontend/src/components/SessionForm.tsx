"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { isoToLocalInput, localInputToIso } from "@/lib/time";
import type { ExamSession, User, UserBrief } from "@/lib/types";
import { Button, ErrorBox, Field, Input, Modal, Select, Textarea, Toggle, useToast } from "./ui";
import { formatPhone } from "@/lib/phone";

/** Yangi suhbat yaratish (o'qituvchi yoki admin). */
export function NewSessionModal({ open, onClose, onCreated, asAdmin }: { open: boolean; onClose: () => void; onCreated: () => void; asAdmin?: boolean }) {
  const toast = useToast();
  const { data: students } = useSWR<UserBrief[]>(open ? "/teacher/students" : null, fetcher);
  const { data: teachers } = useSWR<{ items: User[] }>(open && asAdmin ? "/admin/users?role=teacher&page_size=500" : null, fetcher);
  const [q, setQ] = useState("");
  const [studentId, setStudentId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [subject, setSubject] = useState("");
  const [at, setAt] = useState(() => isoToLocalInput(new Date(Date.now() + 15 * 60000)));
  const [duration, setDuration] = useState(20);
  const [showQ, setShowQ] = useState(false);
  const [questions, setQuestions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const filtered = useMemo(
    () => (students || []).filter((s) => !q || `${s.full_name} ${s.phone || ""} ${formatPhone(s.phone)} ${s.group?.name || ""}`.toLowerCase().includes(q.toLowerCase())),
    [students, q],
  );

  const submit = async () => {
    setError("");
    if (!studentId || !subject.trim() || (asAdmin && !teacherId)) return setError(t.app.required);
    setBusy(true);
    try {
      await api<ExamSession>("/sessions", {
        body: {
          student_id: studentId,
          teacher_id: asAdmin ? teacherId : undefined,
          subject: subject.trim(),
          scheduled_at: localInputToIso(at),
          duration_min: duration,
          show_questions_to_student: showQ,
          questions: questions.split("\n").map((x) => x.trim()).filter(Boolean),
        },
      });
      toast(t.app.saved);
      onCreated();
      onClose();
      setStudentId("");
      setSubject("");
      setQuestions("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t.teacher.newSession}
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button>
          <Button loading={busy} onClick={submit}>{t.app.create}</Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Field label={t.teacher.selectStudent}>
            <Input placeholder={t.app.search} value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
          <Select size={7} value={studentId} onChange={(e) => setStudentId(e.target.value)} className="h-auto">
            {filtered.map((s) => (
              <option key={s.id} value={s.id}>
                {s.full_name} {s.group ? `(${s.group.name})` : ""} {s.phone ? `— ${formatPhone(s.phone)}` : ""}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-4">
          {asAdmin && (
            <Field label={t.teacher.selectTeacher}>
              <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
                <option value="">—</option>
                {teachers?.items.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
              </Select>
            </Field>
          )}
          <Field label={t.student.subject}>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t.teacher.scheduledAt}>
              <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </Field>
            <Field label={t.teacher.duration}>
              <Input type="number" min={5} max={240} value={duration} onChange={(e) => setDuration(+e.target.value)} />
            </Field>
          </div>
        </div>
        <div className="md:col-span-2">
          <Field label={t.teacher.questionsHint}>
            <Textarea rows={5} value={questions} onChange={(e) => setQuestions(e.target.value)} />
          </Field>
          <div className="mt-3">
            <Toggle checked={showQ} onChange={setShowQ} label={t.teacher.showQuestions} />
          </div>
        </div>
      </div>
      <div className="mt-3">
        <ErrorBox>{error}</ErrorBox>
      </div>
    </Modal>
  );
}
