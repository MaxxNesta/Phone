import Link from "next/link";
import { money, shortDate } from "@/lib/format";
import { DataTable, type DataRow } from "@/components/data-table";
import { PeriodPicker } from "@/components/period-picker";
import { resolvePeriod, type Period } from "@/lib/period";
import type { discountReport, Side } from "@/lib/discount-report";
import { getTranslations } from "next-intl/server";
import { soldAs } from "@/lib/pack-split";

type Report = Awaited<ReturnType<typeof discountReport>>;

const dash = (v: number) => (v ? money(v) : "—");
const TONE: Record<string, string> = { WITH_SALE: "ok", STANDALONE: "warn", FROM_SUPPLIER: "posted", ALONE: "ok" };

/** "2 CTN", with the pieces under it: cartons and pieces are never one bare number. */
const Qty = ({ l }: { l: { qty: number; pack: string | null; factor: number; base: string } }) => {
  const said = soldAs(l.qty, l), pieces = `${l.qty.toLocaleString("en-US")} ${l.base}`;
  return <td className="r">{said}{said !== pieces && l.factor > 1 && <small className="dg-pcs">{pieces}</small>}</td>;
};
/** One figure of the strip: its name, the figure, and what it is. */
const Fig = ({ k, v, sub }: { k: string; v: string; sub: string }) => <div><span><small>{k}</small><b>{v}</b><small>{sub}</small></span></div>;

/**
 * Discounts and free goods for one side. Every figure names where it came
 * from: a discount by kind and document, a free unit by why it was free and
 * where its cost went, so nothing on the page is a total without its lines.
 */
