"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ConfirmDelete } from "./confirm-delete";
import { useNotice } from "@/components/toast";

type Act = (prev: { error?: string; ok?: string } | null, fd: FormData) => Promise<{ error?: string; ok?: string } | null>;

/** One dialog bound to one server action; reopens fresh after it succeeds. */
export function Step({ action, children, ...rest }: { action: Act; children: React.ReactNode } & Omit<Parameters<typeof ConfirmDelete>[0], "action" | "pending" | "error" | "children">) {
  const t = useTranslations("codPanel");
  const router = useRouter();
  const [state, run, pending] = useActionState(action, null);
  const [round, setRound] = useState(0);
  useNotice(state, { errors: false });
  useEffect(() => { if (state?.ok) { setRound((r) => r + 1); router.refresh(); } }, [state, router]);
  const [key] = useState(() => crypto.randomUUID());
  return (
    <ConfirmDelete key={round} action={run} pending={pending} error={state?.error ?? null} failTitle={t("notDone")} confirmClassName="" {...rest}>
      <input type="hidden" name="idempotency_key" value={`${key}-${round}`} />
      <div className="cod-collect">{children}</div>
    </ConfirmDelete>
  );
}

export function DateField({ today, min, label }: { today: string; min?: string; label?: string }) {
  const t = useTranslations("codPanel");
  return (
    <div className="field">
      <label>{label ?? t("date")}</label>
      <input name="doc_date" type="date" defaultValue={today} min={min} max={today} required />
    </div>
  );
}
