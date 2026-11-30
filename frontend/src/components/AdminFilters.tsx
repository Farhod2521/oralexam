"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/components/ui";
import { t } from "@/i18n/uz";
import type { Group, User } from "@/lib/types";

export function useFilters() {
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [status, setStatus] = useState("");
  const qs = new URLSearchParams();
  if (dateFrom) qs.set("date_from", new Date(dateFrom).toISOString());
  if (dateTo) qs.set("date_to", new Date(new Date(dateTo).getTime() + 86400000).toISOString());
  if (teacherId) qs.set("teacher_id", teacherId);
  if (groupId) qs.set("group_id", groupId);
  if (status) qs.set("status", status);
  return { dateFrom, setDateFrom, dateTo, setDateTo, teacherId, setTeacherId, groupId, setGroupId, status, setStatus, qs: qs.toString() };
}

export function FilterBar({ f, teachers, groups }: { f: ReturnType<typeof useFilters>; teachers: User[]; groups: Group[] }) {
  return (
    <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-3">
      <Field label={t.admin.dateFrom}><Input type="date" value={f.dateFrom} onChange={(e) => f.setDateFrom(e.target.value)} /></Field>
      <Field label={t.admin.dateTo}><Input type="date" value={f.dateTo} onChange={(e) => f.setDateTo(e.target.value)} /></Field>
      <Field label={t.admin.teacher}>
        <Select value={f.teacherId} onChange={(e) => f.setTeacherId(e.target.value)}>
          <option value="">{t.app.all}</option>
          {teachers.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
        </Select>
      </Field>
      <Field label={t.admin.group}>
        <Select value={f.groupId} onChange={(e) => f.setGroupId(e.target.value)}>
          <option value="">{t.app.all}</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </Select>
      </Field>
      <Field label="Holat">
        <Select value={f.status} onChange={(e) => f.setStatus(e.target.value)}>
          <option value="">{t.app.all}</option>
          {Object.entries(t.status).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Field>
    </div>
  );
}
