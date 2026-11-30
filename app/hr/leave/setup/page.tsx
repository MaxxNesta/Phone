import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, shopNow } from "@/lib/attendance";
import { leaveTypes, balances, fmtDays } from "@/lib/leave";
import { saveLeaveType, saveEntitlement } from "@/lib/leave-actions";
import { LeaveTypeForm, EntitlementCell } from "@/components/leave-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Badge, initials } from "@/components/hr3-view";

export const metadata = { title: "Leave types & days" };

/** The company's leave types (its own to change or add), and each person's days for a year. Look: the Astryx preview (.hr3). */
export default async function LeaveSetup({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const user = await requirePermission("hr.leave.manage");
  const co = user.companyId;
  const { today } = shopNow();
  const sp = await searchParams;
  const year = /^\d{4}$/.test(sp.year ?? "") ? Number(sp.year) : Number(today.slice(0, 4));
  const [types, people] = await Promise.all([leaveTypes(co), staff(co, await seenLocations())]);
  const { byEmployee, types: active } = await balances(co, people.map((p) => p.id), year);

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Leave", href: "/hr/leave" }, { label: "Types & days" }]} />
      <header className="hr3-head"><div><div className="hr3-kicker">Leave</div><h1>Leave types &amp; days</h1></div></header>

      <section className="hr3-card">
        <div className="hr3-cardhead"><h2>Leave types</h2><span className="hr3-muted">Started from the Leaves and Holidays Act as we understood it: check the days with your own advice</span></div>
        {types.map((t) => (
          <details key={t.id} className={`hr3-edit${t.is_active ? "" : " retired"}`}>
            <summary>
              <div><b>{t.name}</b> {!t.paid && <Badge label="Unpaid" />}{!t.is_active && <span className="hr3-muted"> · retired</span>}
                <div className="hr3-muted">{fmtDays(t.days_per_year)} a year · {t.counts === "CALENDAR" ? "every day counts" : "working days"}{t.half_days ? " · half days" : ""}{t.min_service_months ? ` · after ${t.min_service_months} months` : ""}</div></div>
              <span className="hr3-muted mono">{t.code}</span><span className="hr3-editlink">Edit</span>
            </summary>
            <div><LeaveTypeForm action={saveLeaveType} value={{ ...t }} /></div>
          </details>
        ))}
        <details className="hr3-edit">
          <summary><div><b>Add a leave type</b><div className="hr3-muted">Paternity, compassionate, study… a change applies to leave asked for from now on.</div></div><span /><span className="hr3-editlink">Add</span></summary>
          <div><LeaveTypeForm action={saveLeaveType} value={{ code: "", name: "", days_per_year: "", paid: true, counts: "WORKDAYS", half_days: true, min_service_months: 0, seq: 99, is_active: true }} /></div>
        </details>
      </section>

      <section className="hr3-card">
        <div className="hr3-cardhead">
          <h2>Days per person</h2>
          <div className="hr3-actions">
            <span className="hr3-muted">Grey is the type&rsquo;s days; type a number to change one person&rsquo;s year, clear it to go back</span>
            <Link className="hr3-btn ghost sm" href={`?year=${year - 1}`} aria-label="Previous year">‹</Link><b>{year}</b><Link className="hr3-btn ghost sm" href={`?year=${year + 1}`} aria-label="Next year">›</Link>
          </div>
        </div>
        <div className="tablewrap"><table className="lv-grid hr3-grid">
          <thead><tr><th>Employee</th>{active.map((t) => <th key={t.id} className="r">{t.name.replace(/ leave$/i, "")}</th>)}</tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.id}>
              <td><span className="hr3-who"><span className="hr3-av sm" aria-hidden="true">{initials(p.full_name)}</span><span><b>{p.full_name}</b><small>{p.code}</small></span></span></td>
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
