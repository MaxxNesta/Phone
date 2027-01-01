import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SellToService } from "@/components/sell-to-service";
import { requirePermission } from "@/lib/auth";
import { allowedLocations } from "@/lib/branch-scope";
import { todayLocal } from "@/lib/format";
import { partsToSell, servicePairs } from "@/lib/service-sales";

export const metadata = { title: "Sell to Service" };

/** One sale to Service, made by the shop its parts come from. */
export default async function NewServiceSale({ searchParams }: { searchParams: Promise<{ to?: string }> }) {
  const user = await requirePermission("pos.sell");
  const [{ to }, t, mine, all] = await Promise.all([searchParams, getTranslations("partsForService"), allowedLocations(user), servicePairs(user.companyId)]);
  const pairs = all.filter((p) => !mine || mine.has(p.fromId)), p = pairs.find((x) => x.serviceId === to) ?? pairs[0];
  if (!p) redirect("/sales/service");
  const names = { service: p.service, phone: p.phone };
  return <div className="gv rp"><header className="gv-head"><h1>{t("sell", names)}</h1><span className="rp-sub">{t("sellNote", names)}</span></header>
    <SellToService serviceId={p.serviceId} names={names} parts={await partsToSell(user.companyId, p)} today={todayLocal()} /></div>;
}
