import { requireUser, can } from "@/lib/auth";
import { myEmployee, shopNow } from "@/lib/attendance";
import { balances, leaveRequests, workDaysOf, holidaySet, leaveStatus, fmtDays, leaveSpan } from "@/lib/leave";
import { requestLeave, decideLeave, cancelLeave } from "@/lib/leave-actions";
import { LeaveForm, DecideLeave, CancelLeave } from "@/components/leave-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "My leave" };

/**
 * My leave (2026-11-30): balances for the year, asking for leave, my requests,
 * and — for a line manager — the team's requests waiting for them.
 */
export default async function MyLeave() {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE") {
    return (
      <div className="fa">
        <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "My leave" }]} />
        <section className="card"><div className="fa-empty"><strong>Your login is not linked to an employee</strong>
          <span>Ask HR to choose your login under Linked login on your employee page.</span></div></section>
      </div>
    );
  }
  const { today } = shopNow();
  const year = Number(today.slice(0, 4));
  const [{ byEmployee }, mine, team, workDays, hols] = await Promise.all([
    balances(co, [me.id], year),
    leaveRequests(co, null, { employeeId: me.id }),
    // Requests from the people I manage that wait for me.
    leaveRequests(co, null, { managerOf: me.id, status: "PENDING" }),
    workDaysOf(co, me.id),
    holidaySet(co, `${year}-01-01`, `${year + 1}-12-31`),
  ]);
  const bal = byEmployee.get(me.id) ?? [];
  const isHr = can(user, "hr.leave.manage");

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "My leave" }]} />
      <div className="fa-head"><div><h1>My leave</h1><p className="page-sub">{me.full_name} · {year}{me.manager ? ` · approved by ${me.manager}, then HR` : " · approved by HR"}</p></div></div>

      <div className="lv-balances">
        {bal.map((b) => (
          <div key={b.type.id} className="lv-bal">
            <span className="lv-bal-name">{b.type.name}</span>
            <strong>{b.left == null ? "No limit" : fmtDays(b.left)}</strong>
            <span className="fa-muted">{b.entitled == null ? `${fmtDays(b.taken)} taken` : `left of ${fmtDays(b.entitled)}`}{b.waiting ? ` · ${fmtDays(b.waiting)} waiting` : ""}{!b.type.paid ? " · unpaid" : ""}</span>
          </div>
        ))}
      </div>

      {team.length > 0 && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>Waiting for you</h2></div>
          <div className="tablewrap"><table>
            <thead><tr><th>Employee</th><th>Leave</th><th>Dates</th><th className="r">Days</th><th>Reason</th><th /></tr></thead>
            <tbody>{team.map((r) => (
              <tr key={r.id}><td>{r.employee_name}<div className="subline">{r.employee_code}</div></td><td>{r.type_name}</td>
                <td className="nowrap">{leaveSpan(r)}</td><td className="r num">{fmtDays(r.days)}</td><td className="wrap">{r.reason ?? "—"}</td>
                <td className="r"><DecideLeave action={decideLeave} id={r.id} label={isHr ? "Approve" : "Approve, send to HR"} /></td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Ask for leave</h2></div>
        <LeaveForm action={requestLeave} today={today} minDate={today} workDays={workDays} holidays={[...hols]}
          types={bal.map((b) => ({ id: b.type.id, name: b.type.name, counts: b.type.counts, half_days: b.type.half_days, left: b.left }))} />
      </section>

      <section className="card">
        <div className="card-head"><h2>My requests</h2></div>
        {mine.length === 0 ? <div className="fa-empty"><span>No leave asked for yet.</span></div> : (
          <div className="tablewrap"><table>
            <thead><tr><th>Leave</th><th>Dates</th><th className="r">Days</th><th>Reason</th><th>Status</th><th /></tr></thead>
            <tbody>{mine.map((r) => {
              const [label, cls] = leaveStatus(r);
              const cancellable = r.status === "PENDING" || r.status === "MANAGER_APPROVED" || (r.status === "APPROVED" && r.start_date > today);
              return (
                <tr key={r.id}><td>{r.type_name}</td><td className="nowrap">{leaveSpan(r)}</td><td className="r num">{fmtDays(r.days)}</td>
                  <td className="wrap">{r.reason ?? "—"}{r.decision_note && <div className="subline">{r.decision_note}</div>}</td>
                  <td><span className={`fa-pill ${cls}`}>{label}</span>{r.decided_by && r.status !== "PENDING" && <div className="subline">by {r.decided_by}</div>}</td>
                  <td className="r">{cancellable && <CancelLeave action={cancelLeave} id={r.id} />}</td></tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
