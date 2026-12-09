import Link from "next/link";
import { money, shortDate } from "@/lib/format";
import { DataTable, type DataRow } from "@/components/data-table";
import { PeriodPicker } from "@/components/period-picker";
import { resolvePeriod, type Period } from "@/lib/period";
import type { discountReport, Side } from "@/lib/discount-report";
import { getTranslations } from "next-intl/server";

type Report = Awaited<ReturnType<typeof discountReport>>;

const dash = (v: number) => (v ? money(v) : "—");
const TONE: Record<string, string> = { WITH_SALE: "ok", STANDALONE: "warn", FROM_SUPPLIER: "posted" };

/**
 * Discounts and free goods for one side. Every figure names where it came
 * from: a discount by kind and document, a free unit by why it was free and
 * where its cost went, so nothing on the page is a total without its lines.
 */
export async function DiscountReportView({ side, r, period, hrefFor, seeCost, months = r.byMonth }: {
  side: Side; r: Report; period: Period; hrefFor: (k: string) => string;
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
          <td className="wrap">{l.item_name}<div className="subline">{l.item_code}</div></td>
          <td className="r">{dash(l.line_d)}</td>
          {sales && <td className="r">{dash(l.volume_d)}</td>}
          <td className="r">{dash(l.invoice_d)}</td>
          <td className="r">—</td>
          <td className="r"><strong>{money(l.line_d + l.volume_d + l.invoice_d)}</strong></td>
          <td className="wrap subline">{sales ? tx("whereSales")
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
            {n.against && <div className="subline">{tx.rich("onDoc", { doc: n.against, a: (c) => <Link href={`/documents/${n.against_id}`} style={{ color: "var(--link)" }}>{c}</Link> })}</div>}</td>
          <td className="r">—</td>
          {sales && <td className="r">—</td>}
          <td className="r">—</td>
          <td className="r">{money(n.amount)}</td>
          <td className="r"><strong>{money(n.amount)}</strong></td>
          <td className="wrap subline">{n.landed.map((x) => `${x.code} ${x.name} ${money(x.amount)}`).join(" · ")}</td>
        </tr>
      ),
    })),
  ];

  const freeRows: DataRow[] = r.free.map((f) => {
    const c = CATEGORY[f.category];
    return {
      key: f.id,
      searchText: [f.doc_no, f.partner, f.item_code, f.item_name, f.reason, c.label].join(" "),
      sort: { date: f.date, doc: f.doc_no, partner: f.partner, category: c.label, qty: f.qty, cost: f.cost },
      node: (
        <tr>
          <td className="code">{shortDate(f.date)}</td>
          <td className="code"><Link href={`/documents/${f.document_id}`} style={{ color: "var(--link)" }}>{f.doc_no}</Link></td>
          <td className="wrap">{f.partner}</td>
          <td className="wrap">{f.item_name}<div className="subline">{f.item_code}</div></td>
          <td><span className={`pill ${c.tone}`} title={c.help}>{c.label}</span></td>
          <td className="wrap">{f.reason}</td>
          <td className="r">{f.qty.toLocaleString("en-US")}</td>
          <td className="r">{cost(f.cost)}</td>
          {sales && <td className="wrap subline">{seeCost ? f.charged_to ?? "—" : "—"}</td>}
          {sales && <td className="r">{f.revenue ? money(f.revenue) : "—"}</td>}
        </tr>
      ),
    };
  });

  return (
    <>
      <section>
        <div className="card">
          <div className="card-head">
            <h2>{period.label}</h2>
            <PeriodPicker current={period} label="discounts" hrefFor={hrefFor} />
          </div>
          <div className="card-body">
            <div className="row">
              <div className="field">
                <label>{sales ? tx("onInvoices") : tx("onBills")}</label>
                <span className="fixedfield">{money(t.onLines)}</span>
                <span className="hint">{sales ? tx("onInvoicesHint") : tx("onBillsHint")}</span>
              </div>
              <div className="field">
                <label>{sales ? tx("afterSale") : tx("afterBilling")}</label>
                <span className="fixedfield">{money(t.afterwards)}</span>
                <span className="hint">{sales ? tx("creditNotesHint", { n: r.notes.length }) : tx("debitNotesHint", { n: r.notes.length })}</span>
              </div>
              <div className="field">
                <label>{tx("totalDiscount")}</label>
                <span className="fixedfield">{money(t.total)}</span>
                <span className="hint">{t.grossOfDiscounted > 0 ? tx("pctOff", { pct: ((t.onLines / t.grossOfDiscounted) * 100).toFixed(1) }) : "—"}</span>
              </div>
              <div className="field">
                <label>{tx("inLedger")}</label>
                <span className="fixedfield">{gl ? money(sales ? gl.v : -gl.v) : "—"}</span>
                <span className="hint">{gl ? `${gl.code} ${gl.name}` : tx("noAccount")}{sales
                  ? tx("ledgerHintSales")
                  : tx("ledgerHintPurchases")}</span>
              </div>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div className="field">
                <label>{sales ? tx("freeGiven") : tx("freeReceived")}</label>
                <span className="fixedfield">{t.freeQty.toLocaleString("en-US")}</span>
                <span className="hint">{tx("lines", { n: r.free.length })}</span>
              </div>
              {sales ? (<>
                <div className="field">
                  <label>{tx("freeWithSaleCost")}</label>
                  <span className="fixedfield">{cost(t.freeWithSale)}</span>
                  <span className="hint">{tx("inCostOfSales")}</span>
                </div>
                <div className="field">
                  <label>{tx("standaloneCost")}</label>
                  <span className="fixedfield">{cost(t.freeStandalone)}</span>
                  <span className="hint">{tx("inReasonAccount")}</span>
                </div>
                <div className="field">
                  <label>{tx("revenueToFree")}</label>
                  <span className="fixedfield">{money(t.freeRevenue)}</span>
                  <span className="hint">{tx("revenueToFreeHint")}</span>
                </div>
              </>) : (
                <div className="field">
                  <label>{tx("costByFree")}</label>
                  <span className="fixedfield">{cost(t.freeCost)}</span>
                  <span className="hint">{tx("costByFreeHint")}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {months.length > 0 && (
        <section>
          <div className="card">
            <div className="card-head"><h2>{tx("byMonth")}</h2>
              <span className="page-sub">{period.month ? <Link href={hrefFor("12m")} scroll={false} style={{ color: "var(--link)" }}>{tx("showAllMonths")}</Link> : tx("pickMonth")}</span></div>
            <div className="tablewrap">
              <table>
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
                        <td className="r">{m.freeQty ? m.freeQty.toLocaleString("en-US") : "—"}</td>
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
                    <td className="r">{months.reduce((t, m) => t + m.freeQty, 0).toLocaleString("en-US")}</td>
                    <td className="r">{cost(months.reduce((t, m) => t + m.freeCost, 0))}</td></tr></tfoot>
                )}
              </table>
            </div>
          </div>
        </section>
      )}

      {r.byPartner.length > 0 && (
        <section>
          <div className="card">
            <div className="card-head"><h2>{sales ? tx("byCustomer") : tx("bySupplier")}</h2><span className="page-sub">{tx("largestFirst")}</span></div>
            <div className="tablewrap">
              <table>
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
          </div>
        </section>
      )}

      <section>
        <div className="card">
          <div className="card-head"><h2>{tx("everyDiscount")}</h2><span className="page-sub">{tx("rows", { n: discountRows.length })}</span></div>
          <DataTable
            rows={discountRows}
            emptyLabel={tx("noDiscounts")}
            searchPlaceholder={sales ? tx("searchCustomers") : tx("searchSuppliers")}
            defaultSort={{ key: "date", dir: "desc" }}
            columns={[
              { key: "date", label: tx("colDate"), sortable: true },
              { key: "doc", label: tx("colDocument"), sortable: true },
              { key: "partner", label: who, sortable: true },
              { key: "item", label: tx("colItemReason") },
              { key: "line", label: tx("colLine"), align: "r" },
              ...(sales ? [{ key: "volume", label: tx("colVolume"), align: "r" as const }] : []),
              { key: "inv", label: sales ? tx("colInvoiceWide") : tx("colBillWide"), align: "r" },
              { key: "after", label: sales ? tx("afterSale") : tx("afterBilling"), align: "r" },
              { key: "total", label: tx("total"), sortable: true, align: "r" },
              { key: "where", label: tx("colWhere") },
            ]}
          />
        </div>
      </section>

      <section>
        <div className="card">
          <div className="card-head"><h2>{tx("freeOfCharge")}</h2><span className="page-sub">{tx("lines", { n: freeRows.length })}</span></div>
          <DataTable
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
              { key: "cost", label: tx("colCost"), sortable: true, align: "r" },
              ...(sales ? [{ key: "charged", label: tx("colCostWent") }, { key: "revenue", label: tx("colRevenueShare"), align: "r" as const }] : []),
            ]}
          />
        </div>
      </section>
    </>
  );
}
