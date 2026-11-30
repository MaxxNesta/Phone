import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { myEmployee, attendanceDays, corrections, lastPunch, shopNow, overtime } from "@/lib/attendance";
import { hhmm, hours, MAX_SESSION_MIN } from "@/lib/attendance-calc";
import { balances } from "@/lib/leave";
import { punchNow, requestCorrection, cancelCorrection, requestOvertime, cancelOvertime } from "@/lib/attendance-actions";
import { PunchCard, CorrectionForm, CancelButton, OvertimeForm } from "@/components/attendance-forms";
import { MonthNav, monthRange } from "@/components/attendance-view";
import { DayRows, Badge, initials } from "@/components/hr3-view";
import { timeOfDay } from "@/lib/format";
import { jakarta, TINTS, Gauge, WeekBars, Trio, LeaveCard } from "@/components/me3-view";

export const metadata = { title: "My attendance" };

const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const CORR: Record<string, [string, string]> = { PENDING: ["Waiting", "waiting"], APPROVED: ["Approved", "approved"], REJECTED: ["Rejected", "rejected"], CANCELLED: ["Cancelled", ""] };

/**
 * My attendance (2026-11-30): clock in and out, the month, leave left, and
 * corrections. Open to any login linked to an employee; it is what the staff
 * phone app shows. Look: the staff app's (.me3, 2026-12-01) on top of .hr3.
 */
