import { notFound } from "next/navigation";
import { CalendarCheck, Clock, AlarmClock, Timer, AlarmClockOff, UserX } from "lucide-react";
import { requirePermission, can } from "@/lib/auth";
import { sql } from "@/lib/db";
import { seenLocations } from "@/lib/branch-scope";
import { staff, attendanceDays, corrections, shopNow } from "@/lib/attendance";
import { hhmm, hours } from "@/lib/attendance-calc";
import { requestCorrection } from "@/lib/attendance-actions";
import { CorrectionForm } from "@/components/attendance-forms";
import { DayTable, MonthNav, CorrectionStatus, monthRange } from "@/components/attendance-view";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";

export const metadata = { title: "Attendance sheet" };

/** One employee's month: each day, the totals, and a manager's corrections. */
export default async function Sheet({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ month?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const id = (await params).id;
  const [person] = await staff(co, await seenLocations(), id);
  if (!person) notFound();
  const { today } = shopNow();
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const [{ rows }, list, [mgr]] = await Promise.all([
    attendanceDays(co, [person], from, to),
    corrections(co, null, { employeeId: id }),
    sql`select 1 from employee e join employee m on m.id = e.manager_id where e.id = ${id} and m.user_id = ${user.id}`,
  ]);
  const { days, summary: s, shift } = rows[0];
  // Attendance managers and the line manager correct at once; nobody corrects their own days here.
  const mayFix = person.user_id !== user.id && (can(user, "hr.attendance.manage") || !!mgr);

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: person.code }]} />
      <div className="fa-head">
        <div>
          <h1>{person.full_name}</h1>
          <p className="page-sub">{person.code} · {person.branch}{person.department ? ` · ${person.department}` : ""}
            {shift ? ` · ${shift.name} ${hhmm(shift.start)}–${hhmm(shift.end)}` : " · no shift"}{person.manager ? ` · reports to ${person.manager}` : ""}</p>
        </div>
      </div>

      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<CalendarCheck size={16} aria-hidden="true" />} label="Present" value={`${s.present}/${s.workDays}`} hint="Working days clocked in, out of working days so far this month." />
        <KpiCard icon={<AlarmClockOff size={16} aria-hidden="true" />} label="Late" value={s.late} tone={s.late ? "warn" : undefined} hint="Days clocked in after the start plus grace." />
        <KpiCard icon={<UserX size={16} aria-hidden="true" />} label="Absent" value={s.absent} tone={s.absent ? "bad" : undefined} hint="Working days with no clock-in, not on leave." />
        <KpiCard icon={<Clock size={16} aria-hidden="true" />} label="Average in" value={hhmm(s.avgIn)} hint="Average first clock-in." />
        <KpiCard icon={<AlarmClock size={16} aria-hidden="true" />} label="Average out" value={hhmm(s.avgOut)} hint="Average last clock-out." />
        <KpiCard icon={<Timer size={16} aria-hidden="true" />} label="Worked" value={hours(s.worked)} hint={`Less the shift break. Past the shift end: ${hours(s.over)}.`} />
      </div>

      <section className="card">
        <div className="card-head"><h2>Days</h2><MonthNav month={month} base={`/hr/attendance/${id}`} /></div>
        <DayTable days={days} today={today} />
      </section>

      {mayFix && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>Correct a day</h2></div>
          <p className="fa-muted">Sets the day&rsquo;s clock-in and/or clock-out. The original punches are kept, marked as replaced.</p>
          <CorrectionForm action={requestCorrection} employeeId={id} today={today} applies />
        </section>
      )}

      {list.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Corrections</h2></div>
          <div className="tablewrap"><table>
            <thead><tr><th>Day</th><th className="r">In</th><th className="r">Out</th><th>Reason</th><th>Asked by</th><th>Status</th></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id}><td className="nowrap">{c.day}</td><td className="r num">{c.in_at ?? "—"}</td><td className="r num">{c.out_at ?? "—"}</td>
                <td className="wrap">{c.reason}</td><td>{c.requested_by ?? "—"}</td><td><CorrectionStatus status={c.status} by={c.decided_by} /></td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
    </div>
  );
}
