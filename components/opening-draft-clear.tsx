"use client";

import { useEffect } from "react";

/** Once the opening is posted, the draft kept in this browser has done its job. */
export function ClearOpeningDraft({ branchId = null }: { branchId?: string | null }) {
  useEffect(() => { try { localStorage.removeItem(branchId ? `opening-draft-v1:${branchId}` : "opening-draft-v1"); } catch { /* storage off */ } }, [branchId]);
  return null;
}
