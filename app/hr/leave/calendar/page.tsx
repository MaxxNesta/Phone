import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, shopNow, holidays } from "@/lib/attendance";
import { leaveRequests } from "@/lib/leave";
import { daysBetween, weekday } from "@/lib/attendance-calc";
import { MonthNav, monthRange } from "@/components/attendance-view";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "Leave calendar" };

/** Who is off when: a row per person, a column per day; approved leave filled, waiting leave outlined. */
export default async function LeaveCalendar({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const [people, reqs, hols] = await Promise.all([staff(co, seen), leaveRequests(co, seen, { from, to }), holidays(co, from, to)]);
  const days = daysBetween(from, to);
  const holidayOn = new Map(hols.map((h) => [h.day, h.name]));
  const live = reqs.filter((r) => ["APPROVED", "PENDING", "MANAGER_APPROVED"].includes(r.status));
  const cell = (empId: string, d: string) => live.find((r) => r.employee_id === empId && r.start_date <= d && r.end_date >= d);
  const withLeave = new Set(live.map((r) => r.employee_id));
  const rows = [...people.filter((p) => withLeave.has(p.id)), ...people.filter((p) => !withLeave.has(p.id))];

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Leave", href: "/hr/leave" }, { label: "Calendar" }]} />
      <div className="fa-head"><div><h1>Leave calendar</h1></div><MonthNav month={month} base="/hr/leave/calendar" /></div>
      <section className="card">
        <div className="tablewrap">
          <table className="lv-cal">
            <thead><tr><th className="lv-cal-name">Employee</th>{days.map((d) => (
              <th key={d} className={`${weekday(d) === 7 ? "lv-sun" : ""}${holidayOn.has(d) ? " lv-hol" : ""}${d === today ? " lv-now" : ""}`} title={holidayOn.get(d)}>
                <span>{"MTWTFSS"[weekday(d) - 1]}</span>{Number(d.slice(8))}</th>
            ))}</tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td className="lv-cal-name"><Link href={`/hr/attendance/${p.id}?month=${month}`}>{p.full_name}</Link></td>
                {days.map((d) => {
                  const r = cell(p.id, d);
                  const cls = r ? (r.status === "APPROVED" ? "lv-on" : "lv-wait") + (r.part !== "FULL" ? " lv-half" : "") : weekday(d) === 7 || holidayOn.has(d) ? "lv-sun" : "";
                  return <td key={d} className={cls} title={r ? `${r.type_name}${r.part !== "FULL" ? ` (${r.part})` : ""} · ${r.status === "APPROVED" ? "approved" : "waiting"}` : holidayOn.get(d)}>
                    {r ? r.type_code.slice(0, 1) : ""}</td>;
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="lv-legend"><span className="lv-key lv-on" /> Approved <span className="lv-key lv-wait" /> Waiting <span className="lv-key lv-sun" /> Sunday or holiday · letters are the leave type</p>
      </section>
    </div>
  );
}
