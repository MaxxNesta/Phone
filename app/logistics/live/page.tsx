import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { liveBoard } from "@/lib/logistics";
import { LiveMap } from "@/components/live-map";

export const metadata = { title: "Live map" };

/** Where every driver is now, today's trips and the road each has taken. */
export default async function LivePage() {
  const user = await requirePermission("settings.manage");
  const company = await getCompany();
  if (!company || !hasModule(company, "logistics")) redirect("/logistics");
  const board = await liveBoard(user.companyId);
  return <LiveMap initial={JSON.parse(JSON.stringify(board))} />;
}
