"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { readSheet, reviewEmployees, type EmployeeDraft, type ImportRefs } from "@/lib/employee-import";
import { importEmployees, type EmployeeImportResult } from "@/lib/hr-actions";

const HEADINGS = ["Name", "ID", "Phone", "Branch", "Department", "Position", "Joined", "Birthday", "Basic salary", "Paid by", "Bank", "Account no", "Manager", "Shift", "SSB"];

/** Paste the staff list from Excel, see each row checked, then add them all. */
export function EmployeeImport({ refs, mayPay }: { refs: ImportRefs; mayPay: boolean }) {
  const [drafts, setDrafts] = useState<EmployeeDraft[] | null>(null);
  const [found, setFound] = useState<string[]>([]);
  const [none, setNone] = useState(false);
  const [branchId, setBranchId] = useState<string | null>(refs.branches.length === 1 ? refs.branches[0].id : null);
  const [result, setResult] = useState<EmployeeImportResult | null>(null);
  const [busy, start] = useTransition();
  const rows = useMemo(() => (drafts ? reviewEmployees(drafts, refs, { defaultBranchId: branchId }) : []), [drafts, refs, branchId]);
  const bad = rows.filter((r) => r.errors.length).length;

  const paste = (text: string) => {
    const got = readSheet(text);
    setResult(null);
    if (!got) { setNone(true); setDrafts(null); return; }
    setNone(false); setDrafts(got.drafts); setFound(got.found);
  };

  if (result && "ok" in result) {
    return (
      <section className="hr3-card hr3-pad">
        <h2 style={{ margin: 0, fontSize: 18 }}>{result.added} employees added</h2>
        <p className="hr3-muted">{result.salaries ? `${result.salaries} with a basic salary from their joining date.` : "Add each one's salary on their page."} Link logins and check shifts on each employee&rsquo;s page.</p>
        <div className="hr3-actions"><Link className="hr3-btn primary" href="/hr/employees">See employees</Link>
          <button type="button" className="hr3-btn" onClick={() => { setDrafts(null); setResult(null); }}>Import more</button></div>
      </section>
    );
  }

  return (
    <>
      <section className="hr3-card hr3-pad">
        <h2 style={{ margin: 0, fontSize: 16 }}>1. Copy the rows from Excel, headings included, and paste them here</h2>
        <p className="hr3-muted" style={{ margin: "4px 0 10px" }}>Columns are found by their headings, in any order: {HEADINGS.join(", ")}. Only Name is needed. Dates as 05/03/2024 (day first) or 2024-03-05.</p>
        <textarea className="hr3-input" style={{ height: 120, padding: 10, fontFamily: "var(--mono)", fontSize: 12 }}
          placeholder={"Name\tPhone\tBranch\tDepartment\tPosition\tJoined\tBasic salary\nAung Aung\t09 4500 1111\tMAIN\tSales\tSales staff\t01/03/2024\t350000"}
          onPaste={(e) => { e.preventDefault(); paste(e.clipboardData.getData("text")); }} onChange={(e) => paste(e.target.value)} />
        {none && <div className="alert" role="alert">No Name column found. Copy the heading row too.</div>}
        {refs.branches.length > 1 && (
          <label className="ie-field" style={{ maxWidth: 320, marginTop: 10 }}><span>Branch for rows without one</span>
            <select value={branchId ?? ""} onChange={(e) => setBranchId(e.target.value || null)}>
              <option value="">Choose…</option>{refs.branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</select></label>
        )}
      </section>

      {drafts && (
        <section className="hr3-card">
          <div className="hr3-cardhead">
            <h2>2. Check {rows.length} rows</h2>
            <div className="hr3-actions">
              <span className="hr3-muted">Found: {found.join(", ")}</span>
              {bad > 0 ? <span className="hr3-badge absent">{bad} to fix</span> : <span className="hr3-badge approved">All ready</span>}
            </div>
          </div>
          <div className="tablewrap"><table>
            <thead><tr><th>Row</th><th>Name</th><th>ID</th><th>Branch</th><th>Department · position</th><th>Joined</th>{mayPay && <th className="r">Basic</th>}<th>Notes</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.line} style={r.errors.length ? { background: "#fef2f2" } : undefined}>
                <td className="num">{r.line}</td><td><b>{r.full_name || "—"}</b>{r.phone && <div className="subline">{r.phone}</div>}</td>
                <td className="code">{r.code || "new"}</td>
                <td>{refs.branches.find((b) => b.id === r.branch_id)?.code ?? r.branch ?? "—"}</td>
                <td>{[r.department, r.position].filter(Boolean).join(" · ") || "—"}</td>
                <td className="nowrap">{r.joined_on ?? "—"}</td>
                {mayPay && <td className="r num">{r.basic_amount == null ? "—" : r.basic_amount.toLocaleString("en-US")}</td>}
                <td className="wrap">
                  {r.errors.map((x) => <div key={x} style={{ color: "#b91c1c" }}>{x}</div>)}
                  {r.warnings.map((x) => <div key={x} className="hr3-muted">{x}</div>)}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
          {result && "error" in result && <div className="alert" role="alert" style={{ margin: 16 }}>{result.error}</div>}
          <div className="hr3-cardhead" style={{ borderTop: "1px solid var(--line)" }}>
            <span className="hr3-muted">{bad ? "Fix the red rows in Excel and paste again." : mayPay ? "Basic salaries start from each joining date (or today)." : "Salaries are not imported: you may not set them."}</span>
            <button type="button" className="hr3-btn primary" disabled={busy || bad > 0 || rows.length === 0}
              onClick={() => start(async () => setResult(await importEmployees(drafts, branchId)))}>
              {busy ? "Adding…" : `Add ${rows.length} employees`}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
