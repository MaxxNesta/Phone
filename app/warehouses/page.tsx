import { getCompany, getLocations } from "@/lib/queries";
import { createLocation, updateLocation, deleteLocation, deactivateLocation, activateLocation, setRepairPlaces, setRepairs } from "@/lib/actions";
import { AddLocationForm } from "@/components/location-form";
import { LocationTree, type TreeLocation } from "@/components/location-tree";
import { HelpHint } from "@/components/help-hint";
import { FeatureSwitch } from "@/components/feature-switch";
import { can, currentUser } from "@/lib/auth";
import { repairsOn, type CompanyFeatures } from "@/lib/features";
import { outPlaces } from "@/lib/give-out";
import { RepairPlaces } from "@/components/repair-places";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";

/**
 * Branches and the warehouses inside them, drawn as a connected tree: one
 * panel per branch, its warehouses hanging from it, each warehouse's
 * quarantine bin below that (2026-12-10). Branches and warehouses are not
 * limited by package, so no count against a limit is shown.
 */
export default async function Warehouses() {
  const company = await getCompany();
  const l = await getTranslations("locations");
  const c = await getTranslations("common");
  const r = await getTranslations("repairs");
  if (!company) return <div className="empty">{c("noCompany")}</div>;

  const [locations, levels] = await Promise.all([
    getLocations(company.id) as unknown as Promise<TreeLocation[]>,
    // The price lists a branch can sell from (0286), the sale price first (the POS's order, lib/phone.ts RETAIL_PRICE).
    sql`select id, name from price_level where company_id = ${company.id}
         order by (code = 'RETAIL') desc, sort_order, code` as unknown as Promise<{ id: string; name: string }[]>,
  ]);
  const user = await currentUser(), canSet = can(user, "settings.manage");
  const counters = user && canSet && repairsOn(company) ? await outPlaces(user) : [];
  const offices = locations.filter((x) => !x.is_stock_location).map((x) => ({ ...x, depth: 0 }));

  return (
    <>
      <div className="page-head hero">
        <h1>{l("title")}</h1>
        <HelpHint>
          Branches and the warehouses inside them, shown as one tree. A
          branch is a site that doesn&rsquo;t hold stock itself; each one can
          hold many warehouses, and every warehouse belongs to a single
          branch. Stock lives in warehouses, and the branch it rolls up to is
          what the branch-by-branch financial reports are grouped by.
        </HelpHint>
        <p className="page-sub">{l("sub")}</p>
      </div>

      <AddLocationForm action={createLocation} locations={offices} initialKind="office" />

      {canSet && (
        <FeatureSwitch on={repairsOn(company)} action={setRepairs} title={r("switchTitle")}>{r("switchNote")}</FeatureSwitch>
      )}
      {new Set(counters.map((p) => p.branchId)).size > 1 && <RepairPlaces places={counters} at={(company.features as CompanyFeatures | null)?.repairs_at ?? {}} action={setRepairPlaces} />}

      <LocationTree locations={locations} levels={levels}
        actions={{ create: createLocation, update: updateLocation, remove: deleteLocation, deactivate: deactivateLocation, activate: activateLocation }} />
    </>
  );
}
