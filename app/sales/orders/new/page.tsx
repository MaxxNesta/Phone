import { todayLocal } from "@/lib/format";
import { getFormData, createSalesOrder, saveInvoiceDraft } from "@/lib/actions";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { getUntouchedOpenOrders, getDocumentDraft, getCompany, getReservedQty } from "@/lib/queries";
import { OrderForm } from "@/components/order-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { DocHeading } from "@/components/doc-heading";
import { HelpHint } from "@/components/help-hint";
import { seenRows } from "@/lib/branch-scope";
import { getTranslations } from "next-intl/server";

export default async function NewSalesOrder({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string }>;
}) {
  const { draft: draftId } = await searchParams;
  const t = await getTranslations("salesOrdersNew");
  const tc = await getTranslations("common");
  const ti = await getTranslations("inventory");
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">{tc("noCompany")}</div>;
  const categories = await allCategories(co.id);
  const [awaiting, reserved] = await Promise.all([getUntouchedOpenOrders(co.id, "SALES_ORDER").then((r) => seenRows(r)), getReservedQty(co.id).then((r) => seenRows(r as never))]);
  const today = todayLocal();

  // Resuming an unfinished order. Gone meanwhile means a blank form, not an
  // error — the work is lost either way and a dead end helps nobody.
  const draftRow = draftId ? await getDocumentDraft(co.id, draftId) : null;
  const draft = draftRow
    ? {
        id: draftRow.id as string,
        state: String((draftRow.payload as Record<string, unknown>)?.draft_state ?? ""),
      }
    : null;

  if (d.customers.length === 0 || categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: t("salesOrders"), href: "/sales/orders" },
          { label: t("newOrder") },
        ]} />
        <div className="page-head">
          <h1>{t("newOrder")}</h1>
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
      <DocHeading back={{ href: "/sales/orders", label: t("backToOrders") }}
        trail={[{ label: t("salesOrders"), href: "/sales/orders" }]}
        title={t("newOrder")} status={draft ? "Draft" : t("statusNew")}>
        <HelpHint>
          {t("help")}
        </HelpHint>
      </DocHeading>

      <OrderForm
        kind="sales"
        action={createSalesOrder}
        saveDraft={saveInvoiceDraft}
        draft={draft}
        partners={d.customers as never}
        itemPrices={d.itemPrices as never}
        priceLevels={d.priceLevels as never}
        items={(d.items as { purchase_only?: boolean }[]).filter((i) => !i.purchase_only) as never}
        locations={d.locations as never}
        stockByLocation={await seenRows(d.stockByLocation as never) as never}
        reserved={reserved as never}
        categories={categories}
        uoms={d.uoms as never}
        today={today}
        awaiting={awaiting}
      />
    </>
  );
}
