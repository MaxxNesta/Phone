import { getTranslations } from "next-intl/server";
import { TakeInForm } from "@/components/repair-form";
import { can, requirePermission } from "@/lib/auth";
import { channelsFor } from "@/lib/payment-channels";
import { lastPlace, repairPlaces, technicians } from "@/lib/repairs";

export const metadata = { title: "Take in a phone" };

export default async function TakeInPage() {
  const user = await requirePermission("pos.sell");
  const [t, places, last, names] = await Promise.all([getTranslations("repairs"), repairPlaces(user), lastPlace(user.companyId, user.id), technicians(user.companyId)]);
  if (!places.length) return <div className="empty">{t("noPlace")}</div>;
  // Where they last took a phone in, or else where they work: Service has its own warehouse, and nobody picks it every time.
  const first = (p: (typeof places)[number]) => (p.id === last ? 2 : p.branchId === user.branchId ? 1 : 0);
  const at = [...places].sort((a, b) => first(b) - first(a));
  const channels = await channelsFor(user.companyId, at.map((p) => p.id));
  return <div className="gv"><TakeInForm names={names} places={at} channels={Object.fromEntries(channels)} canAdd={can(user, "partners.manage")} /></div>;
}
