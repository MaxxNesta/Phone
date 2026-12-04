"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";
import { money, shortDate } from "@/lib/format";
import type { OpenBill } from "@/lib/queries";

/**
 * A partner's line on Payables or Receivables that opens to its open
 * invoices, as rows of the same table (2026-12-04): each bill under the
 * partner's own columns — what is left under Outstanding, the late part
 * under Overdue, an advance's share under Adv. applied — with a button that
 * opens the pay screen with that bill filled in. A slim last row holds the
 * two things people come here to do: settle everything, or use the advance.
 *
 * `advCol` is the index of the Adv. applied column, which sits at a
 * different place on the two pages; the first five columns are the same.
 */
export function BalanceRow({ cols, advCol, bills, partnerId, advance, kind, children }: {
  cols: number; advCol: number; bills: OpenBill[]; partnerId: string; advance: number; kind: "pay" | "receive";
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pay = kind === "pay";
  const base = pay ? "/payables/pay" : "/receivables/receive";
  const owed = bills.reduce((t, b) => t + b.outstanding, 0);
  const can = bills.length > 0;
  const late = (d: number | null) => (d === null ? "No due date" : d > 0 ? `${d} days late` : d === 0 ? "Due today" : `Due in ${-d} d`);
  return (
    <Fragment>
      <tr className={`link bal-row${open ? " open" : ""}`} onClick={(e) => {
        // The row opens; links and buttons inside it keep doing their own thing.
        if (can && !(e.target as HTMLElement).closest("a,button")) setOpen(!open);
      }}>
        <td className="bal-chev">
          {can && (
            <button type="button" className="ax-exp" aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} open ${pay ? "bills" : "invoices"}`} onClick={() => setOpen(!open)}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )}
        </td>
        {children}
      </tr>
      {open && bills.map((b) => {
        const cells: React.ReactNode[] = Array.from({ length: cols }, () => null);
        cells[1] = (
          <span className="bal-doc">
            <Link href={`/documents/${b.id}`}>{b.doc_no}</Link>
            <small>{shortDate(b.date)}{b.due ? ` · due ${shortDate(b.due)}` : " · no due date"}</small>
            <span className={`bal-tag bal-narrow${b.late !== null && b.late > 0 ? " late" : ""}`}>{late(b.late)}</span>
          </span>
        );
        cells[2] = <span className={`bal-tag${b.late !== null && b.late > 0 ? " late" : ""}`}>{late(b.late)}</span>;
        cells[3] = (
          <span className="bal-amt">{money(b.outstanding)}
            {(b.paid > 0.005 || b.adv > 0.005) && <small>of {money(b.total)}{b.paid > 0.005 ? ` · ${money(b.paid)} paid` : ""}</small>}
          </span>
        );
        cells[4] = b.late !== null && b.late > 0 ? <span className="bal-late">{money(b.outstanding)}</span> : <span className="bal-nil">—</span>;
        cells[advCol] = b.adv > 0.005 ? <span className="bal-adv">{money(b.adv)}</span> : <span className="bal-nil">—</span>;
        cells[cols - 1] = (
          <Link href={`${base}?partner=${partnerId}&invoice=${b.id}`} className="btn ghost tiny">{pay ? "Pay" : "Receive"}</Link>
        );
        return (
          <tr key={b.id} className="bal-c">
            {cells.map((c, i) => (
              <td key={i} className={i === 1 ? undefined : i === cols - 1 ? "tight" : `r${i === 2 ? " bal-wide" : ""}`}>{c}</td>
            ))}
          </tr>
        );
      })}
      {open && (
        <tr className="bal-c bal-acts-row">
          <td />
          <td colSpan={cols - 1}>
            <div className="bal-actions">
              <Link href={`${base}?partner=${partnerId}&all=1`} className="btn tiny">
                {pay ? "Pay all" : "Receive all"} {bills.length} · {money(owed)}
              </Link>
              {advance > 0.005 && (
                <Link href={`${base}?partner=${partnerId}&advance=1`} className="btn ghost tiny">
                  Use advance · {money(Math.min(advance, owed))} of {money(advance)} on account
                </Link>
              )}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}
