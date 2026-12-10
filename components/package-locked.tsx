"use client";

import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * A control the company's package does not include: shown, with a lock, and
 * opening the "Not in your package" dialog (components/denied-dialog.tsx)
 * instead of doing anything. The page enforces the same rule on the server.
 */
export function PackageLocked({ feature, label, className }: { feature: string; label: string; className?: string }) {
  const t = useTranslations("packageLocked");
  return (
    <button type="button" className={className} title={t("title")} aria-label={t("aria", { label })}
      onClick={() => window.dispatchEvent(new CustomEvent("erp:denied", { detail: t("denied", { feature }) }))}>
      <Lock size={12} aria-hidden="true" /> {label}
    </button>
  );
}
