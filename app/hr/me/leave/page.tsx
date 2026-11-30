import { requireUser, can } from "@/lib/auth";
import { myEmployee, shopNow } from "@/lib/attendance";
import { balances, leaveRequests, workDaysOf, holidaySet, leaveStatus, fmtDays, leaveSpan } from "@/lib/leave";
import { requestLeave, decideLeave, cancelLeave } from "@/lib/leave-actions";
import { LeaveAsk, DecideLeave, CancelLeave } from "@/components/leave-forms";
import { Badge, Bar, Who } from "@/components/hr3-view";

export const metadata = { title: "My leave" };

const TONE: Record<string, string> = { due: "waiting", partial: "waiting", posted: "approved", exception: "rejected", none: "" };

/**
 * My leave (2026-11-30): balances for the year, asking for leave on a range
 * calendar, my requests, and (for a line manager) the team's requests that
 * wait for them. Look: the Astryx preview (.hr3).
 */
export default async function MyLeave() {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE") {
    return (
      <div className="hr3"><div className="hr3-card hr3-pad">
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
    <div className="hr3">
      <header className="hr3-head">
        <div>
          <div className="hr3-kicker">{year} · approved by {me.manager ? `${me.manager}, then HR` : "HR"}</div>
          <h1>My leave</h1>
        </div>
      </header>

      <div className="hr3-balances">
        {bal.map((b) => (
          <section key={b.type.id} className="hr3-card hr3-balance">
            <span className="hr3-muted">{b.type.name}</span>
            <strong>{b.left == null ? "No limit" : <>{b.left}<small> of {b.entitled}</small></>}</strong>
            {b.entitled != null && <Bar value={b.left ?? 0} max={b.entitled} />}
            <span className="hr3-muted">
              {[b.waiting ? `${fmtDays(b.waiting)} waiting` : "", b.entitled == null ? `${fmtDays(b.taken)} taken` : "",
                b.type.counts === "CALENDAR" ? "calendar days" : "", !b.type.paid ? "unpaid" : ""].filter(Boolean).join(" · ") || " "}
            </span>
          </section>
        ))}
      </div>

      {team.length > 0 && (
        <section className="hr3-card">
          <div className="hr3-cardhead"><h2>Waiting for you</h2><Badge label={String(team.length)} tone="waiting" /></div>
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
        <section className="hr3-card hr3-pad">
          <h2 style={{ margin: 0, fontSize: 16 }}>Ask for leave</h2>
          <LeaveAsk action={requestLeave} today={today} min={today} workDays={workDays} holidays={[...hols]}
            types={bal.map((b) => ({ id: b.type.id, name: b.type.name, counts: b.type.counts, half_days: b.type.half_days, left: b.left }))} />
        </section>

        <section className="hr3-card">
          <div className="hr3-cardhead"><h2>My requests</h2></div>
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
