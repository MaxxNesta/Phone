import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { money, dateTime } from "@/lib/format";
import { DataTable, type DataRow } from "@/components/data-table";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchScope } from "@/components/branch-scope";

export const metadata = { title: "Voids & corrections" };

const TYPE: Record<string, string> = {
  SALES_INVOICE: "Sales invoice", PURCHASE_INVOICE: "Purchase invoice", GOODS_RECEIPT: "Goods receipt",
  DELIVERY: "Delivery", CUSTOMER_RECEIPT: "Customer receipt", SUPPLIER_PAYMENT: "Supplier payment",
  CASH_VOUCHER: "Cash voucher", BANK_VOUCHER: "Bank voucher", JOURNAL_VOUCHER: "Journal voucher",
  CASH_TRANSFER: "Cash transfer", SALES_RETURN: "Sales return", PURCHASE_RETURN: "Purchase return",
  CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note", STOCK_ADJUSTMENT: "Stock adjustment",
  STOCK_TRANSFER: "Stock transfer", LANDED_COST: "Landed cost", PURCHASE_ORDER: "Purchase order",
  SALES_ORDER: "Sales order", ADVANCE_APPLICATION: "Advance applied",
  BASKET_MADE: "Gift baskets bundled", BASKET_OPENED: "Gift baskets unbundled",
};
const typeLabel = (t: string) => TYPE[t] ?? t.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
// Shown in the shop's zone, as every other time in the app (lib/format DISPLAY_TZ).
const stamp = (d: string) => dateTime(d);

/**
 * Voids & corrections (2026-11-29): every document undone or replaced, when,
 * by whom and why, with what undid or replaced it. Read from document_history,
 * which the engine writes in the same transaction as the void or correction.
 * Who acted is recorded from 2026-11-29; earlier rows say so rather than guess.
 */
