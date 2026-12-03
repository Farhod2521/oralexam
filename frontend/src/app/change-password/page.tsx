"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LangSwitcher } from "@/components/LangSwitcher";
import { Button, Card, ErrorBox, Field, Input, Logo, PageLoader, useToast } from "@/components/ui";
import { t } from "@/i18n";
import { api, errMsg, setToken } from "@/lib/api";
import { homeFor, useAuth } from "@/lib/auth";
import type { User } from "@/lib/types";

export default function ChangePasswordPage() {
  const { user, loading, setUser, logout } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const [oldPw, setOldPw] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [user, loading, router]);

  if (loading || !user) return <PageLoader />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (pw.length < 6) return setError(t.changePassword.tooShort);
    if (pw !== pw2) return setError(t.changePassword.mismatch);
    setBusy(true);
    try {
      const data = await api<{ access_token: string; user: User }>("/auth/change-password", {
        body: { old_password: oldPw, new_password: pw },
      });
      setToken(data.access_token);
      setUser(data.user);
      toast(t.changePassword.done);
      router.replace(homeFor(data.user.role));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <LangSwitcher className="absolute right-4 top-4 z-20 sm:right-8 sm:top-6" />
      <Card className="w-full max-w-md p-8">
        <div className="mb-6 flex justify-center">
          <Logo compact />
        </div>
        <h1 className="mb-2 text-2xl font-extrabold text-ink">{t.changePassword.title}</h1>
        {user.must_change_password && <p className="mb-5 text-sm text-ink-muted">{t.changePassword.forced}</p>}
        <form onSubmit={submit} className="space-y-4">
          <Field label={t.changePassword.old}>
            <Input type="password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} required autoComplete="current-password" />
          </Field>
          <Field label={t.changePassword.new}>
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required autoComplete="new-password" />
          </Field>
          <Field label={t.changePassword.repeat}>
            <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required autoComplete="new-password" />
          </Field>
          <ErrorBox>{error}</ErrorBox>
          <div className="flex items-center justify-between gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={logout}>
              {t.app.logout}
            </Button>
            <Button type="submit" loading={busy}>
              {t.changePassword.submit}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
