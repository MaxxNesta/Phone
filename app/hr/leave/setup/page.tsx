import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, shopNow } from "@/lib/attendance";
import { leaveTypes, balances, fmtDays } from "@/lib/leave";
import { saveLeaveType, saveEntitlement } from "@/lib/leave-actions";
import { LeaveTypeForm, EntitlementCell } from "@/components/leave-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Leave types & days" };

/** The company's leave types (its own to change or add), and each person's days for a year. */
export default async function LeaveSetup({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const user = await requirePermission("hr.leave.manage");
  const co = user.companyId;
  const { today } = shopNow();
  const sp = await searchParams;
  const year = /^\d{4}$/.test(sp.year ?? "") ? Number(sp.year) : Number(today.slice(0, 4));
  const [types, people] = await Promise.all([leaveTypes(co), staff(co, await seenLocations())]);
  const { byEmployee, types: active } = await balances(co, people.map((p) => p.id), year);

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Leave", href: "/hr/leave" }, { label: "Types & days" }]} />
      <div className="fa-head"><div><h1>Leave types &amp; days</h1></div></div>

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Leave types <HelpHint label="About leave types">Started from the Leaves and Holidays Act as we understood it: check the days with your own advice. Change any of them, or add your own. A change applies to leave asked for from now on.</HelpHint></h2></div>
        <div className="tablewrap"><table>
          <thead><tr><th>Code</th><th>Name</th><th className="r">Days a year</th><th>Counts</th><th>Half days</th><th>Paid</th><th className="r">Service</th></tr></thead>
          <tbody>{types.map((t) => (
            <tr key={t.id} className={t.is_active ? "" : "att-off"}>
              <td className="code">{t.code}</td><td>{t.name}{!t.is_active && <span className="fa-muted"> · retired</span>}</td>
              <td className="r num">{fmtDays(t.days_per_year)}</td><td>{t.counts === "CALENDAR" ? "Every day" : "Working days"}</td>
              <td>{t.half_days ? "Yes" : "No"}</td><td>{t.paid ? "Paid" : "Unpaid"}</td><td className="r num">{t.min_service_months ? `${t.min_service_months} months` : "—"}</td>
            </tr>
          ))}</tbody>
        </table></div>
        {types.map((t) => (
          <details key={t.id} className="att-edit"><summary>Edit {t.name}</summary>
            <LeaveTypeForm action={saveLeaveType} value={{ ...t }} />
          </details>
        ))}
        <details className="att-edit"><summary>Add a leave type</summary>
          <LeaveTypeForm action={saveLeaveType} value={{ code: "", name: "", days_per_year: "", paid: true, counts: "WORKDAYS", half_days: true, min_service_months: 0, seq: 99, is_active: true }} />
        </details>
      </section>

      <section className="card fa-panel">
        <div className="fa-panel-head">
          <h2>Days per person, {year} <HelpHint label="About days per person">Grey is the type&rsquo;s days. Type a number to give one person different days for this year; clear it to go back. Saved when you leave the box.</HelpHint></h2>
          <span className="att-monthnav"><Link className="ie-btn sm" href={`?year=${year - 1}`}>‹</Link><strong>{year}</strong><Link className="ie-btn sm" href={`?year=${year + 1}`}>›</Link></span>
        </div>
        <div className="tablewrap"><table className="lv-grid">
          <thead><tr><th>Employee</th>{active.map((t) => <th key={t.id} className="r">{t.name}</th>)}</tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.id}>
              <td>{p.full_name}<div className="subline">{p.code}</div></td>
              {(byEmployee.get(p.id) ?? []).map((b) => (
                <td key={b.type.id} className="r">
                  <EntitlementCell action={saveEntitlement} employeeId={p.id} typeId={b.type.id} year={year} own={b.own} days={b.entitled}
                    fallback={b.type.days_per_year == null ? null : Number(b.type.days_per_year)} />
                  <div className="subline">{b.taken || b.waiting ? `${b.taken} taken${b.waiting ? ` · ${b.waiting} waiting` : ""}` : " "}</div>
                </td>
              ))}
            </tr>
          ))}</tbody>
        </table></div>
      </section>
    </div>
  );
}
