import { redirect } from "next/navigation";

/** The leave calendar now heads the Leave page; old links land there. */
export default async function LeaveCalendar({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const m = (await searchParams).month;
  redirect(/^\d{4}-\d{2}$/.test(m ?? "") ? `/hr/leave?month=${m}` : "/hr/leave");
}
