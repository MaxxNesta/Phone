"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Undo2 } from "lucide-react";
import { notify } from "@/components/toast";
import { checkImport, runImport, undoImport } from "@/lib/crm-import";
import type { Checked, Row } from "@/lib/crm-import-core";
import { FIELDS, NEEDED, FIELD_LABEL, guessField, splitPaste, type Field, type ImportKind } from "@/lib/crm-paste";

/**
 * The CRM-only shop's Excel import (2026-12-07), from the approved preview:
 * what → paste → columns → check → done. The server checks every row before
 * anything is written; nothing is overwritten; a batch can be undone.
 */
const KINDS: [ImportKind, string, string][] = [
  ["CUSTOMERS", "Customers", "Name, phone, township, credit days. No money."],
  ["INVOICES", "Invoices", "Customer, invoice no., date, due date (or their credit days), amount."],
  ["PAYMENTS", "Payments", "Customer, date, amount, paid by, reference, the invoice it pays (optional)."],
];
const STEPS = ["What", "Paste", "Columns", "Check", "Done"];
const fmt = (n: number | null) => (n === null ? "—" : Math.round(n).toLocaleString("en-US"));

export function CrmImport({ batches }: { batches: { id: string; kind: string; rows: number; created: number; at: string; by: string | null; undone: boolean; canUndo: boolean }[] }) {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [kind, setKind] = useState<ImportKind>("INVOICES");
  const [text, setText] = useState("");
  const [map, setMap] = useState<Field[]>([]);
  const [checked, setChecked] = useState<Checked[] | null>(null);
  const [result, setResult] = useState<{ batchId: string; created: number; skipped: number } | null>(null);
  const [pending, start] = useTransition();
  const cells = useMemo(() => splitPaste(text), [text]);
  const head = cells[0] ?? [];
  const body = cells.slice(1);
  const rows: Row[] = useMemo(() => body.map((r) => {
    const o: Row = {};
    map.forEach((f, i) => { if (f !== "skip" && r[i] !== undefined && !o[f]) o[f] = r[i]; });
    return o;
  }), [body, map]);
  const missing = NEEDED[kind].filter((f) => !map.includes(f));
  const toColumns = () => { setMap(head.map((h) => guessField(h, kind))); setStep(3); };
  const doCheck = () => start(async () => {
    const r = await checkImport(kind, rows);
    if ("error" in r) { notify("error", r.error); return; }
    setChecked(r.rows); setStep(4);
  });
  const doRun = () => start(async () => {
    const r = await runImport(kind, rows);
    if ("error" in r) { notify("error", r.error); return; }
    setResult(r); setStep(5); router.refresh();
  });
  const undo = (id: string) => start(async () => {
    if (!confirm("Undo this import? Its invoices and payments are voided; customers it added stay.")) return;
    const r = await undoImport(id);
    if ("error" in r) notify("error", r.error); else { notify("success", "Import undone"); router.refresh(); }
  });
  const count = (st: Checked["status"]) => checked?.filter((c) => c.status === st).length ?? 0;
  const total = checked?.filter((c) => c.status === "ok" || c.status === "new").reduce((a, c) => a + (c.amount ?? 0), 0) ?? 0;
  const reset = () => { setStep(1); setText(""); setChecked(null); setResult(null); };

  return (
    <div className="crx-imp">
      <ol className="crx-steps">{STEPS.map((x, i) => <li key={x} className={step === i + 1 ? "on" : step > i + 1 ? "done" : ""}><span>{step > i + 1 ? <Check size={13} /> : i + 1}</span>{x}</li>)}</ol>
      <div className="crx-imp-grid">
        <section className="crx-card crx-imp-main">
          {step === 1 && (<>
            <div className="crx-card-h"><b>What are you bringing in?</b></div>
            <div className="crx-kinds">{KINDS.map(([k, l, d]) => <button key={k} type="button" className={`crx-kind${kind === k ? " on" : ""}`} onClick={() => setKind(k)}><b>{l}</b><small>{d}</small></button>)}</div>
            <p className="crx-fine">Start with customers or invoices; payments need the invoices they pay. A payment is applied to the invoice it names, otherwise to the oldest.</p>
            <div className="crx-imp-f"><span /><button type="button" className="crx-btn" onClick={() => setStep(2)}>Next</button></div>
          </>)}
          {step === 2 && (<>
            <div className="crx-card-h"><b>Paste from Excel or Google Sheets</b></div>
            <textarea className="crx-paste" rows={10} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={"Select the cells in Excel with the header row, copy, and paste here.\nMyanmar or English headers both work. Dates day first: 5/12/2026."} />
            {body.length > 0 && <p className="crx-fine">{body.length} rows · {head.length} columns</p>}
            <div className="crx-imp-f"><button type="button" className="crx-btn ghost" onClick={() => setStep(1)}>Back</button><button type="button" className="crx-btn" disabled={!body.length} onClick={toColumns}>Next</button></div>
          </>)}
          {step === 3 && (<>
            <div className="crx-card-h"><b>Which column is which?</b><small className="crx-sub">Matched from the headers. Change any that are wrong.</small></div>
            <div className="crx-maps">{head.map((h, i) => (
              <div key={i} className="crx-map"><span><b lang="my">{h || `Column ${i + 1}`}</b><small>{body[0]?.[i] || "—"}</small></span>
                <select value={map[i] ?? "skip"} onChange={(e) => setMap(map.map((x, j) => (j === i ? (e.target.value as Field) : x)))}>
                  {FIELDS[kind].map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}</select></div>))}</div>
            {missing.length > 0 && <p className="crx-fine bad">Still needed: {missing.map((f) => FIELD_LABEL[f]).join(", ")}.</p>}
            <div className="crx-imp-f"><button type="button" className="crx-btn ghost" onClick={() => setStep(2)}>Back</button><button type="button" className="crx-btn" disabled={missing.length > 0 || pending} onClick={doCheck}>{pending ? "Checking…" : "Check rows"}</button></div>
          </>)}
          {step === 4 && checked && (<>
            <div className="crx-imp-sum">
              <span><b>{count("ok")}</b>ready</span><span><b>{count("new")}</b>new customer</span>
              <span className={count("error") ? "warn" : ""}><b>{count("error")}</b>to fix</span><span><b>{count("skip")}</b>left out</span>
              {kind !== "CUSTOMERS" && <span className="tot"><small>{kind === "INVOICES" ? "Owed, brought in" : "Paid, brought in"}</small><b>{fmt(total)}</b></span>}
            </div>
            <div className="crx-tablewrap"><table className="crx-table">
              <thead><tr><th>Row</th><th>Customer</th>{kind !== "CUSTOMERS" && <><th>Date</th><th className="n">Amount</th></>}{kind === "INVOICES" && <th>Invoice · due</th>}<th>What happens</th></tr></thead>
              <tbody>{checked.map((c) => (
                <tr key={c.i} className={`st-${c.status}`}>
                  <td>{c.i + 2}</td>
                  <td><b lang="my">{c.customer || "—"}</b>{c.code && <small className="crx-sub"> · {c.code}{c.matchedBy === "name" ? " (by name)" : ""}</small>}</td>
                  {kind !== "CUSTOMERS" && <><td>{c.date ?? "—"}</td><td className="n">{fmt(c.amount)}</td></>}
                  {kind === "INVOICES" && <td>{c.invoice ?? "—"}{c.due ? <small className="crx-sub"> · due {c.due}</small> : null}</td>}
                  <td><span className={`crx-pill ${c.status === "error" ? "co" : c.status === "new" ? "bl" : "gr"}`}>{c.status === "ok" ? "Bring in" : c.status === "new" ? "New" : c.status === "skip" ? "Leave out" : "Fix"}</span> <small className="crx-sub">{c.note}</small></td>
                </tr>))}</tbody>
            </table></div>
            <div className="crx-imp-f"><button type="button" className="crx-btn ghost" onClick={() => setStep(3)}>Back</button>
              <button type="button" className="crx-btn" disabled={pending || count("error") > 0 || count("ok") + count("new") === 0} onClick={doRun}>{pending ? "Bringing in…" : `Bring in ${count("ok") + count("new")} rows`}</button></div>
            {count("error") > 0 && <p className="crx-fine bad">Fix the rows marked “Fix” in Excel and paste again, or delete them from the paste.</p>}
          </>)}
          {step === 5 && result && (
            <div className="crx-imp-done">
              <span className="crx-imp-ok"><Check size={26} /></span>
              <h2>Done</h2>
              <p>{result.created} brought in{result.skipped ? `, ${result.skipped} left out` : ""}. Balances, overdue days and follow-ups now include them.</p>
              <div className="crx-imp-f c"><button type="button" className="crx-btn ghost" onClick={() => undo(result.batchId)}><Undo2 size={14} />Undo this import</button><button type="button" className="crx-btn" onClick={reset}>Import more</button></div>
            </div>)}
        </section>
        <aside className="crx-imp-side">
          <section className="crx-card">
            <div className="crx-card-h"><b>Imports</b></div>
            {batches.length === 0 && <p className="crx-empty">None yet.</p>}
            {batches.map((b) => (
              <div key={b.id} className="crx-batch"><span><b>{b.kind[0] + b.kind.slice(1).toLowerCase()} · {b.created} of {b.rows}</b>
                <small>{new Date(b.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{b.by ? ` · ${b.by}` : ""}{b.undone ? " · undone" : ""}</small></span>
                {b.canUndo && <button type="button" className="crx-link" disabled={pending} onClick={() => undo(b.id)}>Undo</button>}</div>))}
          </section>
          <section className="crx-card">
            <div className="crx-card-h"><b>What it does to the books</b></div>
            <p className="crx-fine">Each invoice is a receivable from that customer, each payment takes it down, against Opening Balance Equity: no sales revenue and no stock, since the sale is in your own records. Moving to the full ERP later converts nothing.</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