export async function DiscountReportView({ side, r, period, hrefFor, seeCost, branch, months = r.byMonth }: {
  side: Side; r: Report; period: Period; hrefFor: (k: string) => string;
  /** The branch picker, beside the period. */
  branch?: React.ReactNode;
  /** Without cost.view, what goods cost is not shown (a cashier sees quantities only). */
  seeCost: boolean;
  /** The month table: the period's own, or the last 12 months while one month is picked. */
  months?: Report["byMonth"];
}) {
  const tx = await getTranslations("discountReportView");
  const CATEGORY: Record<string, { label: string; tone: string; help: string }> = {
    WITH_SALE: { label: tx("catWithSale"), tone: TONE.WITH_SALE, help: tx("catWithSaleHelp") },
    STANDALONE: { label: tx("catStandalone"), tone: TONE.STANDALONE, help: tx("catStandaloneHelp") },
    FROM_SUPPLIER: { label: tx("catFromSupplier"), tone: TONE.FROM_SUPPLIER, help: tx("catFromSupplierHelp") },
    ALONE: { label: tx("catAlone"), tone: TONE.ALONE, help: tx("catAloneHelp") },
  };
  const cost = (v: number) => (seeCost ? money(v) : "—");
  const sales = side === "sales";
  const who = sales ? tx("customer") : tx("supplier");
  const t = r.totals;
  const gl = r.ledger[0];

  const discountRows: DataRow[] = [
    ...r.lines.map((l) => ({
      key: l.id,
      searchText: [l.doc_no, l.partner, l.item_code, l.item_name].join(" "),
      sort: { date: l.date, doc: l.doc_no, partner: l.partner, total: l.line_d + l.volume_d + l.invoice_d },
      node: (
        <tr>
          <td className="code">{shortDate(l.date)}</td>
          <td className="code"><Link href={`/documents/${l.document_id}`} style={{ color: "var(--link)" }}>{l.doc_no}</Link></td>
          <td className="wrap">{l.partner}</td>
          <td className="wrap sl-item"><b>{l.item_name}</b><small>{l.item_code}</small></td>
          <Qty l={l} />
          <td className="r">{dash(l.line_d)}</td>
          {sales && <td className="r">{dash(l.volume_d)}</td>}
          <td className="r">{dash(l.invoice_d)}</td>
          <td className="r">—</td>
          <td className="r"><strong>{money(l.line_d + l.volume_d + l.invoice_d)}</strong></td>
          <td className="wrap pl-muted">{sales ? tx("whereSales")
            : l.credited ? tx("whereGross") : tx("whereNet")}</td>
        </tr>
      ),
    })),
    ...r.notes.map((n) => ({
      key: n.document_id,
      searchText: [n.doc_no, n.partner, n.against, n.reason].join(" "),
      sort: { date: n.date, doc: n.doc_no, partner: n.partner, total: n.amount },
      node: (
        <tr>
          <td className="code">{shortDate(n.date)}</td>
          <td className="code"><Link href={`/documents/${n.document_id}`} style={{ color: "var(--link)" }}>{n.doc_no}</Link></td>
          <td className="wrap">{n.partner}</td>
          <td className="wrap">{n.reason}
            {n.against && <div className="pl-muted">{tx.rich("onDoc", { doc: n.against, a: (c) => <Link href={`/documents/${n.against_id}`} style={{ color: "var(--link)" }}>{c}</Link> })}</div>}</td>
          <td className="r">—</td>
          <td className="r">—</td>
          {sales && <td className="r">—</td>}
          <td className="r">—</td>
          <td className="r">{money(n.amount)}</td>
          <td className="r"><strong>{money(n.amount)}</strong></td>
          <td className="wrap pl-muted">{n.landed.map((x) => `${x.code} ${x.name} ${money(x.amount)}`).join(" · ")}</td>
        </tr>
      ),
    })),
  ];

  const freeRows: DataRow[] = r.free.map((f) => {
    const c = CATEGORY[f.category];
    return {
      key: f.id,
      searchText: [f.doc_no, f.partner, f.item_code, f.item_name, f.reason, c.label].join(" "),
      sort: { date: f.date, doc: f.doc_no, partner: f.partner, category: c.label, qty: f.qty, ...(seeCost ? { cost: f.cost } : {}) },
      node: (
        <tr>
          <td className="code">{shortDate(f.date)}</td>
          <td className="code"><Link href={`/documents/${f.document_id}`} style={{ color: "var(--link)" }}>{f.doc_no}</Link></td>
          <td className="wrap">{f.partner}</td>
          <td className="wrap sl-item"><b>{f.item_name}</b><small>{f.item_code}</small></td>
          <td><span className={`pill ${c.tone}`} title={c.help}>{c.label}</span></td>
          <td className="wrap">{f.reason}</td>
          <Qty l={f} />
          <td className="r">{cost(f.cost)}</td>
          {sales && <td className="wrap pl-muted">{seeCost ? f.charged_to ?? "—" : "—"}</td>}
          {sales && <td className="r">{f.revenue ? money(f.revenue) : "—"}</td>}
        </tr>
      ),
    };
  });

  return (
    <div className="sl">
      <div className="dg-bar">
        <div className="pl-strip-bar">{branch}<span className="pl-seg"><small>{tx("period")}</small><b>{period.label}</b></span></div>
        <PeriodPicker current={period} label="discounts" hrefFor={hrefFor} />
      </div>
      <section className="sl-eq" aria-label={tx("everyDiscount")}>
        <Fig k={sales ? tx("onInvoices") : tx("onBills")} v={money(t.onLines)} sub={sales ? tx("onInvoicesHint") : tx("onBillsHint")} />
        <Fig k={sales ? tx("afterSale") : tx("afterBilling")} v={money(t.afterwards)}
             sub={sales ? tx("creditNotesHint", { n: r.notes.length }) : tx("debitNotesHint", { n: r.notes.length })} />
        <Fig k={tx("totalDiscount")} v={money(t.total)}
             sub={t.grossOfDiscounted > 0 ? tx("pctOff", { pct: ((t.onLines / t.grossOfDiscounted) * 100).toFixed(1) }) : "—"} />
        <Fig k={tx("inLedger")} v={gl ? money((sales ? gl.v : -gl.v) || 0) : "—"}
             sub={`${gl ? `${gl.code} ${gl.name}` : tx("noAccount")}${!sales ? tx("ledgerHintPurchases") : t.waiting > 0.5 ? tx("ledgerWaiting", { amount: money(t.waiting) }) : ""}`} />
      </section>
      <section className="sl-eq" aria-label={tx("freeOfCharge")}>
        <Fig k={sales ? tx("freeGiven") : tx("freeReceived")} v={t.freeUnits || "0"} sub={tx("lines", { n: r.free.length })} />
        {sales ? (<>
          <Fig k={tx("freeWithSaleCost")} v={cost(t.freeWithSale)} sub={tx("inCostOfSales")} />
          <Fig k={tx("standaloneCost")} v={cost(t.freeStandalone)} sub={tx("inReasonAccount")} />
          <Fig k={tx("revenueToFree")} v={money(t.freeRevenue)} sub={tx("revenueToFreeHint")} />
        </>) : <Fig k={tx("costByFree")} v={cost(t.freeCost)} sub={tx("costByFreeHint")} />}
      </section>

      {months.length > 0 && (
        <section className="pl-main bal2">
            <div className="pl-head"><h2>{tx("byMonth")}</h2>
              <span className="page-sub">{period.month ? <Link href={hrefFor("12m")} scroll={false} style={{ color: "var(--link)" }}>{tx("showAllMonths")}</Link> : tx("pickMonth")}</span></div>
            <div className="tablewrap">
              <table className="pl-table">
                <thead><tr><th>{tx("colMonth")}</th><th className="r">{sales ? tx("colOnInvoices") : tx("colOnBills")}</th><th className="r">{tx("colAfterwards")}</th>
                  <th className="r">{tx("totalDiscount")}</th><th className="r">{tx("inLedger")}</th>
                  <th className="r">{tx("colFreeUnits")}</th><th className="r">{tx("colFreeCost")}</th></tr></thead>
                <tbody>
                  {months.map((m) => {
                    const on = period.month === m.month;
                    return (
                      <tr key={m.month} aria-current={on ? "true" : undefined} style={on ? { background: "var(--surface-2, rgba(0,0,0,.04))" } : undefined}>
                        <td><Link href={hrefFor(m.month)} scroll={false} style={{ color: "var(--link)", fontWeight: on ? 600 : undefined }}>{resolvePeriod(m.month).label}</Link></td>
                        <td className="r">{dash(m.onLines)}</td>
                        <td className="r">{dash(m.afterwards)}</td>
                        <td className="r"><strong>{dash(m.total)}</strong></td>
                        <td className="r">{dash(m.ledger)}</td>
                        <td className="r">{m.freeUnits || "—"}</td>
                        <td className="r">{m.freeCost ? cost(m.freeCost) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
                {months.length > 1 && (
                  <tfoot><tr><td>{tx("total")}</td>
                    <td className="r">{money(months.reduce((t, m) => t + m.onLines, 0))}</td>
                    <td className="r">{money(months.reduce((t, m) => t + m.afterwards, 0))}</td>
                    <td className="r"><strong>{money(months.reduce((t, m) => t + m.total, 0))}</strong></td>
                    <td className="r">{money(months.reduce((t, m) => t + m.ledger, 0))}</td>
                    <td />
                    <td className="r">{cost(months.reduce((t, m) => t + m.freeCost, 0))}</td></tr></tfoot>
                )}
              </table>
            </div>
        </section>
      )}

      {r.byPartner.length > 0 && (
        <section className="pl-main bal2">
            <div className="pl-head"><h2>{sales ? tx("byCustomer") : tx("bySupplier")}</h2><span className="page-sub">{tx("largestFirst")}</span></div>
            <div className="tablewrap">
              <table className="pl-table">
                <thead><tr><th>{who}</th><th className="r">{sales ? tx("colInvoices") : tx("colBills")}</th>
                  <th className="r">{sales ? tx("colOnInvoices") : tx("colOnBills")}</th><th className="r">{tx("colAfterwards")}</th>
                  <th className="r">{tx("total")}</th><th className="r">{tx("colRate")}</th></tr></thead>
                <tbody>
                  {r.byPartner.map((p) => (
                    <tr key={p.partner}>
                      <td className="wrap">{p.partner}</td>
                      <td className="r">{p.docs}</td>
                      <td className="r">{dash(p.onLines)}</td>
                      <td className="r">{dash(p.afterwards)}</td>
                      <td className="r"><strong>{money(p.total)}</strong></td>
                      <td className="r">{p.gross > 0 ? `${((p.onLines / p.gross) * 100).toFixed(1)}%` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        </section>
      )}

      <section className="pl-main bal2">
          <div className="pl-head"><h2>{tx("everyDiscount")}</h2><span className="page-sub">{tx("rows", { n: discountRows.length })}</span></div>
          <DataTable
            tableClassName="pl-table"
            rows={discountRows}
            emptyLabel={tx("noDiscounts")}
            searchPlaceholder={sales ? tx("searchCustomers") : tx("searchSuppliers")}
            defaultSort={{ key: "date", dir: "desc" }}
            columns={[
              { key: "date", label: tx("colDate"), sortable: true },
              { key: "doc", label: tx("colDocument"), sortable: true },
              { key: "partner", label: who, sortable: true },
              { key: "item", label: tx("colItemReason") },
              { key: "qty", label: tx("colQty"), align: "r" },
              { key: "line", label: tx("colLine"), align: "r" },
              ...(sales ? [{ key: "volume", label: tx("colVolume"), align: "r" as const }] : []),
              { key: "inv", label: sales ? tx("colInvoiceWide") : tx("colBillWide"), align: "r" },
              { key: "after", label: sales ? tx("afterSale") : tx("afterBilling"), align: "r" },
              { key: "total", label: tx("total"), sortable: true, align: "r" },
              { key: "where", label: tx("colWhere") },
            ]}
          />
      </section>

      <section className="pl-main bal2">
          <div className="pl-head"><h2>{tx("freeOfCharge")}</h2><span className="page-sub">{tx("lines", { n: freeRows.length })}</span></div>
          <DataTable
            tableClassName="pl-table"
            rows={freeRows}
            emptyLabel={tx("noFree")}
            searchPlaceholder={tx("searchFree")}
            defaultSort={{ key: "date", dir: "desc" }}
            columns={[
              { key: "date", label: tx("colDate"), sortable: true },
              { key: "doc", label: tx("colDocument"), sortable: true },
              { key: "partner", label: who, sortable: true },
              { key: "item", label: tx("colItem") },
              { key: "category", label: tx("colCategory"), sortable: true },
              { key: "reason", label: tx("colReason") },
              { key: "qty", label: tx("colQty"), sortable: true, align: "r" },
              { key: "cost", label: tx("colCost"), sortable: seeCost, align: "r" },
              ...(sales ? [{ key: "charged", label: tx("colCostWent") }, { key: "revenue", label: tx("colRevenueShare"), align: "r" as const }] : []),
            ]}
          />
      </section>
    </div>
  );
}
