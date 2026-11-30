import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth";
import { sql } from "@/lib/db";
import { seenLocations } from "@/lib/branch-scope";
import { staff, attendanceDays, corrections, shopNow, overtime } from "@/lib/attendance";
import { hhmm, hours } from "@/lib/attendance-calc";
import { requestCorrection, requestOvertime, cancelOvertime } from "@/lib/attendance-actions";
import { CorrectionForm, ApproveOvertime, CancelButton } from "@/components/attendance-forms";
import { MonthNav, monthRange } from "@/components/attendance-view";
import { DayBadge, Badge, dayNote, dayLabel, initials } from "@/components/hr3-view";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "Attendance sheet" };

const TONE: Record<string, [string, string]> = { PENDING: ["Waiting", "waiting"], APPROVED: ["Approved", "approved"], REJECTED: ["Rejected", "rejected"], CANCELLED: ["Cancelled", ""] };

/**
 * One employee's month (2026-11-30): the totals, each day with its overtime
 * (paid in one tap by a manager), fixing a day, and the history of fixes and
 * overtime. Look: the Astryx preview (.hr3, #sheet).
 */
export default async function Sheet({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ month?: string; fix?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const id = (await params).id;
  const [person] = await staff(co, await seenLocations(), id);
  if (!person) notFound();
  const { today } = shopNow();
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const fixDay = /^\d{4}-\d{2}-\d{2}$/.test(sp.fix ?? "") ? sp.fix! : undefined;
  const { from, to } = monthRange(month);
  const [{ rows }, list, [mgr], ot] = await Promise.all([
    attendanceDays(co, [person], from, to),
    corrections(co, null, { employeeId: id }),
    sql`select 1 from employee e join employee m on m.id = e.manager_id where e.id = ${id} and m.user_id = ${user.id}`,
    overtime(co, null, { employeeId: id, from, to }),
  ]);
  const { days, summary: s, shift } = rows[0];
  // Attendance managers and the line manager decide at once; nobody decides their own days here.
  const mayFix = person.user_id !== user.id && (can(user, "hr.attendance.manage") || !!mgr);
  const otOf = (day: string) => ot.find((x) => x.day === day && (x.status === "APPROVED" || x.status === "PENDING")) ?? null;
  const approvedOt = ot.filter((o) => o.status === "APPROVED").reduce((t, o) => t + o.minutes, 0);
  const history = [
    ...list.filter((c) => c.day >= from && c.day <= to).map((c) => ({ key: `c${c.id}`, day: c.day, what: `Fix · ${[c.in_at ? `in ${c.in_at}` : "", c.out_at ? `out ${c.out_at}` : ""].filter(Boolean).join(", ")}`, reason: c.reason, status: c.status, by: c.decided_by, id: null as string | null })),
    ...ot.map((o) => ({ key: `o${o.id}`, day: o.day, what: `Overtime · ${hours(o.minutes)}`, reason: o.reason ?? "", status: o.status, by: o.decided_by, id: o.id })),
  ].sort((a, b) => b.day.localeCompare(a.day));

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: person.code }]} />
      <header className="hr3-head">
        <div className="hr3-who">
          <span className="hr3-av" style={{ width: 44, height: 44, fontSize: 15 }} aria-hidden="true">{initials(person.full_name)}</span>
          <span><h1 style={{ margin: 0 }}>{person.full_name}</h1>
            <span className="hr3-kicker">{person.code} · {person.branch}{person.department ? ` · ${person.department}` : ""}{shift ? ` · ${shift.name} ${hhmm(shift.start)}–${hhmm(shift.end)}` : " · no shift"}{person.manager ? ` · reports to ${person.manager}` : ""}</span></span>
        </div>
        <div className="hr3-actions"><MonthNav month={month} base={`/hr/attendance/${id}`} />{mayFix && <a className="hr3-btn" href="#fix">Fix a day</a>}</div>
      </header>

      <section className="hr3-card">
        <div className="hr3-stats six">
          <div className="hr3-stat"><span>Present</span><b>{s.present}<small>/ {s.workDays}</small></b></div>
          <div className="hr3-stat"><span>Late</span><b>{s.late}</b></div>
          <div className="hr3-stat"><span>Absent</span><b style={s.absent ? { color: "#b91c1c" } : undefined}>{s.absent}</b></div>
          <div className="hr3-stat"><span>Average in</span><b>{hhmm(s.avgIn)}</b></div>
          <div className="hr3-stat"><span>Worked</span><b>{hours(s.worked)}</b></div>
          <div className="hr3-stat"><span>Overtime paid</span><b>{hours(approvedOt)}</b></div>
        </div>
      </section>

      <section className="hr3-card">
        <div className="hr3-sheet-h"><span>Day</span><span>Status</span><span>In – out</span><span>Worked</span><span>Past shift</span><span>Notes</span><span /></div>
        {days.filter((d) => d.day <= today).reverse().map((d) => {
          const n = dayNote(d);
          const o = otOf(d.day);
          return (
            <div key={d.day} className={`hr3-sheet-r${d.day === today ? " today" : ""}${!d.scheduled && d.in == null ? " dim" : ""}`}>
              <b>{dayLabel(d.day)}</b>
              <span><DayBadge day={d} /></span>
              <span className="num">{d.in == null ? "—" : `${hhmm(d.in)} – ${d.out != null ? `${hhmm(d.out)}${d.out >= 1440 ? " +1" : ""}` : "now"}`}</span>
              <span className="num">{hours(d.worked)}</span>
              <span className="num">{d.over ? hours(d.over) : "—"}</span>
              <span className="hr3-muted">{n.flags.length > 0 && <span className="hr3-flag">{n.flags.join(" · ")}</span>}{n.flags.length && n.plain ? " · " : ""}{n.plain}</span>
              <span>
                {o ? <Badge label={`${o.status === "APPROVED" ? "Paid" : "Asked"} ${hours(o.minutes)}`} tone={o.status === "APPROVED" ? "approved" : "waiting"} />
                  : mayFix && d.over > 0 ? <ApproveOvertime action={requestOvertime} employeeId={id} day={d.day} minutes={d.over} label={hours(d.over)} />
                  : mayFix && (d.status === "ABSENT" || d.status === "INCOMPLETE") ? <Link className="hr3-btn ghost sm" href={`/hr/attendance/${id}?month=${month}&fix=${d.day}#fix`}>Fix</Link> : null}
              </span>
            </div>
          );
        })}
      </section>

      {mayFix && (
        <section className="hr3-card hr3-pad" id="fix">
          <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Fix a day</h2>
          <p className="hr3-muted" style={{ marginTop: 0 }}>Sets the day&rsquo;s clock-in and/or clock-out at once. The original punches are kept, marked as replaced.</p>
          <CorrectionForm key={fixDay} action={requestCorrection} employeeId={id} today={today} day={fixDay} applies />
        </section>
      )}

      {history.length > 0 && (
        <section className="hr3-card">
          <div className="hr3-cardhead"><h2>Fixes &amp; overtime this month</h2></div>
          {history.map((h) => (
            <div key={h.key} className="hr3-row">
              <div><b>{dayLabel(h.day)} · {h.what}</b><span className="hr3-muted">{h.reason || "—"}{h.by && h.status !== "PENDING" ? ` · by ${h.by}` : ""}</span></div>
              <div className="hr3-row-end">
                <Badge label={TONE[h.status][0]} tone={TONE[h.status][1]} />
                {h.id && h.status === "APPROVED" && can(user, "hr.attendance.manage") && <CancelButton action={cancelOvertime} id={h.id} />}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
