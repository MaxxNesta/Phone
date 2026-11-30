import Link from "next/link";
import { CalendarCheck, Clock, AlarmClock, Timer, Plane } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { myEmployee, attendanceDays, corrections, lastPunch, shopNow } from "@/lib/attendance";
import { hhmm, hours, MAX_SESSION_MIN } from "@/lib/attendance-calc";
import { punchNow, requestCorrection, cancelCorrection } from "@/lib/attendance-actions";
import { PunchCard, CorrectionForm, CancelButton } from "@/components/attendance-forms";
import { DayTable, MonthNav, StatusPill, CorrectionStatus, monthRange } from "@/components/attendance-view";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";
import { timeOfDay } from "@/lib/format";

export const metadata = { title: "My attendance" };

/**
 * My attendance (2026-11-30): clock in and out, this month's days, and
 * corrections. Open to any login linked to an employee; it is what the staff
 * phone app will show.
 */
export default async function MyAttendance({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE" || me.clock_in === "NONE") {
    return (
      <div className="fa">
        <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "My attendance" }]} />
        <section className="card"><div className="fa-empty">
          <strong>{!me ? "Your login is not linked to an employee" : "You are not on attendance"}</strong>
          <span>{!me ? "Ask HR to choose your login under Linked login on your employee page." : "Ask HR if you should be clocking in."}</span>
        </div></section>
      </div>
    );
  }

  const sp = await searchParams;
  const { today } = shopNow();
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const [{ rows }, last, mine, [site]] = await Promise.all([
    attendanceDays(co, [me], from, to),
    lastPunch(me.id),
    corrections(co, null, { employeeId: me.id }),
    sql`select geo_lat::float8 as lat, geo_lng::float8 as lng, geo_radius_m as radius from location where id = ${me.branch_id}`,
  ]);
  const { days, summary: s, shift } = rows[0];
  const isIn = !!last && last.kind === "IN" && last.hours_ago * 60 <= MAX_SESSION_MIN;
  const todayRow = days.find((d) => d.day === today);

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "My attendance" }]} />
      <div className="fa-head">
        <div>
          <h1>My attendance</h1>
          <p className="page-sub">{me.full_name} · {me.branch}{shift ? ` · ${shift.name} ${hhmm(shift.start)}–${hhmm(shift.end)}` : " · no shift set"}</p>
        </div>
        <div className="fa-head-actions"><Link className="ie-btn" href="/hr/me/leave"><Plane size={15} aria-hidden="true" /> My leave</Link></div>
      </div>

      <div className="att-top">
        <section className="card att-today-card">
          <div className="att-today-head">
            <span>Today</span>
            {todayRow && <StatusPill status={todayRow.status} late={todayRow.late} />}
            {todayRow?.holiday && <span className="fa-pill planned">{todayRow.holiday}</span>}
          </div>
          <PunchCard action={punchNow} isIn={isIn} since={isIn && last ? timeOfDay(last.at) : null} mode={me.clock_in === "ANYWHERE" ? "ANYWHERE" : "SITE"}
            site={site?.lat != null && site?.radius != null ? { lat: site.lat, lng: site.lng, radius: site.radius } : null} />
        </section>
        <div className="kpis kpis-tiled kpis-compact att-kpis">
          <KpiCard icon={<CalendarCheck size={16} aria-hidden="true" />} label="Present" value={`${s.present}/${s.workDays}`} hint="Working days you clocked in, out of working days so far this month." />
          <KpiCard icon={<Clock size={16} aria-hidden="true" />} label="Average in" value={hhmm(s.avgIn)} hint="Your average first clock-in this month." />
          <KpiCard icon={<AlarmClock size={16} aria-hidden="true" />} label="Average out" value={hhmm(s.avgOut)} hint="Your average last clock-out this month." />
          <KpiCard icon={<Timer size={16} aria-hidden="true" />} label="Hours worked" value={hours(s.worked)} hint="Time between clock-in and clock-out this month, less the shift break." />
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2>Days</h2><MonthNav month={month} base="/hr/me" /></div>
        <DayTable days={days} today={today} />
      </section>

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Ask for a correction</h2></div>
        <p className="fa-muted">Forgot to clock in or out, or clocked the wrong time? Your manager approves the change.</p>
        <CorrectionForm action={requestCorrection} today={today} applies={false} />
        {mine.length > 0 && (
          <div className="tablewrap" style={{ marginTop: "var(--s3)" }}>
            <table>
              <thead><tr><th>Day</th><th className="r">In</th><th className="r">Out</th><th>Reason</th><th>Status</th><th /></tr></thead>
              <tbody>{mine.map((c) => (
                <tr key={c.id}>
                  <td className="nowrap">{c.day}</td><td className="r num">{c.in_at ?? "—"}</td><td className="r num">{c.out_at ?? "—"}</td>
                  <td className="wrap">{c.reason}{c.decision_note && <div className="subline">{c.decision_note}</div>}</td>
                  <td><CorrectionStatus status={c.status} by={c.decided_by} /></td>
                  <td className="r">{c.status === "PENDING" && <CancelButton action={cancelCorrection} id={c.id} />}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
