import {
  getCompany, getConsignmentAgreements, getConsignedStockOnHand,
  getOwnedStockForItems, getConsignmentSupplierChoices, getItems,
} from "@/lib/queries";
import { createConsignmentAgreement, addConsignmentAgreementLine, getFormData } from "@/lib/actions";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { allCategories } from "@/lib/tree";
import { todayLocal } from "@/lib/format";
import { consignmentSpace } from "@/lib/consignment-space";
import { ConsignmentHub } from "@/components/consignment-hub";
import { ConsignmentSpace } from "@/components/consignment-space";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("inventoryConsignment");
  return { title: t("metaTitle") };
}

/**
 * The consignment space (2026-12-08): the summary from the approved preview
 * on top, the agreements (what the shop pays each consignor per product,
 * with a new product made on the spot) below. Money only for those who may
 * see cost; paying only for those who may open payables.
 */
export default async function ConsignmentPage() {
  const user = await requirePermission("inventory.view");
  const c = await getTranslations("common");
  const t = await getTranslations("inventoryConsignment");
  const company = await getCompany();
  if (!company) return <div className="empty">{c("noCompany")}</div>;

  const locs = await seenLocations();
  const [space, agreements, consignedStock, suppliers, items, categories, { uoms }] = await Promise.all([
    consignmentSpace(company.id, locs, todayLocal().slice(0, 8) + "01"),
    getConsignmentAgreements(company.id) as any,
    getConsignedStockOnHand(company.id) as any,
    getConsignmentSupplierChoices(company.id) as any,
    getItems(company.id) as any,
    allCategories(company.id),
    getFormData(),
  ]);
  const itemIds = [...new Set(consignedStock.map((r: any) => r.item_id))] as string[];
  const ownedStock = (await getOwnedStockForItems(company.id, itemIds)) as any;

  return (
    <>
      <ConsignmentSpace consignors={space.consignors} month={space.month} weeks={space.weeks}
        seeMoney={can(user, "cost.view")} canPay={can(user, "accounting.view")} />
      <div id="agreements" className="csg csg-agreements">
        <section className="csg-card">
          <div className="csg-card-h"><span className="csg-card-t">{t("agreements")}</span>
            <span className="csg-sub">{t("agreementsSub")}</span></div>
          <ConsignmentHub
            agreementsOnly
            agreements={agreements}
            consignedStock={consignedStock}
            ownedStock={ownedStock}
            suppliers={suppliers}
            items={items.filter((i: any) => i.is_stocked)}
            categories={categories as any}
            uoms={uoms as any}
            createAgreementAction={createConsignmentAgreement}
            addLineAction={addConsignmentAgreementLine}
          />
        </section>
      </div>
    </>
  );
}
