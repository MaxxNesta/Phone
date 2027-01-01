import { todayLocal } from "@/lib/format";
import { getFormData, createSalesInvoice, saveInvoiceDraft } from "@/lib/actions";
import { ordersAndDeliveriesOn, unitPacksOn } from "@/lib/features";
import { getOpenDeliveries, getOwnershipMap, getOpenOrdersAwaitingGoods, getDocumentDraft, getAdvanceTotals, getPickOrder, getReservedQty } from "@/lib/queries";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { SalesVoucher } from "@/components/sales-voucher";
import { channelsFor } from "@/lib/payment-channels";
import { getCompany } from "@/lib/queries";
import { can, requireUser } from "@/lib/auth";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";
import { DocHeading } from "@/components/doc-heading";
import { seenRows } from "@/lib/branch-scope";
import { getTranslations } from "next-intl/server";

export default async function NewSalesInvoice({
  searchParams,
}: {
  searchParams: Promise<{ delivery_id?: string; draft?: string; order?: string; customer?: string; item?: string }>;
}) {
  const { delivery_id, draft: draftId, order: orderId, customer: customerId, item: itemId } = await searchParams;
  const t = await getTranslations("salesNew");
  const ti = await getTranslations("inventory");
  const d = await getFormData();
  const company = await getCompany();
  // How money taken now is paid, as each location's branch maps it.
  const channels = company ? Object.fromEntries(await channelsFor(company.id, (d.locations as unknown as { id: string }[]).map((l) => l.id))) : {};
  const [co] = await sql`select id, base_currency, retail_mode, features from company order by created_at limit 1`;
  const categories = await allCategories(co.id);
  const deliveries = await seenRows(await getOpenDeliveries(co.id) as unknown as Record<string, unknown>[]);
  // Same as the purchase side: billed from one delivery, the crumb names it.
  const from = delivery_id
    ? (deliveries as unknown as { id: string; doc_no: string }[]).find((d) => d.id === delivery_id)
    : undefined;
  const [awaiting, reserved] = await Promise.all([getOpenOrdersAwaitingGoods(co.id, "SALES_ORDER").then((r) => seenRows(r)), getReservedQty(co.id).then((r) => seenRows(r as never))]);
  // Whose goods are on the shelf. A Take Now invoice moves stock, so the line
  // has to be able to say which pool it came out of.
  const ownership = await getOwnershipMap(co.id);
  // The batches on each shelf, for choosing which ones a sale takes.
  const pickLayers = unitPacksOn(company) ? await getPickOrder(co.id) : [];
  const today = todayLocal();

  // Resuming an unfinished voucher. A draft deleted meanwhile opens a blank
  // form rather than an error — the work is gone either way, and a dead end
  // helps nobody.
  const draftRow = draftId ? await getDocumentDraft(co.id, draftId) : null;
  const draft = draftRow
    ? {
        id: draftRow.id as string,
        state: String((draftRow.payload as Record<string, unknown>)?.draft_state ?? ""),
      }
    : null;

  // Items are deliberately not required: a product can be created from the
  // voucher itself. A category is, since nothing unclassified may enter stock.
  if (d.customers.length === 0 || categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: t("salesInvoices"), href: "/sales/invoices" },
          { label: t("salesVoucher") },
        ]} />
        <div className="page-head">
          <h1>{t("salesVoucher")}</h1>
        </div>
        <div className="alert">
          {d.customers.length === 0 && <div>{t("noCustomers")}</div>}
          {categories.length === 0 && (
            <div>
              {t("noCategories")}
            </div>
          )}
          {d.locations.length === 0 && <div>{ti("noLocation")}</div>}
        </div>
      </>
    );
  }

  return (
    <>

      <SalesVoucher
        heading={{
          back: from
            ? { href: `/documents/${from.id}`, label: t("backTo", { no: from.doc_no }) }
            : { href: "/sales/invoices", label: t("backToInvoices") },
          trail: [
            { label: t("salesInvoices"), href: "/sales/invoices" },
            ...(from ? [{ label: from.doc_no, href: `/documents/${from.id}` }] : []),
          ],
          title: t("newInvoice"), status: draft ? "Draft" : t("statusNew"),
          help: (
            <HelpHint>
              {t("help")}
            </HelpHint>
          ),
        }}
        retail={Boolean((co as { retail_mode?: boolean }).retail_mode)}
        fulfilment={ordersAndDeliveriesOn(co as { retail_mode?: boolean })}
        canGiveFree={can(await requireUser(), "inventory.manage")}
        initialOrderId={orderId ?? null}
        initialCustomerId={customerId ?? null}
        initialItemId={itemId ?? null}
        baskets={(await sql`select id from gift_basket where company_id = ${co.id}`).map((b) => b.id as string)}
        action={createSalesInvoice}
        saveDraft={saveInvoiceDraft}
        draft={draft}
        ownership={ownership.consigned as never}
        pickLayers={pickLayers as never}
        consignmentFirst={(company as { consignment_sell_first?: "CONSIGNOR" | "OWN" } | null)?.consignment_sell_first ?? "CONSIGNOR"}
        customers={d.customers as never}
        items={(d.items as { purchase_only?: boolean }[]).filter((i) => !i.purchase_only) as never}
        locations={d.locations as never}
        salesmen={d.salesmen as never}
        couriers={(await sql`select id, name from business_partner where company_id = ${co.id} and is_courier and is_active order by name`) as never}
        drivers={(await sql`select id, name from driver where company_id = ${co.id} and is_active order by name`) as never}
        cashAccounts={d.cashAccounts as never}
        channels={channels}
        promotions={d.promotions as never}
        volumeDiscounts={d.volumeDiscounts as never}
        currencyScale={d.currencyScale}
        currency={co.base_currency as string}
        focReasons={d.focReasons as never}
        taxCodes={d.taxCodes as never}
        customerCredit={d.customerCredit as never}
        advances={company ? await getAdvanceTotals(company.id, "CUSTOMER_RECEIPT") : {}}
        openInvoices={d.openInvoices as never}
        stockByLocation={await seenRows(d.stockByLocation as never) as never}
        reserved={reserved as never}
        itemPrices={d.itemPrices as never}
        priceLevels={d.priceLevels as never}
        categories={categories}
        uoms={d.uoms as never}
        nextInvoiceNo={d.nextInvoiceNo}
        today={today}
        deliveries={deliveries as never}
        initialDeliveryId={delivery_id}
        awaiting={awaiting}
      />
    </>
  );
}
