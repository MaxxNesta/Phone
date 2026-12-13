"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { deleteDraft } from "@/lib/actions";
import type { ActionResult } from "@/lib/actions";

/**
 * "Delete draft" on any form that saves drafts (2026-12-13). A draft was
 * never posted, so it simply goes; the server action then returns to the list.
 *
 * The dialog is portalled to <body>: these forms are themselves a <form>, and
 * a form nested inside one submits the outer form — here, that would post the
 * invoice instead of deleting its draft.
 */
export function DraftDelete({ draftId }: { draftId: string }) {
  const c = useTranslations("common");
  const ref = useRef<HTMLDialogElement>(null);
  // The portal waits for the browser: <body> is not there during server rendering.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const [state, run, pending] = useActionState<ActionResult | null, FormData>(deleteDraft, null);
  const error = state && "error" in state ? state.error : null;
  return (
    <>
      <button type="button" className="btn ghost danger" disabled={pending} onClick={() => ref.current?.showModal()}>
        <Trash2 size={14} aria-hidden="true" /> {pending ? c("deleting") : "Delete draft"}
      </button>
      {mounted && createPortal(
        <dialog ref={ref} className="confirm alertish" onClick={(e) => { if (e.target === ref.current && !pending) ref.current?.close(); }}>
          <div className="confirm-panel">
            <div className="confirm-icon" aria-hidden="true"><Trash2 size={18} strokeWidth={2.25} /></div>
            <h2 className="confirm-title">Delete this draft?</h2>
            <p className="confirm-detail">{error ?? "It was never posted, so nothing in the books changes. The draft itself cannot be brought back."}</p>
            <form action={run} className="confirm-actions">
              <input type="hidden" name="draft_id" value={draftId} />
              <button type="button" className="ghost" autoFocus disabled={pending} onClick={() => ref.current?.close()}>{c("cancel")}</button>
              <button type="submit" className="danger-solid" disabled={pending}>{pending ? c("deleting") : c("delete")}</button>
            </form>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
