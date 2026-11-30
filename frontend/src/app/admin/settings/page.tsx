"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { AppShell, PageTitle } from "@/components/AppShell";
import { Button, Card, CardHeader, Field, Input, PageLoader, Select, Toggle, useToast } from "@/components/ui";
import { t } from "@/i18n/uz";
import { api, errMsg, fetcher } from "@/lib/api";
import { useRequireRole } from "@/lib/auth";

type Values = Record<string, Record<string, unknown>>;

export default function SettingsPage() {
  const { ready } = useRequireRole(["admin"]);
  const { data, mutate } = useSWR<{ values: Values; defaults: Values }>(ready ? "/admin/settings" : null, fetcher);
  const [vals, setVals] = useState<Values | null>(null);
  useEffect(() => {
    if (data) setVals(structuredClone(data.values));
  }, [data]);
  if (!ready || !data || !vals) return <PageLoader />;

  const set = (section: string, key: string, v: unknown) => setVals((x) => ({ ...x!, [section]: { ...x![section], [key]: v } }));

  return (
    <AppShell wide>
      <PageTitle title={t.admin.settings} />
      <div className="grid gap-5 xl:grid-cols-2">
        <Section title={t.admin.proctoring} sectionKey="proctoring" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(vals.proctoring).map(([k, v]) =>
              typeof v === "boolean" ? (
                <div key={k} className="sm:col-span-2">
                  <Toggle checked={v} onChange={(nv) => set("proctoring", k, nv)} label={t.thresholdLabels[k] || k} />
                </div>
              ) : (
                <Field key={k} label={t.thresholdLabels[k] || k}>
                  <Input type="number" step="any" value={String(v)} onChange={(e) => set("proctoring", k, Number(e.target.value))} />
                </Field>
              ),
            )}
          </div>
        </Section>

        <div className="space-y-5">
          <Section title={t.admin.grading} sectionKey="grading" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t.admin.grading}>
                <Select value={String(vals.grading.scale)} onChange={(e) => set("grading", "scale", e.target.value)}>
                  <option value="100">{t.admin.scale100}</option>
                  <option value="5">{t.admin.scale5}</option>
                </Select>
              </Field>
              <Field label={t.admin.passPercent}>
                <Input type="number" min={0} max={100} value={String(vals.grading.pass_percent)} onChange={(e) => set("grading", "pass_percent", Number(e.target.value))} />
              </Field>
            </div>
          </Section>

          <Section title={t.admin.security} sectionKey="security" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
            <Toggle checked={!!vals.security.force_password_change} onChange={(v) => set("security", "force_password_change", v)} label={t.admin.forceChange} />
          </Section>

          <Section title={t.admin.retention} sectionKey="retention" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
            <Field label={t.admin.retentionDays}>
              <Input type="number" min={1} value={String(vals.retention.days)} onChange={(e) => set("retention", "days", Number(e.target.value))} />
            </Field>
          </Section>

          <Section title={t.admin.recording} sectionKey="recording" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
            {(["composite", "student_cam"] as const).map((kind) => {
              const q = vals.recording[kind] as Record<string, number>;
              return (
                <div key={kind} className="mb-3">
                  <div className="mb-2 text-sm font-semibold text-ink">{kind === "composite" ? t.review.composite : t.review.studentCam}</div>
                  <div className="grid grid-cols-5 gap-2">
                    {Object.entries(q).map(([k, v]) => (
                      <Field key={k} label={k}>
                        <Input type="number" value={String(v)} onChange={(e) => set("recording", kind, { ...q, [k]: Number(e.target.value) })} />
                      </Field>
                    ))}
                  </div>
                </div>
              );
            })}
          </Section>

          <Section title={t.admin.scoring} sectionKey="scoring" vals={vals} defaults={data.defaults} setVals={setVals} onSaved={mutate}>
            <div className="mb-3 grid grid-cols-3 gap-2">
              {(["k", "duration_cap_s", "duration_div"] as const).map((k) => (
                <Field key={k} label={k}>
                  <Input type="number" step="any" value={String(vals.scoring[k])} onChange={(e) => set("scoring", k, Number(e.target.value))} />
                </Field>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {Object.entries(vals.scoring.weights as Record<string, number>).map(([k, v]) => (
                <Field key={k} label={t.events[k] || k}>
                  <Input
                    type="number"
                    step="any"
                    value={String(v)}
                    onChange={(e) => set("scoring", "weights", { ...(vals.scoring.weights as object), [k]: Number(e.target.value) })}
                  />
                </Field>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </AppShell>
  );
}

function Section({
  title,
  sectionKey,
  vals,
  defaults,
  setVals,
  onSaved,
  children,
}: {
  title: string;
  sectionKey: string;
  vals: Values;
  defaults: Values;
  setVals: (v: Values) => void;
  onSaved: () => void;
  children: React.ReactNode;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/admin/settings/${sectionKey}`, { method: "PUT", body: vals[sectionKey] });
      toast(t.app.saved);
      onSaved();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader
        title={title}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setVals({ ...vals, [sectionKey]: structuredClone(defaults[sectionKey]) })}>{t.admin.resetDefaults}</Button>
            <Button size="sm" loading={busy} onClick={save}>{t.app.save}</Button>
          </>
        }
      />
      <div className="p-5">{children}</div>
    </Card>
  );
}
