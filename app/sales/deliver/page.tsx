import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { Truck, FileText, Clock, Plus } from "lucide-react";
import { money, shortDate } from "@/lib/db";
import {
  getCompany, getOpenSalesOrders, getPendingDeliveries, getStockByLocation,
  getDeliveryHistory, getOpenDeliveries,
} from "@/lib/queries";
import { sql } from "@/lib/db";
import { createDelivery, deliverPendingInvoice } from "@/lib/actions";
import { FulfillOrderForm } from "@/components/fulfill-order-form";
import { DeliverNowButton } from "@/components/deliver-now-button";
import { getTranslations } from "next-intl/server";
import { DataTable, type DataRow } from "@/components/data-table";
import {
  ErpBackCrumb, ErpPageHead, ErpSection, ErpSummary, type Summary,
} from "@/components/erp-worklist";

type Delivery = {
  id: string; doc_no: string | null; doc_date: string; status: string; reverses_document_id: string | null;
  gross_total: string; partner_name: string | null; location_code: string | null;
  source_id: string | null; source_no: string | null;
  line_count: number;
};

const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);

export default async function Deliver({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; open?: string }>;
}) {
  const { order, open } = await searchParams;
  const t = await getTranslations("salesDeliver");
  const tc = await getTranslations("common");
  /**
   * Only the deliveries that have gone out and never been billed.
   *
   * The dashboard counts these because they are goods given away: stock left,
   * cost of sale was booked, and no receivable was ever raised — so the
   * customer owes nothing, appears on no aging report, and nothing about the
   * books looks wrong. A count is only useful if clicking it lands on those
   * deliveries rather than on every delivery ever recorded.
   */
  const onlyUnbilled = open === "uninvoiced";
  /**
   * The mirror: invoices raised as “to deliver” whose goods never went out.
   * The customer owes the money and has nothing to show for it, which surfaces
   * as a complaint rather than as anything wrong in the ledger.
   */
  const onlyUndelivered = open === "undelivered";
  const focused = onlyUnbilled || onlyUndelivered;
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const [openLines, allPending, stockByLocation, history, stillToBill, focReasons] = await Promise.all([
    getOpenSalesOrders(company.id),
    getPendingDeliveries(company.id),
    getStockByLocation(company.id),
    getDeliveryHistory(company.id, await seenLocations()) as unknown as Promise<Delivery[]>,
    // What each delivery still has to bill, read off the same function the
    // invoice form offers from — and which counts an invoice naming the
    // delivery as well as a delivery line naming the invoice. Either bills it.
    getOpenDeliveries(company.id, null) as unknown as Promise<{ id: string }[]>,
    // Why units might leave free — a delivery can carry a giveaway alongside
    // what was ordered, and the reason decides where its cost lands.
    sql`select id, code, name from foc_reason
         where company_id = ${company.id} and applies_to = 'SALE' order by code`,
  ]);

  // Cash on delivery goes out from its own invoice, as parcels (0233), not from here.
  const pending = allPending.filter((p) => !p.ar_on_handover);

  const orders = new Map<string, {
    orderId: string; orderNo: string; partnerId: string; partnerName: string;
    locationId: string; locationCode: string | null; locationName: string | null;
    dueDate: string | null;
    lines: { lineId: string; itemId: string; itemCode: string; itemName: string;
             uomCode: string; remainingQty: number;
             enteredUom: string | null; conversionFactor: number }[];
  }>();
  for (const r of openLines as any[]) {
    if (!orders.has(r.order_id)) {
      orders.set(r.order_id, {
        orderId: r.order_id, orderNo: r.order_no, partnerId: r.partner_id,
        partnerName: r.partner_name, locationId: r.location_id,
        locationCode: r.location_code ?? null, locationName: r.location_name ?? null,
        dueDate: r.due_date ? String(r.due_date) : null,
        lines: [],
      });
    }
    orders.get(r.order_id)!.lines.push({
      lineId: r.line_id, itemId: r.item_id, itemCode: r.item_code, itemName: r.item_name,
      uomCode: r.uom_code, remainingQty: Number(r.remaining_qty),
      enteredUom: r.entered_uom_code ?? null, conversionFactor: Number(r.conversion_factor ?? 1),
    });
  }

  // A reversal and the document it cancels both stay out of the total (2026-11-29): counting
  // only POSTED ones took in the reversal's minus but not the original's plus.
  const posted = history.filter((d) => d.status === "POSTED" && !d.reverses_document_id);
  const deliveredValue = posted.reduce((s, d) => s + Number(d.gross_total), 0);
  const unbilled = new Set(stillToBill.map((d) => d.id));
  const notInvoiced = posted.filter((d) => unbilled.has(d.id)).length;

  /**
   * One order asked for by name — from its own document page, or from the row
   * above. The reader has already chosen; showing them the worklist again and
   * making them find it is the step this removes.
   */
  const chosen = order ? orders.get(order) : undefined;

  if (order) {
    return (
      <div className="erp-page">
        <ErpBackCrumb
          listHref="/sales/deliver"
          listLabel={t("deliveries")}
          doc={chosen ? { id: chosen.orderId, docNo: chosen.orderNo } : null}
          here={t("deliverGoods")}
        />

        {chosen ? (
          <>
            <ErpPageHead
              eyebrow={t("sales")}
              title={t("deliverAgainst", { no: chosen.orderNo })}
              lead={`${t("chosenLead", { partner: chosen.partnerName, n: chosen.lines.length })}${
                chosen.locationName ? ` · ${chosen.locationName}` : ""}`}
              action={
                orders.size > 1 ? (
                  <Link href="/sales/deliver" className="erp-hbtn">
                    {t("allOpenOrders", { n: orders.size })}
                  </Link>
                ) : null
              }
            />
            <FulfillOrderForm
              kind="sales"
              defaultOpen
              orderId={chosen.orderId}
              orderNo={chosen.orderNo}
              partnerName={chosen.partnerName}
              partnerId={chosen.partnerId}
              locationId={chosen.locationId}
              lines={chosen.lines}
              action={createDelivery}
              stockByLocation={stockByLocation as never}
              focReasons={focReasons as never}
            />
          </>
        ) : (
          <div className="empty">
            {t("nothingLeft")}{" "}
            <Link href="/sales/deliver" style={{ color: "var(--link)" }}>
              {t("seeOpen")}
            </Link>
          </div>
        )}
      </div>
    );
  }

  const awaiting: DataRow[] = [...orders.values()].map((o) => {
    const remaining = o.lines.reduce((s, l) => s + l.remainingQty, 0);
    const unit = o.lines[0]?.uomCode;
    const oneUnit = o.lines.every((l) => l.uomCode === unit);
    return {
      key: o.orderId,
      searchText: [o.orderNo, o.partnerName, o.locationCode].filter(Boolean).join(" "),
      facet: { warehouse: o.locationCode ?? "" },
      sort: {
        order_no: o.orderNo,
        partner_name: o.partnerName ?? "",
        due_date: toTime(o.dueDate),
        remaining,
      },
      node: (
        <tr>
          <td>
            <Link href={`/documents/${o.orderId}`} className="code"
                  style={{ color: "var(--link)" }}>{o.orderNo}</Link>
            <span className="erp-row-sub">
              {t("linesAwaiting", { n: o.lines.length })}
            </span>
          </td>
          <td className="wrap">{o.partnerName ?? "—"}</td>
          <td className="code">{o.dueDate ? shortDate(o.dueDate) : "—"}</td>
          <td className="wrap">{o.locationName ?? o.locationCode ?? "—"}</td>
          <td className="r">
            {/* The quantity itself. One number only when the lines share a
                unit — 40 CTN + 12 PCS is not 52 of anything. */}
            {oneUnit ? `${money(remaining)}${unit ? ` ${unit}` : ""}` : t("nLines", { n: o.lines.length })}
          </td>
          <td className="tight">
            <Link href={`/sales/deliver?order=${o.orderId}`} className="btn primary">
              {t("deliverGoods")}
            </Link>
          </td>
        </tr>
      ),
    };
  });

  const warehouses = [...new Map(
    [...orders.values()]
      .filter((o) => o.locationCode)
      .map((o) => [o.locationCode!, o.locationName ?? o.locationCode!])
  ).entries()].map(([value, label]) => ({ value, label }));

  const shown = onlyUnbilled
    ? history.filter((d) => d.status === "POSTED" && unbilled.has(d.id))
    : history;

  const rows: DataRow[] = shown.map((d) => {
    const voided = d.status !== "POSTED";
    const short = unbilled.has(d.id);
    return {
      key: d.id,
      searchText: [d.doc_no, d.partner_name, d.source_no, d.location_code]
        .filter(Boolean).join(" "),
      facet: { status: voided ? "voided" : short ? "awaiting" : "invoiced" },
      sort: {
        doc_no: d.doc_no ?? "",
        doc_date: toTime(d.doc_date),
        partner_name: d.partner_name ?? "",
        location_code: d.location_code ?? "",
        source_no: d.source_no ?? "",
        gross_total: Number(d.gross_total),
        invoiced: voided ? 2 : short ? 1 : 0,
      },
      node: (
        <tr className="link">
          <td className="code">
            <Link href={`/documents/${d.id}`} style={{ color: "var(--link)" }}>
              {d.doc_no ?? t("draft")}
            </Link>
          </td>
          <td className="code">{shortDate(d.doc_date)}</td>
          <td className="wrap">{d.partner_name ?? "—"}</td>
          <td className="code">{d.location_code ?? "—"}</td>
          <td className="code">
            {d.source_no ? (
              <Link href={`/documents/${d.source_id}`} style={{ color: "inherit" }}>
                {d.source_no}
              </Link>
            ) : (
              <span style={{ color: "var(--muted)" }}>{t("noOrder")}</span>
            )}
          </td>
          <td className="r">{money(d.gross_total)}</td>
          <td>
            {voided ? (
              <span className="pill draft">{t("voided")}</span>
            ) : short ? (
              <span className="pill warn">{t("awaitingInvoice")}</span>
            ) : (
              <span className="pill ok">{t("fullyInvoiced")}</span>
            )}
          </td>
        </tr>
      ),
    };
  });

  const summary: Summary[] = [
    {
      icon: Truck,
      label: t("deliveredValue"),
      value: `${company.base_currency} ${money(deliveredValue)}`,
      note: t("nPosted", { n: posted.length }),
    },
    {
      icon: FileText,
      label: t("awaitingSalesInvoice"),
      value: String(notInvoiced),
      note: t(notInvoiced === 1 ? "notBilledOne" : "notBilledMany"),
      tone: notInvoiced > 0 ? "warn" : undefined,
    },
    {
      icon: Clock,
      label: t("invoicedNotDelivered"),
      value: String(pending.length),
      note: t(pending.length === 1 ? "toDeliverOne" : "toDeliverMany"),
      tone: pending.length > 0 ? "warn" : undefined,
    },
  ];

  return (
    <div className="erp-page">
      <ErpPageHead
        eyebrow={t("delivery")}
        title={t("deliveries")}
        lead={
          onlyUnbilled ? t("leadUnbilled")
          : onlyUndelivered ? t("leadUndelivered")
          : t("leadAll")}
        action={<Link href="/sales/deliver/parcels" className="erp-hbtn"><Truck size={15} aria-hidden="true" /> {t("parcelsOut")}</Link>}
      />

      {!focused && (
        <ErpSection
          title={t("ordersAwaiting")}
          count={orders.size}
          lead={t("chooseOrder")}
          action={
            <Link href="/sales/deliver/new" className="erp-hbtn">
              <Plus size={15} aria-hidden="true" /> {t("deliverWithout")}
            </Link>
          }
          foot={
            orders.size > 0
              ? <span>{t("checkQty")}</span>
              : undefined
          }
        >
          {orders.size === 0 ? (
            <div className="empty">
              {t.rich("nothingOutstanding", {
                new: (c) => <Link href="/sales/orders/new" style={{ color: "var(--link)" }}>{c}</Link>,
                without: (c) => <Link href="/sales/deliver/new" style={{ color: "var(--link)" }}>{c}</Link>,
              })}
            </div>
          ) : (
            <DataTable
              rows={awaiting}
              columns={[
                { key: "order_no", label: t("colSalesOrder"), sortable: true },
                { key: "partner_name", label: t("colCustomer"), sortable: true },
                { key: "due_date", label: t("colPromisedBy"), sortable: true },
                { key: "warehouse", label: t("colWarehouse") },
                { key: "remaining", label: t("colRemaining"), sortable: true, align: "r" as const },
                { key: "action", label: t("colAction") },
              ]}
              filters={[{ key: "warehouse", allLabel: t("allWarehouses"), options: warehouses }]}
              searchPlaceholder={t("searchOrders")}
              defaultSort={{ key: "due_date", dir: "asc" }}
              emptyLabel={t("noOrderMatch")}
            />
          )}
        </ErpSection>
      )}

      {/* Invoices raised before the goods went out. The purchase side has no
          equivalent — a bill arriving before its goods is a GR/IR balance,
          not a queue of things to do — so this card is sales-only. */}
      {pending.length > 0 && !onlyUnbilled && (
        <ErpSection
          title={onlyUndelivered ? t("invoicedNotYet") : t("invoicedWaiting")}
          count={pending.length}
          lead={onlyUndelivered
            ? t("leadPendingFocused")
            : t("leadPending")}
          foot={onlyUndelivered
            ? <Link href="/sales/deliver">{t("showWhole")}</Link>
            : undefined}
        >
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>{t("colInvoice")}</th><th>{t("colCustomer")}</th><th>{t("colDate")}</th><th className="r">{t("colLines")}</th><th /></tr>
              </thead>
              <tbody>
                {(pending as any[]).map((p) => (
                  <tr key={p.id}>
                    <td className="code">
                      <Link href={`/documents/${p.id}`} style={{ color: "var(--link)" }}>{p.doc_no}</Link>
                    </td>
                    <td className="wrap">{p.partner_name}</td>
                    <td className="code">{shortDate(p.doc_date)}</td>
                    <td className="r">{p.lines}</td>
                    <td className="tight">
                      <DeliverNowButton invoiceId={p.id} action={deliverPendingInvoice} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ErpSection>
      )}

      <ErpSection title={t("deliverySummary")}>
        <ErpSummary stats={summary} />
      </ErpSection>

      {!onlyUndelivered && (
        <ErpSection
          title={onlyUnbilled ? t("deliveredNotInvoiced") : t("deliveryHistory")}
          lead={onlyUnbilled
            ? t("leadHistoryUnbilled")
            : t("leadHistory")}
          foot={
            onlyUnbilled ? (
              <>
                <span>
                  {t("awaitingAnInvoice", { n: rows.length })}
                </span>
                <Link href="/sales/deliver">{t("showEvery")}</Link>
              </>
            ) : posted.length > 0 ? (
              <>
                <span>{t("nPosted", { n: posted.length })}</span>
                <span>{t.rich("totalAmount", { amount: `${company.base_currency} ${money(deliveredValue)}`, b: (c) => <strong>{c}</strong> })}</span>
              </>
            ) : undefined
          }
        >
          <DataTable
            rows={rows}
            columns={[
              { key: "doc_no", label: t("colDelivery"), sortable: true },
              { key: "doc_date", label: t("colDeliveredDate"), sortable: true },
              { key: "partner_name", label: t("colCustomer"), sortable: true },
              { key: "location_code", label: t("colWarehouse"), sortable: true },
              { key: "source_no", label: t("colSource"), sortable: true },
              { key: "gross_total", label: t("colValue", { currency: String(company.base_currency) }),
                sortable: true, align: "r" as const },
              { key: "invoiced", label: t("colInvoiceStatus"), sortable: true },
            ]}
            filters={[{
              key: "status",
              allLabel: t("allStatuses"),
              options: [
                { value: "invoiced", label: t("fullyInvoiced") },
                { value: "awaiting", label: t("awaitingInvoice") },
                { value: "voided", label: t("voided") },
              ],
            }]}
            searchPlaceholder={t("searchDeliveries")}
            defaultSort={{ key: "doc_date", dir: "desc" }}
            emptyLabel={t("nothingDelivered")}
          />
        </ErpSection>
      )}
    </div>
  );
}
