"use client";

import { useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleSlash, Repeat2 } from "lucide-react";
import { Dialog } from "@/components/correct-order";
import type { Grow, PasteProblem } from "@/lib/paste-problems";

/** One import's outcome: always said in the middle of the screen, not in a passing toast (owner 2026-12-19). */
export type ImportOutcome = {
  title: string;
  added: number; addedLabel: string;
  /** Already here, so not added again. */
  existed?: number; existedLabel?: string;
  /** Refused rows, and what to do about each kind of problem. */
  failed?: number; failedLabel?: string; problems?: PasteProblem[];
  /** Anything else worth knowing about what went in. */
  reasons?: string[];
  /** The sheet's numbers are in, so the places still empty can be offered. */
  offerFill?: boolean;
};

/** How one product's pieces are told apart: 15-digit IMEI, the maker's serial number, or not at all. */
export type NumberedBy = "IMEI" | "SERIAL" | "NONE";
/** A product whose numbers on the sheet are not what it is tracked by. */
export type NumberQuestion = { id: string; code: string; name: string; qty: number;
  /** Serial numbers the sheet gives it, and the first one, as proof. Zero: the sheet has no number at all. */
  found: number; sample?: string; now: NumberedBy };

const NUMBERED: [NumberedBy, string][] = [["IMEI", "IMEI"], ["SERIAL", "Serial number"], ["NONE", "No number"]];

/**
 * Asked on its own, before the result (owner 2026-12-26: Nantaw's tablets have
 * serial numbers, and a line among the errors was missed). What the sheet shows
 * is picked already; a product with no number has to be answered.
 */
export function NumberChoice({ rows, onDone, onClose }: { rows: NumberQuestion[]; onDone: (picked: Map<string, NumberedBy>) => Promise<string | null>; onClose: () => void }) {
  const [picked, setPicked] = useState(() => new Map<string, NumberedBy>(rows.filter((r) => r.found).map((r) => [r.id, "SERIAL"])));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (ids: string[], v: NumberedBy) => setPicked((m) => new Map([...m, ...ids.map((id) => [id, v] as const)]));
  const left = rows.filter((r) => !picked.has(r.id)).length;
  const seg = (label: string, ids: string[]) => (
    <div className="ob-seg" role="radiogroup" aria-label={label}>
      {NUMBERED.map(([v, text]) => {
        const on = ids.every((id) => picked.get(id) === v);
        return <button key={v} type="button" role="radio" aria-checked={on} className={on ? "on" : ""} disabled={busy} onClick={() => pick(ids, v)}>{text}</button>;
      })}
    </div>
  );
  const group = (title: string, hint: string, list: NumberQuestion[]) => !!list.length && (
    <section className="nc-group">
      <div className="nc-head"><div><h3>{title}</h3><p>{hint}</p></div>{list.length > 1 && seg(`${title}: all ${list.length}`, list.map((r) => r.id))}</div>
      <ul>
        {list.map((r) => (
          <li key={r.id}>
            <div><b>{r.code}</b> {r.name}<span>{r.found ? <>{r.found} serial number{r.found === 1 ? "" : "s"} in your Excel. Example: <span className="m">{r.sample}</span></> : `${r.qty} in stock. Your Excel has no number for ${r.qty === 1 ? "it" : "them"}`}</span></div>
            {seg(r.code, [r.id])}
          </li>
        ))}
      </ul>
    </section>
  );
  const done = async () => {
    setBusy(true); setProblem(null);
    try { const e = await onDone(picked); if (e) setProblem(e); }
    catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose}>
      <div className="ir nc">
        <h2>IMEI or serial number?</h2>
        {group("Your Excel has serial numbers", "Tablets and watches often have no IMEI. Choose Serial number to use the numbers in your Excel.", rows.filter((r) => r.found))}
        {group("Your Excel has no number", "Choose No number to count these by quantity. Choose IMEI or Serial number to type them in yourself.", rows.filter((r) => !r.found))}
        {problem && <p className="alert">{problem}</p>}
        <div className="ir-acts">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Not now</button>
          <button type="button" disabled={busy || left > 0} onClick={done}>{busy ? "Working…" : left ? `${left} to choose` : "Continue"}</button>
        </div>
      </div>
    </Dialog>
  );
}

