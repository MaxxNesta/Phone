import Link from "next/link";
import { Cake } from "lucide-react";
import { redirect } from "next/navigation";
import { requireUser, can } from "@/lib/auth";
import { hrDashboard, type TodayRow } from "@/lib/hr-dashboard";
import { hhmm, hours, addDays } from "@/lib/attendance-calc";
import { leaveSpan } from "@/lib/leave";
import { money } from "@/lib/format";
import { decideCorrection, decideOvertime } from "@/lib/attendance-actions";
import { decideLeave } from "@/lib/leave-actions";
import { DecideButtons } from "@/components/attendance-forms";
import { DecideLeave } from "@/components/leave-forms";
import { DayBadge, initials } from "@/components/hr3-view";

export const metadata = { title: "HR" };

const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const TINT = ["peri", "salmon", "honey", "sage"];
const greeting = (h: number) => (h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening");
const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
/** Who needs a look first: not in, then late, then the rest. */
const rank = (r: TodayRow) => (r.day.status === "NOT_IN" ? 0 : r.day.late ? 1 : r.day.in != null ? 2 : 3);

/**
 * HR dashboard (2026-12-01): today's attendance, what waits for you, leave
 * this week, the latest payroll and the month. Everything comes from
 * lib/hr-dashboard.ts in two rounds of queries. Someone without the team's
 * attendance or the staff list goes to the first page they may open.
 */
export default async function HrHome() {
  const u = await requireUser();
  if (!can(u, "hr.attendance.view") && !can(u, "hr.employees.view")) {
    if (can(u, "hr.advances")) redirect("/hr/advances");
    if (can(u, "hr.salary.view") || can(u, "hr.payroll.accounting") || can(u, "hr.payroll.prepare")) redirect("/hr/payroll");
    redirect("/hr/me");
  }
  const d = await hrDashboard(u);
  const rows = d.todayRows;
  const due = rows.filter((r) => r.day.scheduled || r.day.in != null);
  const inNow = rows.filter((r) => r.day.in != null);
  const late = rows.filter((r) => r.day.late > 0).length;
  const onLeave = rows.filter((r) => r.day.status === "LEAVE").length;
  const notIn = rows.filter((r) => r.day.status === "NOT_IN").length;
  const nowHour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: process.env.DISPLAY_TZ ?? "Asia/Yangon" }).format(new Date()));

  // Arrivals by hour, 6:00 to 13:00; late ones counted apart.
  const hoursAxis = [6, 7, 8, 9, 10, 11, 12, 13];
  const arrivals = hoursAxis.map((h) => {
    const at = inNow.filter((r) => Math.floor((r.day.in ?? 0) / 60) === h);
    return { h, n: at.length, late: at.some((r) => r.day.late > 0) };
  });
  const peak = Math.max(1, ...arrivals.map((a) => a.n));

  const worked = inNow.map((r) => r.day.worked);
  const avg = worked.length ? Math.round(worked.reduce((a, b) => a + b, 0) / worked.length) : 0;
  const shiftLen = d.shift ? Math.max(1, d.shift.end - d.shift.start) : 540;
  const ring = Math.min(1, avg / shiftLen);

  const leaveOn = (day: string) => d.leave.filter((l) => l.status === "APPROVED" && l.start_date <= day && l.end_date >= day);
  const week = WD.map((label, i) => ({ label, day: addDays(d.weekFrom, i) }));
  const weekLeave = d.leave.filter((l) => l.start_date <= d.weekTo && l.end_date >= d.weekFrom).slice(0, 4);
  const lead = (new Date(`${d.monthFrom}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monthDays = Number(d.monthTo.slice(8));
  const list = [...rows].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 8);
  const pay = d.payroll;
  const payNet = pay ? Number(pay.net) : 0, payDed = pay ? Number(pay.deductions) : 0, payGross = pay ? Number(pay.gross) : 0;

  return (
    <div className="hrx">
      <section className="hrx-hello">
        <div>
          <h1>{greeting(nowHour)}, {u.name.split(/\s+/)[0]}</h1>
          <div className="hrx-row">
            <span className="hrx-pill">{longDate(d.today)}</span>
            {can(u, "hr.employees.edit") && <Link className="hrx-pill ink" href="/hr/employees/new">+ Add employee</Link>}
            {d.can.pay && <Link className="hrx-pill" href="/hr/payroll">Payroll</Link>}
          </div>
        </div>
        <div className="hrx-heads">
          {d.heads && <div><b>{d.heads.active}{d.heads.joined > 0 && <em>+{d.heads.joined}</em>}</b><span>Employees</span></div>}
          {d.can.att && <div><b>{inNow.length}{due.length > 0 && <em>{Math.round((inNow.length / due.length) * 100)}%</em>}</b><span>In today</span></div>}
          {d.can.att && <div><b>{late}</b><span>Late today</span></div>}
          {d.can.att && <div><b>{onLeave}</b><span>On leave</span></div>}
        </div>
      </section>

      <section className="hrx-grid4">
        {d.can.att && (
          <article className="hrx-card forest">
            <div className="hrx-cardhead"><span>Present today</span><Link href="/hr/attendance" className="hrx-go lime" aria-label="Open attendance">↗</Link></div>
            <div className="hrx-hero">{inNow.length}<small> / {due.length}</small></div>
            <div className="hrx-arrivals" role="img" aria-label="Arrivals by hour">
              {arrivals.map((a) => <i key={a.h} className={a.n ? (a.late ? "late" : "on") : ""} style={{ height: `${a.n ? Math.max(12, (a.n / peak) * 100) : 26}%` }} />)}
            </div>
            <div className="hrx-axis"><span>06:00</span><span>09:00</span><span>13:00</span></div>
            <div className="hrx-foot">{late} late · {notIn} not in yet · {onLeave} on leave</div>
          </article>
        )}

        {d.can.att && (
          <article className="hrx-card center">
            <div className="hrx-cardhead"><span>Time tracking</span><Link href="/hr/attendance" className="hrx-go" aria-label="Open attendance">↗</Link></div>
            <div className="hrx-ring" style={{ ["--p" as string]: ring }}>
              <svg viewBox="0 0 170 170" aria-hidden="true"><circle cx="85" cy="85" r="70" className="t" />{ring > 0 && <circle cx="85" cy="85" r="70" className="f" pathLength={100} />}</svg>
              <div><b>{hhmm(avg)}</b><span>Average so far</span></div>
            </div>
            <span className="hrx-sub">{d.shift ? `${d.shift.name} ${hhmm(d.shift.start)} – ${hhmm(d.shift.end)}` : "No default shift"} · {inNow.length} in</span>
          </article>
        )}

        {d.can.att && (
          <article className="hrx-card">
            <div className="hrx-cardhead"><span>Leave this week</span><span className="hrx-sub">{d.weekFrom.slice(8)} – {d.weekTo.slice(8)} {monthName(d.weekTo).split(" ")[0].slice(0, 3)}</span></div>
            <div className="hrx-week">
              {week.map((w) => <span key={w.day} className="wd">{w.label}</span>)}
              {week.map((w) => (
                <span key={w.day} className={`dd${w.day === d.today ? " today" : d.holidays.has(w.day) ? " hol" : leaveOn(w.day).length ? " leave" : w.day < d.today ? " past" : ""}`}
                  title={d.holidays.get(w.day) ?? (leaveOn(w.day).map((l) => l.employee_name).join(", ") || undefined)}>{Number(w.day.slice(8))}</span>
              ))}
            </div>
            <div className="hrx-list">
              {weekLeave.length === 0 && <span className="hrx-sub">Nobody is off this week.</span>}
              {weekLeave.map((l, i) => (
                <div key={l.id} className="hrx-person">
                  <span className={`hrx-av ${TINT[i % TINT.length]}`}>{initials(l.employee_name)}</span>
                  <span><b>{l.employee_name}</b><small>{l.type_name.replace(/ leave$/i, "")} · {leaveSpan(l)}</small></span>
                  <span className={`hrx-chip ${l.status === "APPROVED" ? "ok" : "wait"}`}>{l.status === "APPROVED" ? "Approved" : "Waiting"}</span>
                </div>
              ))}
            </div>
          </article>
        )}

        <article className="hrx-card">
          <div className="hrx-cardhead"><span>Waiting for you</span>{d.approvals.length > 0 && <span className="hrx-chip lime">{d.approvals.length}</span>}</div>
          <div className="hrx-list">
            {d.approvals.length === 0 && <span className="hrx-sub">All done. Requests from your team show up here.</span>}
            {d.approvals.slice(0, 4).map((a) => (
              <div key={a.kind + a.id} className="hrx-person">
                <span className={`hrx-av ${a.kind === "LEAVE" ? "peri" : a.kind === "OVERTIME" ? "salmon" : "honey"}`}>{initials(a.name)}</span>
                <span><b>{a.name} · {a.kind === "LEAVE" ? "Leave" : a.kind === "OVERTIME" ? "Overtime" : "Fix a day"}</b><small>{a.title}</small></span>
                {a.kind === "FIX" ? <DecideButtons action={decideCorrection} id={a.id} compact />
                  : a.kind === "OVERTIME" ? <DecideButtons action={decideOvertime} id={a.id} compact />
                  : <DecideLeave action={decideLeave} id={a.id} label={a.hrStep ? "Approve" : "Approve, send to HR"} compact />}
              </div>
            ))}
            {d.approvals.length > 4 && <Link href="/hr/approvals" className="hrx-more">See all {d.approvals.length}</Link>}
          </div>
        </article>
      </section>

      <section className="hrx-split">
        {d.can.att && (
          <article className="hrx-card flush wide">
            <div className="hrx-cardhead pad"><span className="hrx-h2">Who’s in today</span><Link href="/hr/attendance" className="hrx-pill sm">See all {rows.length}</Link></div>
            <div className="hrx-scroll">
              <table className="hrx-table">
                <thead><tr><th>Name</th><th>Branch</th><th>In</th><th>Out</th><th>Hours</th><th className="r">Status</th></tr></thead>
                <tbody>
                  {list.length === 0 && <tr><td colSpan={6} className="hrx-sub">Nobody is on attendance yet. Set clock-in on each employee.</td></tr>}
                  {list.map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/hr/attendance/${r.id}`} className="hrx-person plain"><span className="hrx-av honey">{initials(r.name)}</span><span><b>{r.name}</b><small>{r.role ?? "—"}</small></span></Link></td>
                      <td>{r.branch}</td>
                      <td className={r.day.late ? "late" : ""}>{r.day.in != null ? hhmm(r.day.in) : "—"}</td>
                      <td>{r.day.out != null ? hhmm(r.day.out) : "—"}</td>
                      <td>{r.day.worked ? hours(r.day.worked) : "—"}</td>
                      <td className="r"><DayBadge day={r.day} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>
        )}

        <div className="hrx-col">
          {d.can.pay && (
            <article className="hrx-card">
              <div className="hrx-cardhead"><span>{pay ? `${monthName(pay.period_start)} payroll` : "Payroll"}</span>{pay && <span className={`hrx-chip ${pay.draft ? "wait" : "ok"}`}>{pay.draft ? "Draft" : "Posted"}</span>}</div>
              {pay && payGross > 0 ? (
                <>
                  <div className="hrx-legend"><span>Net {Math.round((payNet / payGross) * 100)}%</span><span>Deductions {Math.round((payDed / payGross) * 100)}%</span></div>
                  <div className="hrx-split-bar"><i className="lime" style={{ flex: payNet }} /><i className="hatch" style={{ flex: Math.max(payDed, payGross * 0.02) }} /></div>
                  <div className="hrx-pay">
                    <span><small>Net to pay · {pay.staff} payslip{pay.staff === 1 ? "" : "s"}</small><b>{money(pay.net)}</b></span>
                    <Link href="/hr/payroll" className="hrx-pill ink sm">Review</Link>
                  </div>
                </>
              ) : <span className="hrx-sub">No payroll run yet. <Link href="/hr/payroll">Start one</Link>.</span>}
            </article>
          )}

          {d.can.people && (
            <article className="hrx-card">
              <div className="hrx-cardhead"><span><Cake size={15} aria-hidden="true" /> Birthdays in {monthName(d.monthFrom).split(" ")[0]}</span>{d.birthdays.length > 0 && <span className="hrx-chip lime">{d.birthdays.length}</span>}</div>
              <div className="hrx-list">
                {d.birthdays.length === 0 && <span className="hrx-sub">None this month. Add birthdays on each employee&apos;s page.</span>}
                {d.birthdays.slice(0, 5).map((b, i) => {
                  const day = `${d.today.slice(0, 5)}${b.md}`;
                  return (
                    <Link key={b.id} href={`/hr/employees/${b.id}`} className="hrx-person plain">
                      <span className={`hrx-av ${TINT[i % TINT.length]}`}>{initials(b.name)}</span>
                      <span><b>{b.name}</b><small>{b.position ?? "—"}</small></span>
                      <span className={`hrx-chip ${day === d.today ? "lime" : day < d.today ? "past" : "ok"}`}>{day === d.today ? "Today" : `${Number(b.md.slice(3))} ${monthName(d.monthFrom).slice(0, 3)}`}</span>
                    </Link>
                  );
                })}
                {d.birthdays.length > 5 && <span className="hrx-sub">and {d.birthdays.length - 5} more</span>}
              </div>
            </article>
          )}

          {d.can.att && (
            <article className="hrx-card">
              <div className="hrx-cardhead"><span>{monthName(d.monthFrom)}</span><Link href="/hr/leave" className="hrx-go" aria-label="Open leave">↗</Link></div>
              <div className="hrx-month">
                {WD.map((w) => <span key={w} className="wd">{w}</span>)}
                {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
                {Array.from({ length: monthDays }, (_, i) => {
                  const day = `${d.monthFrom.slice(0, 8)}${String(i + 1).padStart(2, "0")}`;
                  const cls = day === d.today ? "today" : d.holidays.has(day) ? "hol" : leaveOn(day).length ? "leave" : day < d.today ? "past" : "";
                  return <span key={day} className={`dd ${cls}`} title={d.holidays.get(day) ?? (leaveOn(day).map((l) => l.employee_name).join(", ") || undefined)}>{i + 1}</span>;
                })}
              </div>
              <div className="hrx-key"><span><i className="today" />Today</span><span><i className="leave" />Leave</span><span><i className="hol" />Holiday</span></div>
            </article>
          )}
        </div>
      </section>
    </div>
  );
}
