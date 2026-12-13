import Link from "next/link";
import { money, shortDate } from "@/lib/format";
import type { BankRecPosition, RecItem } from "@/lib/bank-rec";
import { PrintButton } from "@/components/print-button";

/**
 * The reconciliation statement an accountant signs (2026-12-13): our book
 * balance, the items each side has that the other has not shown yet, and the
 * bank's closing balance. Prints on its own; the matching screen does not.
 */
export function BankRecReport({ p, accountName }: { p: BankRecPosition; accountName: string }) {
  const items = (xs: RecItem[], empty: string) => xs.length === 0
    ? <tr><td colSpan={4} className="subline">{empty}</td></tr>
    : xs.map((x) => (
      <tr key={x.id}>
        <td className="code">{shortDate(x.date)}</td>
        <td className="wrap">
          {x.document_id ? <Link href={`/documents/${x.document_id}`}>{x.label}</Link> : x.label}
          {(x.partner || x.memo) && <div className="subline">{[x.partner, x.memo].filter(Boolean).join(" · ")}</div>}
        </td>
        <td className="r">{money(x.amount)}</td>
        <td />
      </tr>
    ));
  const total = (xs: RecItem[]) => xs.reduce((s, x) => s + x.amount, 0);
  const diffOk = p.difference != null && Math.abs(p.difference) < 0.005;

  return (
    <section>
      <div className="card bankrec">
        <div className="card-head">
          <h2>Reconciliation at {shortDate(p.toDate)}</h2>
          <span className="actions noprint"><PrintButton label="Print" /></span>
        </div>
        <div className="tablewrap">
          <table>
            <tbody>
              <tr className="bankrec-total">
                <td colSpan={3}>Balance in our books, {accountName}</td>
                <td className="r">{money(p.book)}</td>
              </tr>
              <tr className="bankrec-head"><td colSpan={4}>Less: in our books, not on the bank by {shortDate(p.toDate)}</td></tr>
              {items(p.booksOnly, "Nothing: every entry has reached the bank.")}
              <tr className="bankrec-sub"><td colSpan={3} /><td className="r">{money(-total(p.booksOnly))}</td></tr>
              <tr className="bankrec-head"><td colSpan={4}>Add: on the bank, not in our books by {shortDate(p.toDate)}</td></tr>
              {items(p.bankOnly, "Nothing: every bank line is in our books.")}
              <tr className="bankrec-sub"><td colSpan={3} /><td className="r">{money(total(p.bankOnly))}</td></tr>
              <tr className="bankrec-total">
                <td colSpan={3}>The bank should show</td>
                <td className="r">{money(p.expected)}</td>
              </tr>
              <tr>
                <td colSpan={3}>The bank&rsquo;s closing balance</td>
                <td className="r">{p.closing == null ? "not given" : money(p.closing)}</td>
              </tr>
              <tr className={`bankrec-total ${diffOk ? "ok" : "bad"}`}>
                <td colSpan={3}>Difference</td>
                <td className="r">{p.difference == null ? "—" : money(p.difference)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="page-sub bankrec-note">
          Entries before {shortDate(p.start)}, this account&rsquo;s first imported statement, are taken as agreed with the bank.
        </p>
      </div>
    </section>
  );
}