export default async function MyAttendance({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE" || me.clock_in === "NONE") {
    return (
      <div className={`hr3 me3 ${jakarta.variable}`}>
        <div className="me3-card">
          <h2 style={{ margin: 0, fontSize: 18 }}>{!me ? "Your login is not linked to an employee" : "You are not on attendance"}</h2>
          <p className="hr3-muted">{!me ? "Ask HR to choose your login under Linked login on your employee page." : "Ask HR if you should be clocking in."}</p>
        </div>
      </div>
    );
  }

  const sp = await searchParams;
  const { today, nowMin } = shopNow();
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const mon = new Date(Date.parse(`${today}T00:00:00Z`) - ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
  const sun = new Date(Date.parse(`${mon}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const [{ rows }, { rows: [wk] }, last, mine, [site], bal, ot] = await Promise.all([
    attendanceDays(co, [me], from, to),
    attendanceDays(co, [me], mon, sun),
    lastPunch(me.id),
    corrections(co, null, { employeeId: me.id }),
    sql`select geo_lat::float8 as lat, geo_lng::float8 as lng, geo_radius_m as radius from location where id = ${me.branch_id}`,
    balances(co, [me.id], Number(today.slice(0, 4))),
    overtime(co, null, { employeeId: me.id }),
  ]);
  const { days, summary: s, shift } = rows[0];
  const isIn = !!last && last.kind === "IN" && last.hours_ago * 60 <= MAX_SESSION_MIN;
  const todayRow = days.find((d) => d.day === today);
  const left = (bal.byEmployee.get(me.id) ?? []).filter((b) => b.entitled != null && b.type.counts === "WORKDAYS").slice(0, 3);
  const weekWorked = wk.days.reduce((a, d) => a + d.worked, 0), weekOver = wk.days.reduce((a, d) => a + d.over, 0);
  const hm = (m: number) => <>{Math.floor(m / 60)}<small>h {m % 60}m</small></>;

  return (
    <div className={`hr3 me3 ${jakarta.variable}`}>
      <header className="me3-head">
        <div className="me3-who">
          <span className="me3-av" aria-hidden="true">{initials(me.full_name)}</span>
          <div><h1>{me.full_name}</h1><span className="me3-sub">{[me.position ?? me.department, me.branch].filter(Boolean).join(" · ")} · {longDate(today)}</span></div>
        </div>
        <div className="me3-actions">
          <Link className="me3-btn ink" href="/hr/me/leave">Ask for leave</Link>
          <a className="me3-btn" href="#fix">Fix a day</a>
          <a className="me3-btn" href="#overtime">Overtime</a>
        </div>
      </header>

      <div className="me3-top">
        <section className="me3-card me3-today">
          <h2>Today&apos;s Attendance</h2>
          <span className="me3-sub">{shift ? `Work shift: ${hhmm(shift.start)} – ${hhmm(shift.end)}` : "No shift set"}{todayRow?.holiday ? ` · ${todayRow.holiday}` : ""}</span>
          <Trio day={todayRow} />
          <PunchCard action={punchNow} isIn={isIn} since={isIn && last ? timeOfDay(last.at) : null} mode={me.clock_in === "ANYWHERE" ? "ANYWHERE" : "SITE"}
            site={site?.lat != null && site?.radius != null ? { lat: site.lat, lng: site.lng, radius: site.radius } : null} />
        </section>

        <section className="me3-card">
          <div className="me3-pair">
            <div><span className="me3-sub">This week · Total Hours</span><b className="me3-big">{hm(weekWorked)}</b></div>
            <div><span className="me3-sub">Overtime</span><b className="me3-big">{hm(weekOver)}</b></div>
          </div>
          <WeekBars days={wk.days} from={mon} today={today} />
        </section>
      </div>

      <div className="me3-tiles">
        <section className="me3-card me3-tile">
          <span className="me3-sub">Attendance this month</span>
          <Gauge pct={s.workDays ? s.present / s.workDays : 0} />
          <span className="me3-sub">{s.present} of {s.workDays} days · {s.late} late · avg in {hhmm(s.avgIn)}</span>
        </section>
        {left.map((b, i) => <LeaveCard key={b.type.id} name={b.type.name} left={b.left} entitled={b.entitled} taken={b.taken} waiting={b.waiting} tint={TINTS[i % TINTS.length]} />)}
        {left.length === 0 && <section className="me3-card me3-tile"><span className="me3-sub">No leave types with yearly days yet.</span></section>}
      </div>

      <section className="me3-card me3-flush">
        <div className="me3-cardhead"><h2>Each day</h2><MonthNav month={month} base="/hr/me" /></div>
        <DayRows days={days} today={today} />
      </section>

      <div className="me3-forms">

      <section className="me3-card" id="fix">
        <h2>Fix a day</h2>
        <p className="me3-sub">Forgot to clock in or out, or clocked the wrong time? Your manager approves the change.</p>
        <CorrectionForm action={requestCorrection} today={today} applies={false} />
        {mine.length > 0 && (
          <div style={{ marginTop: 14 }}>
            {mine.map((c) => (
              <div key={c.id} className="hr3-row" style={{ paddingInline: 0 }}>
                <div><b>{c.day}</b><span className="hr3-muted">{c.in_at ?? "—"} – {c.out_at ?? "—"} · {c.reason}{c.decision_note ? ` · ${c.decision_note}` : ""}</span></div>
                <div className="hr3-row-end">
                  <Badge label={CORR[c.status][0]} tone={CORR[c.status][1]} />
                  {c.status === "PENDING" && <CancelButton action={cancelCorrection} id={c.id} />}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="me3-card" id="overtime">
        <h2>Overtime</h2>
        <p className="me3-sub">Worked past your shift? Ask for it here; approved overtime is paid with your salary.</p>
        <OvertimeForm action={requestOvertime} today={today} />
        {ot.length > 0 && (
          <div style={{ marginTop: 14 }}>
            {ot.map((o) => (
              <div key={o.id} className="hr3-row" style={{ paddingInline: 0 }}>
                <div><b>{o.day} · {hours(o.minutes)}</b><span className="hr3-muted">{o.reason ?? "—"}{o.decision_note ? ` · ${o.decision_note}` : ""}</span></div>
                <div className="hr3-row-end">
                  <Badge label={CORR[o.status][0]} tone={CORR[o.status][1]} />
                  {o.status === "PENDING" && <CancelButton action={cancelOvertime} id={o.id} />}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
    </div>
  );
}
