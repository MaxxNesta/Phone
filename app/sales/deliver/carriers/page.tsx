import { getTranslations } from "next-intl/server";
import { can, requirePermission } from "@/lib/auth";
import { CouriersList, DriversList } from "@/components/drivers-list";
import { HelpHint } from "@/components/help-hint";

export async function generateMetadata() {
  const t = await getTranslations("drivers");
  return { title: t("carriers") };
}

/** Who carries deliveries, our own drivers and courier companies in one place (owner, 2026-12-30). Needs no Trips & map. */
export default async function Carriers() {
  const user = await requirePermission("partners.manage");
  const t = await getTranslations("drivers");
  return (
    <>
      <div className="pl-top">
        <div className="page-head"><h1>{t("carriers")}</h1><HelpHint label={t("carriers")}>{t("carriersLead")}</HelpHint></div>
      </div>
      <DriversList back="/sales/deliver/carriers" canEdit={can(user, "settings.manage")} />
      <CouriersList />
    </>
  );
}
