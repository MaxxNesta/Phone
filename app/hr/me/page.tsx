import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { myEmployee, attendanceDays, corrections, lastPunch, shopNow, overtime } from "@/lib/attendance";
import { hhmm, hours, MAX_SESSION_MIN } from "@/lib/attendance-calc";
import { balances } from "@/lib/leave";
import { punchNow, requestCorrection, cancelCorrection, requestOvertime, cancelOvertime } from "@/lib/attendance-actions";
import { PunchCard, CorrectionForm, CancelButton, OvertimeForm } from "@/components/attendance-forms";
import { MonthNav, monthRange } from "@/components/attendance-view";
import { DayBadge, DayRows, Badge, Bar } from "@/components/hr3-view";
import { timeOfDay } from "@/lib/format";

export const metadata = { title: "My attendance" };

const greeting = (min: number) => (min < 12 * 60 ? "Good morning" : min < 17 * 60 ? "Good afternoon" : "Good evening");
const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const CORR: Record<string, [string, string]> = { PENDING: ["Waiting", "waiting"], APPROVED: ["Approved", "approved"], REJECTED: ["Rejected", "rejected"], CANCELLED: ["Cancelled", ""] };

/**
 * My attendance (2026-11-30): clock in and out, the month, leave left, and
 * corrections. Open to any login linked to an employee; it is what the staff
 * phone app will show. Look: the Astryx preview (.hr3).
 */
export default async function MyAttendance({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  if (!me || me.status !== "ACTIVE" || me.clock_in === "NONE") {
    return (
      <div className="hr3">
        <div className="hr3-card hr3-pad">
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
  const [{ rows }, last, mine, [site], bal, ot] = await Promise.all([
    attendanceDays(co, [me], from, to),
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

  return (
    <div className="hr3">
      <header className="hr3-head">
        <div>
          <div className="hr3-kicker">{longDate(today)} · {me.branch}</div>
          <h1>{greeting(nowMin)}, {me.full_name}</h1>
        </div>
        <div className="hr3-actions">
          <Link className="hr3-btn" href="/hr/me/leave">Ask for leave</Link>
          <a className="hr3-btn ghost" href="#fix">Fix a day</a>
          <a className="hr3-btn ghost" href="#overtime">Overtime</a>
        </div>
      </header>

      <div className="hr3-me">
        <section className="hr3-card hr3-pad">
          <div className="hr3-today-top">
            <span className="hr3-muted">Today{shift ? ` · ${shift.name} ${hhmm(shift.start)}–${hhmm(shift.end)}` : " · no shift set"}</span>
            {todayRow && <DayBadge day={todayRow} />}
          </div>
          <div className="hr3-clock">{hhmm(nowMin)}</div>
          <span className="hr3-muted">{isIn && last ? `Clocked in since ${timeOfDay(last.at)}` : "Not clocked in"}{todayRow?.holiday ? ` · ${todayRow.holiday}` : ""}</span>
          <PunchCard action={punchNow} isIn={isIn} since={isIn && last ? timeOfDay(last.at) : null} mode={me.clock_in === "ANYWHERE" ? "ANYWHERE" : "SITE"}
            site={site?.lat != null && site?.radius != null ? { lat: site.lat, lng: site.lng, radius: site.radius } : null} />
        </section>

        <section className="hr3-card">
          <div className="hr3-stats">
            <div className="hr3-stat"><span>Present</span><b>{s.present}<small>/ {s.workDays} days</small></b></div>
            <div className="hr3-stat"><span>Average in</span><b>{hhmm(s.avgIn)}</b></div>
            <div className="hr3-stat"><span>Average out</span><b>{hhmm(s.avgOut)}</b></div>
            <div className="hr3-stat"><span>Worked</span><b>{hours(s.worked)}</b></div>
          </div>
          <div className="hr3-left">
            <span style={{ fontSize: 13, fontWeight: 600 }}>Leave left this year</span>
            {left.length === 0 && <span className="hr3-muted">No leave types with yearly days yet.</span>}
            {left.map((b) => (
              <div key={b.type.id} className="hr3-left-row">
                <span>{b.type.name.replace(/ leave$/i, "")}</span>
                <Bar value={b.left ?? 0} max={b.entitled ?? 0} />
                <b>{b.left}<small> / {b.entitled}</small></b>
              </div>
            ))}
            {(s.late > 0 || s.absent > 0) && <span className="hr3-muted">This month: {s.late} late · {s.absent} absent</span>}
          </div>
        </section>
      </div>

      <section className="hr3-card">
        <div className="hr3-cardhead"><h2>Days</h2><MonthNav month={month} base="/hr/me" /></div>
        <DayRows days={days} today={today} />
      </section>

      <section className="hr3-card hr3-pad" id="fix">
        <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Fix a day</h2>
        <p className="hr3-muted" style={{ marginTop: 0 }}>Forgot to clock in or out, or clocked the wrong time? Your manager approves the change.</p>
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

      <section className="hr3-card hr3-pad" id="overtime">
        <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Overtime</h2>
        <p className="hr3-muted" style={{ marginTop: 0 }}>Worked past your shift? Ask for it here; approved overtime is paid with your salary.</p>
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
  );
}
