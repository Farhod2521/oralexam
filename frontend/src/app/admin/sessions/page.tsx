"use client";

import { useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { NewSessionModal } from "@/components/SessionForm";
import { SessionTable } from "@/components/SessionTable";
import { FilterBar, useFilters } from "@/components/AdminFilters";
import { Button, Card, ErrorBox, Field, Input, Modal, PageLoader, Select, Textarea, Toggle, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { isoToLocalInput, localInputToIso } from "@/lib/time";
import type { ExamSession, Group, User } from "@/lib/types";

export default function AdminSessionsPage() {
  const { ready } = useRequireRole(["admin"]);
  const f = useFilters();
  const { data, error, mutate } = useSWR<ExamSession[]>(ready ? `/admin/sessions?${f.qs}` : null, fetcher, { refreshInterval: 10000 });
  const { data: teachers } = useSWR<{ items: User[] }>(ready ? "/admin/users?role=teacher&page_size=500" : null, fetcher);
  const { data: groups } = useSWR<Group[]>(ready ? "/admin/groups" : null, fetcher);
  const [newOpen, setNewOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  if (!ready) return <PageLoader />;
  return (
    <AppShell wide>
      <PageTitle
        title={t.admin.sessions}
        actions={
          <>
            <Button variant="secondary" onClick={() => setBulkOpen(true)}>{t.admin.bulkCreate}</Button>
            <Button onClick={() => setNewOpen(true)}>+ {t.teacher.newSession}</Button>
          </>
        }
      />
      <Card className="overflow-hidden">
        <FilterBar f={f} teachers={teachers?.items || []} groups={groups || []} />
        {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
        {!data ? <PageLoader /> : <SessionTable rows={data} showTeacher onChanged={() => mutate()} />}
      </Card>
      <NewSessionModal open={newOpen} onClose={() => setNewOpen(false)} onCreated={() => mutate()} asAdmin />
      <BulkModal open={bulkOpen} onClose={() => setBulkOpen(false)} onDone={() => mutate()} teachers={teachers?.items || []} groups={groups || []} />
    </AppShell>
  );
}

function BulkModal({ open, onClose, onDone, teachers, groups }: { open: boolean; onClose: () => void; onDone: () => void; teachers: User[]; groups: Group[] }) {
  const toast = useToast();
  const [groupId, setGroupId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [subject, setSubject] = useState("");
  const [startAt, setStartAt] = useState(() => isoToLocalInput(new Date(Date.now() + 3600000)));
  const [slot, setSlot] = useState(20);
  const [gap, setGap] = useState(5);
  const [showQ, setShowQ] = useState(false);
  const [questions, setQuestions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ created: number }>("/admin/sessions/bulk", {
        body: {
          group_id: groupId,
          teacher_id: teacherId,
          subject,
          start_at: localInputToIso(startAt),
          slot_minutes: slot,
          gap_minutes: gap,
          show_questions_to_student: showQ,
          questions: questions.split("\n").map((x) => x.trim()).filter(Boolean),
        },
      });
      toast(t.admin.bulkDone(r.created));
      onDone();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t.admin.bulkCreate} wide footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button loading={busy} disabled={!groupId || !teacherId || !subject} onClick={submit}>{t.app.create}</Button></>}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t.admin.group}>
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">—</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        </Field>
        <Field label={t.admin.teacher}>
          <Select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
            <option value="">—</option>
            {teachers.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </Select>
        </Field>
        <Field label={t.student.subject}><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label={t.admin.startAt}><Input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} /></Field>
        <Field label={t.admin.slotMinutes}><Input type="number" min={5} value={slot} onChange={(e) => setSlot(+e.target.value)} /></Field>
        <Field label={t.admin.gapMinutes}><Input type="number" min={0} value={gap} onChange={(e) => setGap(+e.target.value)} /></Field>
        <div className="md:col-span-2">
          <Field label={t.teacher.questionsHint}><Textarea rows={4} value={questions} onChange={(e) => setQuestions(e.target.value)} /></Field>
          <div className="mt-3"><Toggle checked={showQ} onChange={setShowQ} label={t.teacher.showQuestions} /></div>
        </div>
      </div>
      <div className="mt-3"><ErrorBox>{error}</ErrorBox></div>
    </Modal>
  );
}
