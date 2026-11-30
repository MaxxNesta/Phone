"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";

export type TeamRow = {
  id: string; code: string; name: string; sub: string; department: string;
  status: string; badge: string; tone: string; inT: string; outT: string; worked: string;
  note: string; flagged: boolean; href: string;
};

const GROUPS: [string, string, (r: TeamRow) => boolean][] = [
  ["all", "All", () => true],
  ["in", "In", (r) => ["PRESENT", "LATE", "WORKING", "INCOMPLETE"].includes(r.status)],
  ["late", "Late", (r) => r.tone === "late" || r.badge.includes("late")],
  ["missing", "Not in", (r) => ["NOT_IN", "ABSENT"].includes(r.status)],
  ["leave", "On leave", (r) => r.status === "LEAVE"],
  ["flag", "Flagged", (r) => r.flagged],
];

const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

/** The team's day: filter chips with counts, search, and the rows; export what is shown. */
export function TeamToday({ rows, day }: { rows: TeamRow[]; day: string }) {
  const [g, setG] = useState("all");
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const test = GROUPS.find((x) => x[0] === g)![2];
    const s = q.trim().toLowerCase();
    return rows.filter((r) => test(r) && (!s || `${r.code} ${r.name} ${r.department} ${r.sub}`.toLowerCase().includes(s)));
  }, [rows, g, q]);
  const csv = () => {
    const head = ["ID", "Name", "Department", "Status", "In", "Out", "Worked", "Note"];
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const body = shown.map((r) => [r.code, r.name, r.department, r.badge, r.inT, r.outT, r.worked, r.note].map(esc).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([[head.join(","), ...body].join("\n")], { type: "text/csv" }));
    a.download = `attendance-${day}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <section className="hr3-card">
      <div className="hr3-cardhead">
        <div className="hr3-seg" role="radiogroup" aria-label="Show">
          {GROUPS.map(([k, l, test]) => {
            const n = rows.filter(test).length;
            if (k !== "all" && n === 0) return null;
            return <button key={k} type="button" role="radio" aria-checked={g === k} className={g === k ? "on" : ""} onClick={() => setG(k)}>{l} <span className="num">{n}</span></button>;
          })}
        </div>
        <div className="hr3-actions">
          <input className="hr3-input" style={{ width: 240 }} placeholder="Search name or department" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          <button type="button" className="hr3-btn ghost sm" onClick={csv}><Download size={14} aria-hidden="true" /> Export</button>
        </div>
      </div>
      <div className="hr3-team-h"><span>Employee</span><span>Status</span><span className="r">In</span><span className="r">Out</span><span className="r">Worked</span><span>Note</span></div>
      {shown.map((r) => (
        <Link key={r.id} href={r.href} className="hr3-team-r">
          <span className="hr3-who"><span className="hr3-av" aria-hidden="true">{initials(r.name)}</span><span><b>{r.name}</b><small>{r.sub}</small></span></span>
          <span><span className={`hr3-badge ${r.tone}`}>{r.badge}</span></span>
          <span className="r num">{r.inT}</span><span className="r num">{r.outT}</span><span className="r num">{r.worked}</span>
          <span className={r.flagged ? "hr3-flag" : "hr3-muted"}>{r.note}</span>
        </Link>
      ))}
      {shown.length === 0 && <div className="hr3-row"><span className="hr3-muted">Nobody here.</span></div>}
    </section>
  );
}
