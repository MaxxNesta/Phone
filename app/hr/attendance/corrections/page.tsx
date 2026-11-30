import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { corrections, overtime } from "@/lib/attendance";
import { hours } from "@/lib/attendance-calc";
import { decideCorrection, decideOvertime } from "@/lib/attendance-actions";
import { DecideButtons } from "@/components/attendance-forms";
import { CorrectionStatus } from "@/components/attendance-view";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { dateTime } from "@/lib/format";

export const metadata = { title: "Corrections & overtime" };

/** Requests to change a day's times: waiting ones first. Deciding is checked per request (manager or line manager). */
export default async function Corrections() {
  const user = await requirePermission("hr.attendance.view");
  const seen = await seenLocations();
  const [list, ot] = await Promise.all([corrections(user.companyId, seen), overtime(user.companyId, seen)]);
  const waiting = list.filter((c) => c.status === "PENDING");
  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: "Corrections & overtime" }]} />
      <div className="fa-head"><div><h1>Corrections &amp; overtime</h1><p className="page-sub">{waiting.length + ot.filter((o) => o.status === "PENDING").length} waiting</p></div></div>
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
      <section className="card">
        <div className="card-head"><h2>Overtime</h2><span className="page-sub">{ot.filter((o) => o.status === "PENDING").length} waiting</span></div>
        {ot.length === 0 ? <div className="fa-empty"><span>No overtime asked for yet. Staff ask from My attendance; managers can approve it from the month sheet.</span></div> : (
          <div className="tablewrap"><table>
            <thead><tr><th>Employee</th><th>Day</th><th className="r">Overtime</th><th>Reason</th><th>Asked by</th><th>Status</th><th /></tr></thead>
            <tbody>{ot.map((o) => (
              <tr key={o.id}>
                <td><Link href={`/hr/attendance/${o.employee_id}?month=${o.day.slice(0, 7)}`}>{o.employee_code}</Link><div className="subline">{o.employee_name}</div></td>
                <td className="nowrap">{o.day}</td><td className="r num">{hours(o.minutes)}</td>
                <td className="wrap">{o.reason ?? "—"}{o.decision_note && <div className="subline">{o.decision_note}</div>}</td>
                <td>{o.requested_by ?? "—"}</td>
                <td><CorrectionStatus status={o.status} by={o.decided_by} /></td>
                <td className="r">{o.status === "PENDING" && o.employee_user_id !== user.id && <DecideButtons action={decideOvertime} id={o.id} />}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
