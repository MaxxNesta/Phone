"use client";

import { useState } from "react";
import { CircleCheck, CircleSlash, Repeat2 } from "lucide-react";
import { Dialog } from "@/components/correct-order";

/** One import's outcome: always said in the middle of the screen, not in a passing toast (owner 2026-12-19). */
export type ImportOutcome = {
  title: string;
  added: number; addedLabel: string;
  /** Already here, so not added again. */
  existed?: number; existedLabel?: string;
  /** Refused rows, with a few of their reasons. */
  failed?: number; failedLabel?: string; reasons?: string[];
  /** At most one thing to do about it (Hick's law: one choice, not a menu). */
  action?: { label: string; run: () => Promise<string | null | void> };
};

export function ImportResult({ outcome, onClose }: { outcome: ImportOutcome | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!outcome) return null;
  const o = outcome;
  const run = async () => {
    setBusy(true); setProblem(null);
    try { const e = await o.action!.run(); if (e) setProblem(e); }
    catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose}>
      <div className="ir" role="status" aria-live="polite">
        <h2>{o.title}</h2>
        <div className="ir-figs">
          <div className="ir-fig ok"><CircleCheck size={18} aria-hidden="true" /><b>{o.added.toLocaleString("en-US")}</b><span>{o.addedLabel}</span></div>
          {!!o.existed && <div className="ir-fig same"><Repeat2 size={18} aria-hidden="true" /><b>{o.existed.toLocaleString("en-US")}</b><span>{o.existedLabel}</span></div>}
          {!!o.failed && <div className="ir-fig bad"><CircleSlash size={18} aria-hidden="true" /><b>{o.failed.toLocaleString("en-US")}</b><span>{o.failedLabel}</span></div>}
        </div>
        {!!o.reasons?.length && <ul className="ir-why">{o.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
        {problem && <p className="alert">{problem}</p>}
        <div className="ir-acts">
          {o.action && <button type="button" disabled={busy} onClick={run}>{busy ? "Working…" : o.action.label}</button>}
          <button type="button" className={o.action ? "ghost" : undefined} disabled={busy} onClick={onClose} autoFocus={!o.action}>OK</button>
        </div>
      </div>
    </Dialog>
  );
}

/** The reasons worth reading: the same message once, with how many rows it covers, at most `max` of them. */
export function topReasons(texts: string[], max = 3): string[] {
  const by = new Map<string, number>();
  // Codes and numbers aside, "AP005: no IMEI on this row yet" and "AP007: …" are one reason.
  for (const t of texts) { const k = t.replace(/^[^:]{1,40}:\s*/, ""); by.set(k, (by.get(k) ?? 0) + 1); }
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, max)
    .map(([k, n]) => (n > 1 ? `${n} rows: ${k}` : texts.find((t) => t.endsWith(k)) ?? k));
}

/** The product import's result, read from the address the import sent the page to; closing clears it. */
export function ImportDone({ reference, created, existed }: { reference: string; created: number; existed: number }) {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <ImportResult
      outcome={{
        title: created ? `Products imported · ${reference}` : `Nothing new to import · ${reference}`,
        added: created, addedLabel: created === 1 ? "product created" : "products created",
        existed, existedLabel: "already existed, left as they were",
      }}
      onClose={() => { setOpen(false); window.history.replaceState(null, "", window.location.pathname); }} />
  );
}