export function ImportResult({ outcome, onClose, fill, onGrow }: { outcome: ImportOutcome | null; onClose: () => void;
  /** Phones with no number yet, and the form that takes them. */
  fill?: { count: number; codes: string[]; open: () => void };
  /** Makes places for rows that have none, raising the quantity. */
  onGrow?: (kind: Grow) => void }) {
  if (!outcome) return null;
  const o = outcome, missing = o.offerFill && fill?.count ? fill : null;
  const list = (rows: string[]) => `${rows.slice(0, 8).join(", ")}${rows.length > 8 ? ` and ${(rows.length - 8).toLocaleString("en-US")} more` : ""}`;
  return (
    <Dialog open onClose={onClose}>
      <div className="ir" role="status" aria-live="polite">
        <h2>{o.title}</h2>
        {(o.added + (o.existed ?? 0) + (o.failed ?? 0) > 0 || !o.problems?.length) && <div className="ir-figs">
          <div className="ir-fig ok"><CircleCheck size={18} aria-hidden="true" /><b>{o.added.toLocaleString("en-US")}</b><span>{o.addedLabel}</span></div>
          {!!o.existed && <div className="ir-fig same"><Repeat2 size={18} aria-hidden="true" /><b>{o.existed.toLocaleString("en-US")}</b><span>{o.existedLabel}</span></div>}
          {!!o.failed && <div className="ir-fig bad"><CircleSlash size={18} aria-hidden="true" /><b>{o.failed.toLocaleString("en-US")}</b><span>{o.failedLabel}</span></div>}
        </div>}
        {(missing || !!o.problems?.length) && (
          <ul className="ir-prob" tabIndex={0} aria-label="What to fix">
            {missing && (
              <li>
                <b>{missing.count.toLocaleString("en-US")} still {missing.count === 1 ? "has" : "have"} no IMEI or serial number</b>
                <span className="ir-rows">{list(missing.codes)}</span>
                <p><strong>What to do:</strong> Type or scan {missing.count === 1 ? "it" : "them"} here. No need to go back to Excel.</p>
              </li>
            )}
            {o.problems?.map((p) => (
              <li key={p.what}>
                <b>{p.what}{p.count > 1 && <span className="ir-n">{p.count.toLocaleString("en-US")} rows</span>}</b>
                {!!p.rows.length && <span className="ir-rows">{list(p.rows)}</span>}
                {/* A new tab: what is on this screen is not saved yet. */}
                {p.fix && <p><strong>What to do:</strong> {p.fix}{p.link && <> <Link href={p.link.href} target="_blank" rel="noopener">{p.link.label}</Link></>}</p>}
                {p.grow && onGrow && <button type="button" className="tiny ir-grow" onClick={() => onGrow(p.grow!)}>{p.grow === "blank" ? `Add ${p.count === 1 ? "it" : `these ${p.count.toLocaleString("en-US")}`} and type the number${p.count === 1 ? "" : "s"}` : `Add ${p.count === 1 ? "this number" : `these ${p.count.toLocaleString("en-US")} numbers`}`}</button>}
              </li>
            ))}
          </ul>
        )}
        {!!o.reasons?.length && <ul className="ir-why">{o.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
        <div className="ir-acts">
          {missing ? <>
            <button type="button" className="ghost" onClick={onClose}>Later</button>
            <button type="button" onClick={missing.open} autoFocus>Fill in {missing.count.toLocaleString("en-US")} number{missing.count === 1 ? "" : "s"}</button>
          </> : <button type="button" onClick={onClose} autoFocus>OK</button>}
        </div>
      </div>
    </Dialog>
  );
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
