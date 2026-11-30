"use client";

import { t } from "@/i18n/uz";
import { downloadFile } from "@/lib/api";
import type { Credentials } from "@/lib/types";
import { Button, Modal, useToast } from "./ui";
import { formatPhone } from "@/lib/phone";

/** Yangi/tiklangan vaqtinchalik parollar — faqat bir marta ko'rinadi. */
export function CredentialsModal({ data, onClose }: { data: Credentials | null; onClose: () => void }) {
  const toast = useToast();
  if (!data) return null;
  const dl = async (fmt: "xlsx" | "pdf") => {
    try {
      await downloadFile(`/admin/credentials/${data.batch_id}?format=${fmt}`, `parollar.${fmt}`);
    } catch (e) {
      toast(String((e as Error).message), "err");
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t.admin.credentials}
      wide
      footer={
        <>
          {data.batch_id && (
            <>
              <Button variant="secondary" onClick={() => dl("xlsx")}>⬇ {t.admin.downloadXlsx}</Button>
              <Button variant="secondary" onClick={() => dl("pdf")}>⬇ {t.admin.downloadPdf}</Button>
            </>
          )}
          <Button onClick={onClose}>{t.app.close}</Button>
        </>
      }
    >
      <p className="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{t.admin.credentialsHint}</p>
      {data.errors?.length > 0 && (
        <div className="mb-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          <b>{t.admin.importErrors}:</b>
          <ul className="mt-1 list-disc pl-5">
            {data.errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        </div>
      )}
      <div className="max-h-[50vh] overflow-auto rounded-xl border border-slate-200">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t.admin.fullName}</th>
              <th>{t.admin.role}</th>
              <th>{t.admin.group}</th>
              <th>{t.admin.phone}</th>
              <th>Parol</th>
            </tr>
          </thead>
          <tbody>
            {data.credentials.map((c) => (
              <tr key={c.phone}>
                <td className="font-medium text-ink">{c.full_name}</td>
                <td>{t.roles[c.role]}</td>
                <td>{c.group || "—"}</td>
                <td className="whitespace-nowrap font-mono">{formatPhone(c.phone)}</td>
                <td className="font-mono font-bold text-ink">{c.password}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}
