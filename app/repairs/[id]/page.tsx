import { notFound } from "next/navigation";
import { TrailEnd } from "@/components/top-crumb";
import { RepairView } from "@/components/repair-view";
import { can, requirePermission } from "@/lib/auth";
import { allowedLocations, seenLocations } from "@/lib/branch-scope";
import { todayLocal } from "@/lib/format";
import { isUuid } from "@/lib/input";
import { channelsAt } from "@/lib/payment-channels";
import { getRepair, partsHere, technicians } from "@/lib/repairs";

export const metadata = { title: "Repair" };

export default async function RepairPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("sales.view");
  const { id } = await params;
  const ticket = isUuid(id) ? await getRepair(user.companyId, id, await seenLocations()) : null;
  if (!ticket) notFound();
  const mine = await allowedLocations(user), work = can(user, "pos.sell") && (!mine || mine.has(ticket.locationId));
  const [names, channels, parts] = work ? await Promise.all([technicians(user.companyId), channelsAt(user.companyId, ticket.locationId), ticket.invoice || ticket.state === "DONE" ? [] : partsHere(user.companyId, ticket.locationId)]) : [[], [], []];
  return <><TrailEnd steps={[{ label: ticket.no }]} /><RepairView ticket={ticket} names={names} channels={channels.filter((c) => c.accountId)} parts={parts} work={work} mayRefund={can(user, "sales.return")} canVoid={can(user, "documents.void")} today={todayLocal()} /></>;
}
