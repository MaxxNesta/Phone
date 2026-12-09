import { todayLocal } from "@/lib/format";
import { seenLocations, seenRows } from "@/lib/branch-scope";
import { getCompany, getConsignedStockOnHand, getPartners, getLocations } from "@/lib/queries";
import { createConsignmentSale } from "@/lib/actions";
import { ConsignmentSaleForm } from "@/components/consignment-sale-form";
import { getTranslations } from "next-intl/server";

export default async function ConsignmentSalePage() {
  const tc = await getTranslations("common");
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const [batches, partners, allLocations] = await Promise.all([
    getConsignedStockOnHand(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as any,
    getPartners(company.id) as any,
    getLocations(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[], "id")) as any,
  ]);

  const customers = partners.filter((p: any) => p.is_customer);
  const locations = allLocations.filter((l: any) => l.is_stock_location);
  const today = todayLocal();

  return (
    <ConsignmentSaleForm
      allBatches={batches}
      customers={customers}
      locations={locations}
      today={today}
      action={createConsignmentSale}
    />
  );
}
