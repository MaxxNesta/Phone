import { getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { DriversList } from "@/components/drivers-list";
import { HelpHint } from "@/components/help-hint";

/** The same drivers as Delivery > Drivers & couriers, here with their trips and the way to connect a phone. */
export default async function Drivers() {
  await requirePermission("settings.manage");
  const t = await getTranslations("drivers");
  return (
    <>
      <div className="pl-top">
        <div className="page-head"><h1>{t("title")}</h1><HelpHint label={t("title")}>{t("leadTrips")}</HelpHint></div>
      </div>
      <DriversList back="/logistics/drivers" trips canEdit />
    </>
  );
}
