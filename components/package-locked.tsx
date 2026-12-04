"use client";

import { Lock } from "lucide-react";

/**
 * A control the company's package does not include: shown, with a lock, and
 * opening the "Not in your package" dialog (components/denied-dialog.tsx)
 * instead of doing anything. The page enforces the same rule on the server.
 */
export function PackageLocked({ feature, label, className }: { feature: string; label: string; className?: string }) {
  return (
    <button type="button" className={className} title="Standard and Advanced packages" aria-label={`${label}: not in this package`}
      onClick={() => window.dispatchEvent(new CustomEvent("erp:denied", { detail: `Not in this package (package ${feature}).` }))}>
      <Lock size={12} aria-hidden="true" /> {label}
    </button>
  );
}