export default async function VoidsReport({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission("accounting.view");
  const sp = await searchParams;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.from ?? "") ? sp.from! : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.to ?? "") ? sp.to! : null;

  const [locs, branches] = await Promise.all([branchLocations(sp.branch), reportBranches()]);
  const rows = await sql`
    select h.id, h.action, h.acted_at, h.reason,
           d.id as doc_id, d.doc_no, d.doc_type, d.gross_total, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
           r.id as rel_id, r.doc_no as rel_no,
           bp.name as partner_name, u.name as actor
      from document_history h
      join document d on d.id = h.document_id
      left join document r on r.id = h.related_id
      left join business_partner bp on bp.id = d.partner_id
      left join app_user u on u.id = h.acted_by
     where h.company_id = ${user.companyId} and h.action in ('VOID', 'AMEND')
       and (${from}::date is null or h.acted_at >= ${from}::date)
       and (${to}::date is null or h.acted_at < ${to}::date + 1)
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     order by h.acted_at desc
     limit 2000` as unknown as Array<{
       id: string; action: string; acted_at: string; reason: string | null;
       doc_id: string; doc_no: string; doc_type: string; gross_total: string; doc_date: string;
       rel_id: string | null; rel_no: string | null; partner_name: string | null; actor: string | null;
     }>;

  const voids = rows.filter((r) => r.action === "VOID").length;
  const data: DataRow[] = rows.map((r) => {
    const what = r.action === "VOID" ? "Voided" : "Corrected";
    return {
      key: r.id,
      searchText: [r.doc_no, r.rel_no, typeLabel(r.doc_type), r.partner_name, r.actor, r.reason, what].join(" ").toLowerCase(),
      facet: { action: r.action, type: r.doc_type },
      sort: { acted_at: new Date(r.acted_at).getTime(), doc_no: r.doc_no, amount: Number(r.gross_total), actor: r.actor ?? "" },
      csv: {
        acted_at: stamp(r.acted_at), action: what, doc_no: r.doc_no, type: typeLabel(r.doc_type), doc_date: r.doc_date,
        partner: r.partner_name ?? "", amount: Number(r.gross_total), rel: r.rel_no ?? "", actor: r.actor ?? "Not recorded", reason: r.reason ?? "",
      },
      node: (
        <tr key={r.id}>
          <td className="nowrap">{stamp(r.acted_at)}</td>
          <td><span className={`tag ${r.action === "VOID" ? "bad" : "info"}`}>{what}</span></td>
          <td><Link href={`/documents/${r.doc_id}`}>{r.doc_no}</Link><div className="subline">{typeLabel(r.doc_type)} · {r.doc_date}</div></td>
          <td>{r.partner_name ?? <span className="subline">—</span>}</td>
          <td className="r">{money(r.gross_total)}</td>
          <td>{r.rel_id ? <Link href={`/documents/${r.rel_id}`}>{r.rel_no}</Link> : <span className="subline">—</span>}
            <div className="subline">{r.action === "VOID" ? "reversal" : "replaced by"}</div></td>
          <td>{r.actor ?? <span className="subline">Not recorded</span>}</td>
          <td className="wrap">{r.reason ?? <span className="subline">—</span>}</td>
        </tr>
      ),
    };
  });
  const types = [...new Set(rows.map((r) => r.doc_type))].sort().map((t) => ({ value: t, label: typeLabel(t) }));

  return (
    <>
      <div className="page-head hero">
        <h1>Voids &amp; corrections</h1>
        <BranchScope />
        <p className="page-sub">
          Every document voided or corrected — when, by whom and why, and what reversed or replaced it.
          Who acted is recorded from 29 Nov 2026; earlier entries show “Not recorded”.
        </p>
      </div>
      <form className="filters" method="get" style={{ display: "flex", gap: "var(--s2)", alignItems: "end", flexWrap: "wrap", marginBottom: "var(--s3)" }}>
        <div className="field" style={{ margin: 0 }}><label htmlFor="from">From</label><input id="from" name="from" type="date" defaultValue={from ?? ""} /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="to">To</label><input id="to" name="to" type="date" defaultValue={to ?? ""} /></div>
        {branches.length > 1 && (
          <div className="field" style={{ margin: 0 }}><label htmlFor="branch">Branch</label>
            <select id="branch" name="branch" defaultValue={sp.branch ?? ""}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></div>
        )}
        <button type="submit" className="btn">Apply</button>
        {(from || to) && <Link href={sp.branch ? `/reports/voids?branch=${sp.branch}` : "/reports/voids"} className="btn ghost">Clear</Link>}
      </form>
      <div className="kpis">
        <div className="kpi"><span className="kpi-label">Voided</span><span className="kpi-value">{voids}</span></div>
        <div className="kpi"><span className="kpi-label">Corrected</span><span className="kpi-value">{rows.length - voids}</span></div>
        <div className="kpi"><span className="kpi-label">Who not recorded</span><span className="kpi-value">{rows.filter((r) => !r.actor).length}</span>
          <span className="kpi-note">from before 29 Nov 2026, or by a script</span></div>
      </div>
      <section>
        <div className="card">
          <div className="card-head"><h2>History</h2><span className="page-sub">{rows.length} entr{rows.length === 1 ? "y" : "ies"}</span></div>
          <DataTable
            rows={data}
            emptyLabel="Nothing has been voided or corrected"
            searchPlaceholder="Search document, customer, person, reason…"
            defaultSort={{ key: "acted_at", dir: "desc" }}
            filters={[
              { key: "action", allLabel: "Voids and corrections", options: [{ value: "VOID", label: "Voided" }, { value: "AMEND", label: "Corrected" }] },
              { key: "type", allLabel: "All document types", options: types },
            ]}
            columns={[
              { key: "acted_at", label: "When", sortable: true },
              { key: "action", label: "Action" },
              { key: "doc_no", label: "Document", sortable: true },
              { key: "partner", label: "Customer / supplier" },
              { key: "amount", label: "Amount", sortable: true, align: "r" },
              { key: "rel", label: "Reversal / replacement" },
              { key: "actor", label: "By", sortable: true },
              { key: "reason", label: "Reason" },
            ]}
          />
        </div>
      </section>
    </>
  );
}
