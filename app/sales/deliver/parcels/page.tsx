import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { seenLocations } from "@/lib/branch-scope";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { deliveryBoard, deliveryCash, whenOf, type Stage } from "@/lib/delivery-board";
import { boardTools } from "@/lib/delivery-tools";
import { money } from "@/lib/db";
import { collectTotal } from "@/lib/cod";
import { HelpHint } from "@/components/help-hint";
import { ParcelsBoard } from "@/components/parcels-board";

export async function generateMetadata() {
  return { title: (await getTranslations("salesDeliverParcels"))("title") };
}

/** The names the old page's tabs had, still in links and bookmarks. */
const TAB: Record<string, Stage> = { out: "ROAD", waiting: "WAITING", retry: "RETRY", returning: "BACK" };

/**
 * Every parcel and delivery today (2026-12-27): what waits in the warehouse,
 * what each driver and courier is carrying, what they are to collect, and who
 * holds the money after. Everything is done from here.
 */
export default async function ParcelsOut({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requirePermission("sales.view");
  const [t, s, d, { tab }, company, seen] = await Promise.all([getTranslations("deliveryBoard"), getTranslations("salesDeliverParcels"), getTranslations("driverCash"), searchParams, getCompany(), seenLocations()]);
  const [rows, cash, tools] = await Promise.all([deliveryBoard(user.companyId, seen), deliveryCash(user.companyId, seen), boardTools(user)]);
  // Many stops for one driver: a trip (Logistics, in Standard and up).
  const trips = hasModule(company as never, "logistics") && can(user, "settings.manage");
  const open = rows.flatMap((r) => (r.parcel && (r.stage === "ROAD" || r.stage === "RETRY") ? [r.parcel] : []));
  return (
    <div className="dv">
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{t("lead", { waiting: rows.filter((r) => r.stage === "WAITING").length, road: rows.filter((r) => r.stage === "ROAD").length, collect: money(collectTotal(open)) })}</span>
          <h1>{s("title")}</h1><HelpHint label={s("title")}>{t("help")}</HelpHint>
        </div>
        <span className="iv-head-acts">
          <Link href="/sales/deliver/picking" className="pl-ghost ci-btn">{s("pickingLists")}</Link>
          <Link href="/sales/deliver" className="pl-ghost ci-btn">{s("deliveries")}</Link>
          <Link href="/receivables/drivers" className="pl-ghost ci-btn">{d("title")}</Link>
          {trips && <Link href="/logistics/trips/new" className="pl-export">{s("planTrip")}</Link>}
        </span>
      </div>
      <ParcelsBoard rows={rows} cash={cash} tools={tools} nowMin={whenOf(new Date()).min} first={tab ? TAB[tab] ?? null : null} />
    </div>
  );
}
