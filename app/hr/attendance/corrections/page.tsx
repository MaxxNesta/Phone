import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { corrections } from "@/lib/attendance";
import { decideCorrection } from "@/lib/attendance-actions";
import { DecideButtons } from "@/components/attendance-forms";
import { CorrectionStatus } from "@/components/attendance-view";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { dateTime } from "@/lib/format";

export const metadata = { title: "Attendance corrections" };

/** Requests to change a day's times: waiting ones first. Deciding is checked per request (manager or line manager). */
export default async function Corrections() {
  const user = await requirePermission("hr.attendance.view");
  const list = await corrections(user.companyId, await seenLocations());
  const waiting = list.filter((c) => c.status === "PENDING");
  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: "Corrections" }]} />
      <div className="fa-head"><div><h1>Corrections</h1><p className="page-sub">{waiting.length} waiting · {list.length - waiting.length} decided</p></div></div>
      <section className="card">
        {list.length === 0 ? <div className="fa-empty"><strong>No corrections yet</strong><span>Staff ask for one from My attendance when they forget to clock in or out.</span></div> : (
          <div className="tablewrap"><table>
            <thead><tr><th>Employee</th><th>Day</th><th className="r">In</th><th className="r">Out</th><th>Reason</th><th>Asked</th><th>Status</th><th /></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id}>
                <td><Link href={`/hr/attendance/${c.employee_id}?month=${c.day.slice(0, 7)}`}>{c.employee_code}</Link><div className="subline">{c.employee_name}</div></td>
                <td className="nowrap">{c.day}</td><td className="r num">{c.in_at ?? "—"}</td><td className="r num">{c.out_at ?? "—"}</td>
                <td className="wrap">{c.reason}{c.decision_note && <div className="subline">{c.decision_note}</div>}</td>
                <td className="nowrap">{c.requested_by ?? "—"}<div className="subline">{dateTime(c.requested_at)}</div></td>
                <td><CorrectionStatus status={c.status} by={c.decided_by} /></td>
                <td className="r">{c.status === "PENDING" && <DecideButtons action={decideCorrection} id={c.id} />}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
