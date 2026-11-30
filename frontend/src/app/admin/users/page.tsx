"use client";

import clsx from "clsx";
import { useRef, useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { CredentialsModal } from "@/components/CredentialsModal";
import { Badge, Button, Card, CardHeader, Empty, ErrorBox, Field, Input, Modal, PageLoader, Select, confirmAsk, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, downloadFile, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";
import { fmtDateTime } from "@/lib/time";
import type { Credentials, Group, Role, User } from "@/lib/types";
import { formatPhone } from "@/lib/phone";

export default function UsersPage() {
  const { ready, user: me } = useRequireRole(["admin"]);
  const toast = useToast();
  const [role, setRole] = useState<"" | Role>("");
  const [groupId, setGroupId] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), page_size: "50", ...(role ? { role } : {}), ...(groupId ? { group_id: groupId } : {}), ...(q ? { q } : {}) });
  const { data, error, mutate } = useSWR<{ total: number; items: User[] }>(ready ? `/admin/users?${qs}` : null, fetcher);
  const { data: groups, mutate: mutateGroups } = useSWR<Group[]>(ready ? "/admin/groups" : null, fetcher);
  const [creds, setCreds] = useState<Credentials | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [edit, setEdit] = useState<User | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  if (!ready) return <PageLoader />;

  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try {
      const r = await fn();
      if (r && typeof r === "object" && "credentials" in (r as object)) setCreds(r as Credentials);
      else if (okMsg) toast(okMsg);
      mutate();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };

  const groupName = groups?.find((g) => g.id === groupId)?.name;

  return (
    <AppShell wide>
      <PageTitle
        title={t.admin.users}
        actions={
          <>
            <Button variant="secondary" onClick={() => setImportOpen(true)}>⬆ {t.admin.import}</Button>
            <Button onClick={() => setNewOpen(true)}>+ {t.admin.newUser}</Button>
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_300px]">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
            <Input className="w-64" placeholder={t.app.search} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <Select className="w-40" value={role} onChange={(e) => { setRole(e.target.value as Role | ""); setPage(1); }}>
              <option value="">{t.app.all}</option>
              <option value="student">{t.roles.student}</option>
              <option value="teacher">{t.roles.teacher}</option>
              <option value="admin">{t.roles.admin}</option>
            </Select>
            <Select className="w-52" value={groupId} onChange={(e) => { setGroupId(e.target.value); setPage(1); }}>
              <option value="">{t.admin.group}: {t.app.all}</option>
              {groups?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
            {groupId && (
              <Button
                variant="warning"
                size="sm"
                onClick={() => confirmAsk(t.admin.resetGroupConfirm(groupName || "")) && act(() => api("/admin/users/reset-passwords", { body: { group_id: groupId } }))}
              >
                {t.admin.resetGroup}
              </Button>
            )}
            <span className="ml-auto text-sm text-ink-muted">{t.admin.total}: {data?.total ?? "…"}</span>
          </div>
          {error && <ErrorBox>{errMsg(error)}</ErrorBox>}
          {!data ? (
            <PageLoader />
          ) : !data.items.length ? (
            <Empty />
          ) : (
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t.admin.fullName}</th>
                    <th>{t.admin.username}</th>
                    <th>{t.admin.phone}</th>
                    <th>{t.admin.role}</th>
                    <th>{t.admin.group}</th>
                    <th>{t.admin.lastLogin}</th>
                    <th>Holat</th>
                    <th className="text-right">{t.app.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((u) => (
                    <tr key={u.id}>
                      <td className="font-medium text-ink">{u.full_name}</td>
                      <td className="font-mono font-semibold text-ink">{u.username}</td>
                      <td className="whitespace-nowrap font-mono">{u.phone ? formatPhone(u.phone) : "—"}</td>
                      <td><Badge color={u.role === "admin" ? "purple" : u.role === "teacher" ? "blue" : "slate"}>{t.roles[u.role]}</Badge></td>
                      <td>{u.group?.name || "—"}</td>
                      <td className="whitespace-nowrap">{fmtDateTime(u.last_login_at)}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {u.is_active ? <Badge color="green">{t.admin.active}</Badge> : <Badge color="red">{t.admin.blocked}</Badge>}
                          {u.must_change_password && <Badge color="yellow">{t.admin.mustChange}</Badge>}
                        </div>
                      </td>
                      <td className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setEdit(u)}>{t.app.edit}</Button>
                          <Button size="sm" variant="ghost" onClick={() => confirmAsk(t.admin.resetConfirm) && act(() => api(`/admin/users/${u.id}/reset-password`, { method: "POST" }))}>
                            {t.admin.resetPassword}
                          </Button>
                          {u.id !== me?.id && (
                            <Button size="sm" variant="ghost" onClick={() => act(() => api(`/admin/users/${u.id}/block?blocked=${u.is_active}`, { method: "POST" }), t.app.saved)}>
                              {u.is_active ? t.admin.block : t.admin.unblock}
                            </Button>
                          )}
                          {u.id !== me?.id && (
                            <Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirmAsk(t.admin.deleteConfirm) && act(() => api(`/admin/users/${u.id}`, { method: "DELETE" }), t.app.saved)}>
                              {t.app.delete}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data && data.total > 50 && (
            <div className="flex items-center justify-end gap-2 p-3">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</Button>
              <span className="text-sm text-ink-muted">{page} / {Math.ceil(data.total / 50)}</span>
              <Button size="sm" variant="secondary" disabled={page >= Math.ceil(data.total / 50)} onClick={() => setPage(page + 1)}>›</Button>
            </div>
          )}
        </Card>
        <GroupsPanel groups={groups || []} onChanged={() => { mutateGroups(); mutate(); }} />
      </div>

      <UserModal open={newOpen} groups={groups || []} onClose={() => setNewOpen(false)} onDone={(c) => { setCreds(c); mutate(); }} />
      <EditUserModal user={edit} groups={groups || []} onClose={() => setEdit(null)} onDone={() => mutate()} />
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} onDone={(c) => { setCreds(c); mutate(); mutateGroups(); }} />
      <CredentialsModal data={creds} onClose={() => setCreds(null)} />
    </AppShell>
  );
}

function GroupsPanel({ groups, onChanged }: { groups: Group[]; onChanged: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const add = async () => {
    if (!name.trim()) return;
    try {
      await api("/admin/groups", { body: { name } });
      setName("");
      onChanged();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };
  const rename = async (g: Group) => {
    const n = prompt(t.admin.groupName, g.name);
    if (!n || n === g.name) return;
    try {
      await api(`/admin/groups/${g.id}`, { method: "PATCH", body: { name: n } });
      onChanged();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };
  const del = async (g: Group) => {
    if (!confirmAsk(`"${g.name}" — ${t.app.delete}?`)) return;
    try {
      await api(`/admin/groups/${g.id}`, { method: "DELETE" });
      onChanged();
    } catch (e) {
      toast(errMsg(e), "err");
    }
  };
  return (
    <Card className="h-fit">
      <CardHeader title={t.admin.groups} />
      <div className="flex gap-2 p-3">
        <Input placeholder={t.admin.newGroup} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <Button onClick={add}>+</Button>
      </div>
      <ul className="divide-y divide-slate-100">
        {groups.map((g) => (
          <li key={g.id} className="flex items-center gap-2 px-4 py-2 text-sm">
            <span className="flex-1 font-medium text-ink">{g.name}</span>
            <button className="text-ink-muted hover:text-ink" onClick={() => rename(g)}>{t.app.edit}</button>
            <button className="text-red-500 hover:text-red-700" onClick={() => del(g)}>✕</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function UserModal({ open, groups, onClose, onDone }: { open: boolean; groups: Group[]; onClose: () => void; onDone: (c: Credentials) => void }) {
  const [role, setRole] = useState<Role>("student");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [groupId, setGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const c = await api<Credentials>("/admin/users", { body: { role, full_name: fullName, username: username.trim() || null, phone: phone.trim() || null, group_id: groupId || null } });
      onDone(c);
      onClose();
      setFullName("");
      setUsername("");
      setPhone("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t.admin.newUser} footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button loading={busy} onClick={submit}>{t.app.create}</Button></>}>
      <div className="space-y-4">
        <Field label={t.admin.role}>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="student">{t.roles.student}</option>
            <option value="teacher">{t.roles.teacher}</option>
            <option value="admin">{t.roles.admin}</option>
          </Select>
        </Field>
        <Field label={t.admin.fullName}><Input value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label={t.admin.usernameAuto}>
          <Input autoComplete="off" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label={t.admin.phone}>
          <Input type="tel" inputMode="tel" autoComplete="off" placeholder={t.admin.phonePlaceholder} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label={t.admin.group}>
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">{t.admin.noGroup}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        </Field>
        <ErrorBox>{error}</ErrorBox>
      </div>
    </Modal>
  );
}

function EditUserModal({ user, groups, onClose, onDone }: { user: User | null; groups: Group[]; onClose: () => void; onDone: () => void }) {
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [groupId, setGroupId] = useState("");
  const [role, setRole] = useState<Role>("student");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const last = useRef<string | null>(null);
  if (user && last.current !== user.id) {
    last.current = user.id;
    setFullName(user.full_name);
    setUsername(user.username);
    setPhone(formatPhone(user.phone));
    setGroupId(user.group?.id || "");
    setRole(user.role);
  }
  if (!user) {
    last.current = null;
    return null;
  }
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/admin/users/${user.id}`, { method: "PATCH", body: { full_name: fullName, username: username.trim() || null, phone: phone.trim(), group_id: groupId || null, clear_group: !groupId, role } });
      onDone();
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${t.app.edit}: ${user.full_name}`} footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button loading={busy} onClick={submit}>{t.app.save}</Button></>}>
      <div className="space-y-4">
        <Field label={t.admin.fullName}><Input value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label={t.admin.username}>
          <Input autoComplete="off" autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label={t.admin.phone}>
          <Input type="tel" inputMode="tel" autoComplete="off" placeholder={t.admin.phonePlaceholder} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label={t.admin.role}>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="student">{t.roles.student}</option>
            <option value="teacher">{t.roles.teacher}</option>
            <option value="admin">{t.roles.admin}</option>
          </Select>
        </Field>
        <Field label={t.admin.group}>
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">{t.admin.noGroup}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        </Field>
        <ErrorBox>{error}</ErrorBox>
      </div>
    </Modal>
  );
}

function ImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (c: Credentials) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const c = await api<Credentials>("/admin/users/import", { form, method: "POST" });
      onDone(c);
      onClose();
      setFile(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t.admin.import} footer={<><Button variant="secondary" onClick={onClose}>{t.app.cancel}</Button><Button loading={busy} disabled={!file} onClick={submit}>{t.admin.import}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-soft">
          Ustunlar: <b>F.I.Sh.</b> | <b>Rol</b> (student/teacher) | <b>Guruh</b> | <b>Login</b> (ixtiyoriy) | <b>Telefon</b> (ixtiyoriy). Parollar avtomatik yaratiladi.
        </p>
        <Button variant="secondary" onClick={() => downloadFile("/admin/users/import-template", "shablon.xlsx")}>⬇ {t.admin.importTemplate}</Button>
        <label className={clsx("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-8 text-sm", file ? "border-brand-400 bg-brand-50" : "border-slate-300 hover:bg-slate-50")}>
          <input type="file" accept=".xlsx" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <span className="font-semibold text-ink">{file ? file.name : t.admin.importUpload}</span>
        </label>
        <ErrorBox>{error}</ErrorBox>
      </div>
    </Modal>
  );
}
