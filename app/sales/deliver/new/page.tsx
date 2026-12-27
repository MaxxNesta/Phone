import { todayLocal } from "@/lib/format";
import Link from "next/link";
import { getFormData, createDelivery } from "@/lib/actions";
import {
  getOpenSalesOrders, getStockByLocation, getOwnershipMap,
  getInvoiceDeliveryContext, getRelatedDocuments, getPickOrder, getCompany } from "@/lib/queries";
import { DeliverAgainstInvoice } from "@/components/deliver-against-invoice";
import { RelatedDocumentsPanel } from "@/components/related-documents";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { DeliveryForm } from "@/components/delivery-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";
import { DocHeading } from "@/components/doc-heading";
import { getTranslations } from "next-intl/server";
import { unitPacksOn } from "@/lib/features";
import { packsOfItems } from "@/lib/item-packs";
import { seenLocations, seenRows } from "@/lib/branch-scope";

export default async function NewDelivery({
  searchParams,
}: {
  searchParams?: Promise<{ match_invoice_id?: string }>;
}) {
  const { match_invoice_id } = (await searchParams) ?? {};
  const t = await getTranslations("salesDeliverNew");
  const tc = await getTranslations("common");
  const ti = await getTranslations("inventory");
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">{tc("noCompany")}</div>;

  /**
   * An invoice was chosen before this page opened, so the page is about that
   * invoice — the mirror of receiving against a bill, and for the same
   * reason: the first question has already been answered and asking it again
   * is what made the screen hard to read.
   */
  if (match_invoice_id) {
    const invoice = await getInvoiceDeliveryContext(co.id, match_invoice_id);
    const seen = await seenLocations();
    // Another branch's invoice is not this person's to deliver: the plain form opens.
    if (invoice && (!seen || seen.includes(invoice.locationId as string))) {
      const related = await getRelatedDocuments(invoice.id);
      const orderId = invoice.lines.find((l) => l.orderId)?.orderId ?? null;
      const inPacks = unitPacksOn(co);
      const [pickLayers, packs] = inPacks
        ? await Promise.all([getPickOrder(co.id), packsOfItems([...new Set(invoice.lines.map((l) => l.itemId as string))])])
        : [[], new Map() as Awaited<ReturnType<typeof packsOfItems>>];
      return (
        <DeliverAgainstInvoice
          action={createDelivery}
          invoice={invoice as never}
          today={todayLocal()}
          related={<RelatedDocumentsPanel related={related} />}
          pickLayers={pickLayers as never}
          packs={Object.fromEntries([...packs].map(([id, p]) => [id, p.packs]))}
          backHref={orderId ? `/documents/${orderId}` : `/documents/${invoice.id}`}
          backLabel={orderId ? t("backToOrder") : t("backToInvoice")}
        />
      );
    }
  }
  const [categories, openOrders, stockByLocation, focReasons, ownership, pickLayers] = await Promise.all([
    allCategories(co.id),
    getOpenSalesOrders(co.id).then((r) => seenRows(r as never)),
    getStockByLocation(co.id).then((r) => seenRows(r as never)),
    sql`select id, code, name from foc_reason where company_id = ${co.id} and applies_to = 'SALE' order by code`,
    // Consigned stock on hand, so the line can offer whose goods it is
    // issuing. Owned and consigned sit in the same warehouse and nothing
    // about the shelf tells them apart.
    getOwnershipMap(co.id),
    // Which lots an issue would take, in the engine's own order, so the form
    // can name the batch before the goods are picked.
    getPickOrder(co.id),
  ]);
  const today = todayLocal();

  if (d.customers.length === 0 || categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: t("deliveries"), href: "/sales/deliver" },
          { label: t("deliverGoods") },
        ]} />
        <div className="page-head">
          <h1>{t("deliverGoods")}</h1>
        </div>
        <div className="alert">
          {d.customers.length === 0 && <div>{t("noCustomers")}</div>}
          {categories.length === 0 && <div>{ti("noCategoriesFirst")}</div>}
          {d.locations.length === 0 && <div>{ti("noLocation")}</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <DocHeading back={{ href: "/sales/deliver", label: t("backToDeliveries") }}
        trail={[{ label: t("deliveries"), href: "/sales/deliver" }]}
        title={t("newDelivery")} status={t("statusNew")}>
        <HelpHint>
          {t("help")}
        </HelpHint>
      </DocHeading>

      <DeliveryForm
        action={createDelivery}
        customers={d.customers as never}
        items={(d.items as { purchase_only?: boolean }[]).filter((i) => !i.purchase_only) as never}
        locations={d.locations as never}
        categories={categories}
        uoms={d.uoms as never}
        stockByLocation={stockByLocation as never}
        focReasons={focReasons as never}
        openOrders={openOrders as never}
        ownership={ownership.consigned as never}
        pickLayers={pickLayers as never}
        today={today}
      />
    </>
  );
}
