import { requireUser, can } from "@/lib/auth";
import { myEmployee, shopNow } from "@/lib/attendance";
import { balances, leaveRequests, workDaysOf, holidaySet, leaveStatus, fmtDays, leaveSpan } from "@/lib/leave";
import { requestLeave, decideLeave, cancelLeave } from "@/lib/leave-actions";
import { LeaveAsk, DecideLeave, CancelLeave } from "@/components/leave-forms";
import { Badge, Who } from "@/components/hr3-view";
import { jakarta, TINTS, LeaveCard } from "@/components/me3-view";

export const metadata = { title: "My leave" };

const TONE: Record<string, string> = { due: "waiting", partial: "waiting", posted: "approved", exception: "rejected", none: "" };

/**
 * My leave (2026-11-30): balances for the year, asking for leave on a range
 * calendar, my requests, and (for a line manager) the team's requests that
 * wait for them. Look: the staff app's (.me3, 2026-12-01) on top of .hr3.
 */
export default async function MyLeave() {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE") {
    return (
      <div className={`hr3 me3 ${jakarta.variable}`}><div className="me3-card">
        <h2 style={{ margin: 0, fontSize: 18 }}>Your login is not linked to an employee</h2>
        <p className="hr3-muted">Ask HR to choose your login under Linked login on your employee page.</p>
      </div></div>
    );
  }
  const { today } = shopNow();
  const year = Number(today.slice(0, 4));
  const [{ byEmployee }, mine, team, workDays, hols] = await Promise.all([
    balances(co, [me.id], year),
    leaveRequests(co, null, { employeeId: me.id }),
    leaveRequests(co, null, { managerOf: me.id, status: "PENDING" }),
    workDaysOf(co, me.id),
    holidaySet(co, `${year}-01-01`, `${year + 1}-12-31`),
  ]);
  const bal = byEmployee.get(me.id) ?? [];
  const isHr = can(user, "hr.leave.manage");

  return (
    <div className={`hr3 me3 ${jakarta.variable}`}>
      <header className="me3-head">
        <div><h1>Leave Management</h1><span className="me3-sub">Manage your time off · {year} · approved by {me.manager ? `${me.manager}, then HR` : "HR"}</span></div>
        <div className="me3-actions"><a className="me3-btn ink" href="#ask">Apply for Leave</a><a className="me3-btn" href="/hr/me">My attendance</a></div>
      </header>

      <div className="me3-tiles">
        {bal.map((b, i) => <LeaveCard key={b.type.id} name={b.type.name} left={b.left} entitled={b.entitled} taken={b.taken} waiting={b.waiting} tint={TINTS[i % TINTS.length]} />)}
      </div>

      {team.length > 0 && (
        <section className="me3-card me3-flush">
          <div className="me3-cardhead"><h2>Waiting for you</h2><Badge label={String(team.length)} tone="waiting" /></div>
          {team.map((r) => (
            <div key={r.id} className="hr3-appr">
              <Who name={r.employee_name} sub={r.employee_code} />
              <div><b>{r.type_name} · {leaveSpan(r)}</b><div className="hr3-muted">{fmtDays(r.days)}{r.reason ? ` · ${r.reason}` : ""}</div></div>
              <DecideLeave action={decideLeave} id={r.id} label={isHr ? "Approve" : "Approve, send to HR"} />
            </div>
          ))}
        </section>
      )}

      <div className="hr3-ask">
        <section className="me3-card" id="ask">
          <h2>Ask for leave</h2>
          <LeaveAsk action={requestLeave} today={today} min={today} workDays={workDays} holidays={[...hols]}
            types={bal.map((b) => ({ id: b.type.id, name: b.type.name, counts: b.type.counts, half_days: b.type.half_days, left: b.left }))} />
        </section>

        <section className="me3-card me3-flush">
          <div className="me3-cardhead"><h2>Leave History</h2></div>
          {mine.length === 0 && <div className="hr3-row"><span className="hr3-muted">No leave asked for yet.</span></div>}
          {mine.map((r) => {
            const [label, cls] = leaveStatus(r);
            const cancellable = r.status === "PENDING" || r.status === "MANAGER_APPROVED" || (r.status === "APPROVED" && r.start_date > today);
            return (
              <div key={r.id} className="hr3-row">
                <div>
                  <b>{r.type_name} · {leaveSpan(r)}</b>
                  <span className="hr3-muted">{fmtDays(r.days)}{r.reason ? ` · ${r.reason}` : ""}{r.decision_note ? ` · ${r.decision_note}` : ""}</span>
                </div>
                <div className="hr3-row-end">
                  <Badge label={label} tone={TONE[cls] ?? ""} />
                  {cancellable && <CancelLeave action={cancelLeave} id={r.id} />}
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </div>
  );
}
