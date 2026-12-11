"use client";

import { useEffect } from "react";

/** Once the opening is posted, the draft kept in this browser has done its job. */
export function ClearOpeningDraft() {
  useEffect(() => { try { localStorage.removeItem("opening-draft-v1"); } catch { /* storage off */ } }, []);
  return null;
}
