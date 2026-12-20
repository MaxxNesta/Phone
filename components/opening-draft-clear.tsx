"use client";

import { useEffect } from "react";

export type OpeningFormPart = "ALL" | "STOCK" | "BALANCES" | "ADD";

/** Where this browser keeps a branch's opening entries: one per part (0287); ALL keeps the older key. */
export const openingDraftKey = (branchId: string | null, part: OpeningFormPart) =>
  `opening-draft-v1${branchId ? `:${branchId}` : ""}${part === "ALL" ? "" : `:${part}`}`;

/** Once the opening (or a part of it) is posted, the draft kept in this browser has done its job. */
export function ClearOpeningDraft({ branchId = null, parts = ["ALL", "STOCK", "BALANCES", "ADD"] }: { branchId?: string | null; parts?: OpeningFormPart[] }) {
  const key = parts.join();
  useEffect(() => {
    try { for (const p of key.split(",")) localStorage.removeItem(openingDraftKey(branchId, p as OpeningFormPart)); } catch { /* storage off */ }
  }, [branchId, key]);
  return null;
}
