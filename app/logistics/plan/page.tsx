import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { plannerData } from "@/lib/logistics";
import { RoutePlanner } from "@/components/route-planner";

export const metadata = { title: "Route planner" };

/** Plan a trip on the street map: pick customers or drop pins, find the shortest loop, save it as a trip. */
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ trip?: string }> }) {
  const user = await requirePermission("settings.manage");
  const company = await getCompany();
  if (!company || !hasModule(company, "logistics")) redirect("/logistics");
  const [data, sp] = await Promise.all([plannerData(user.companyId), searchParams]);
  // Keyed by the trip: after a save the address names it, and the planner starts again from it.
  return <RoutePlanner key={sp.trip ?? "new"} data={JSON.parse(JSON.stringify(data))} tripId={sp.trip ?? null} />;
}
