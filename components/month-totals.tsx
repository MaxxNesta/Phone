import Link from "next/link";
import { money } from "@/lib/db";

export type MonthTotal = { month: string; count: number; total: number };

/** Posted documents per month, newest first, from rows the page already has (no query of its own). */
export function monthTotals(rows: { posting_date?: unknown; gross_total?: unknown }[]): MonthTotal[] {
  const by = new Map<string, MonthTotal>();
  for (const r of rows) {
    if (!r.posting_date) continue;
    const d = new Date(r.posting_date as string);
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const m = by.get(k) ?? { month: k, count: 0, total: 0 };
    m.count += 1; m.total += Number(r.gross_total ?? 0);
    by.set(k, m);
  }
  return [...by.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}

const label = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const lastDay = (k: string) => { const [y, m] = k.split("-").map(Number); return `${k}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

/**
 * One chip per month with its count and total (2026-12-02). A chip sets the
 * list's date filter to that month, so the KPIs above and the table below both
 * show it; the chip of the month in view is marked, and "All" clears it.
 */
export function MonthTotals({ months, sp, noun }: {
  months: MonthTotal[]; sp: Record<string, string | undefined>; noun: string;
}) {
  if (months.length === 0) return null;
  const href = (k: string | null) => {
    const p = new URLSearchParams();
    for (const [key, v] of Object.entries(sp)) if (v && !["dp", "dfrom", "dto", "page"].includes(key)) p.set(key, v);
    if (k) { p.set("dp", "custom"); p.set("dfrom", `${k}-01`); p.set("dto", lastDay(k)); }
    const s = p.toString();
    return s ? `?${s}` : "?";
  };
  const current = sp.dp === "custom" && sp.dfrom?.endsWith("-01") && sp.dto === lastDay(sp.dfrom.slice(0, 7)) ? sp.dfrom.slice(0, 7) : null;
  const any = !sp.dp;
  return (
    <nav className="month-totals" aria-label={`${noun} by month`}>
      <Link href={href(null)} scroll={false} className={`month-chip${any ? " on" : ""}`} aria-current={any ? "true" : undefined}>
        <span>All months</span>
        <b>{months.reduce((t, m) => t + m.count, 0).toLocaleString("en-US")}</b>
        <small>{money(months.reduce((t, m) => t + m.total, 0))}</small>
      </Link>
      {months.map((m) => (
        <Link key={m.month} href={href(m.month)} scroll={false} className={`month-chip${current === m.month ? " on" : ""}`}
          aria-current={current === m.month ? "true" : undefined} title={`${m.count} ${noun} in ${label(m.month)}`}>
          <span>{label(m.month)}</span>
          <b>{m.count.toLocaleString("en-US")}</b>
          <small>{money(m.total)}</small>
        </Link>
      ))}
    </nav>
  );
}
