import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { shifts, holidays, sites, shopNow, attendanceFrom } from "@/lib/attendance";
import { hhmm } from "@/lib/attendance-calc";
import { saveShift, saveHoliday, deleteHoliday, saveSite, saveAttendanceFrom } from "@/lib/attendance-actions";
import { ShiftForm, HolidayForm, DeleteHoliday, SiteForm, AttendanceFromForm } from "@/components/attendance-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Shifts & locations" };

const WD = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Shifts, public holidays, and each branch's pin for GPS clock-in. */
export default async function Setup() {
  const user = await requirePermission("hr.attendance.manage");
  const co = user.companyId;
  const { today } = shopNow();
  const year = today.slice(0, 4);
  const [shiftList, hols, siteList, startsOn] = await Promise.all([shifts(co), holidays(co, `${year}-01-01`, `${Number(year) + 1}-12-31`), sites(co, await seenLocations()), attendanceFrom(co)]);
  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: "Shifts & locations" }]} />
      <div className="fa-head"><div><h1>Shifts &amp; locations</h1></div></div>

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Branch locations <HelpHint label="About branch locations">Staff set to clock in at the branch are checked against this pin. Outside the radius they can still clock in; the day is flagged for you. GPS indoors can be 50–200 m off, so 100–150 m is a fair radius.</HelpHint></h2></div>
        {siteList.map((s) => (
          <div key={s.id} className="att-site">
            <div><strong>{s.name}</strong> <span className="fa-muted">{s.code} · {s.staff} staff</span>
              {s.lat ? <div className="subline">Pin set · {s.radius} m</div> : <div className="subline">No pin: clock-ins here are not checked</div>}</div>
            <SiteForm action={saveSite} id={s.id} lat={s.lat} lng={s.lng} radius={s.radius} />
          </div>
        ))}
      </section>

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Shifts <HelpHint label="About shifts">Late counts from the start plus the grace minutes. The break is taken off a single long session. Staff with no shift on their employee page work the default.</HelpHint></h2></div>
        {shiftList.length > 0 && (
          <div className="tablewrap"><table>
            <thead><tr><th>Code</th><th>Name</th><th>Hours</th><th>Days</th><th className="r">Grace</th><th className="r">Break</th><th className="r">Staff</th><th /></tr></thead>
            <tbody>{shiftList.map((s) => (
              <tr key={s.id} className={s.is_active ? "" : "att-off"}>
                <td className="code">{s.code}</td><td>{s.name}{s.is_default && <span className="fa-pill ready" style={{ marginLeft: 6 }}>Default</span>}{!s.is_active && <span className="fa-muted"> · retired</span>}</td>
                <td className="num">{hhmm(s.start)}–{hhmm(s.end)}</td><td>{s.days.map((d) => WD[d]).join(" ")}</td>
                <td className="r num">{s.grace}m</td><td className="r num">{s.brk}m</td><td className="r num">{s.staff}</td><td />
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {shiftList.map((s) => (
          <details key={s.id} className="att-edit"><summary>Edit {s.code}</summary>
            <ShiftForm action={saveShift} value={{ id: s.id, code: s.code, name: s.name, start_time: s.start_time, end_time: s.end_time, grace: s.grace, brk: s.brk, days: s.days, is_default: s.is_default, is_active: s.is_active }} />
          </details>
        ))}
        <details className="att-edit" open={shiftList.length === 0}><summary>Add a shift</summary>
          <ShiftForm action={saveShift} value={{ code: shiftList.length ? "" : "DAY", name: shiftList.length ? "" : "Day shift", start_time: "09:00", end_time: "18:00", grace: 10, brk: 60, days: [1, 2, 3, 4, 5, 6], is_default: shiftList.length === 0, is_active: true }} />
        </details>
      </section>

      {startsOn && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>Attendance starts <HelpHint label="About the start date">Nobody is counted present or absent before this day. Each person starts at the later of this and their joining date (or the day they were added). Set with the first shift.</HelpHint></h2></div>
          <AttendanceFromForm action={saveAttendanceFrom} value={startsOn} />
        </section>
      )}

      <section className="card fa-panel">
        <div className="fa-panel-head"><h2>Public holidays</h2></div>
        <HolidayForm action={saveHoliday} />
        {hols.length > 0 ? (
          <div className="tablewrap" style={{ marginTop: "var(--s3)" }}><table>
            <tbody>{hols.map((h) => (
              <tr key={h.id}><td className="nowrap num">{h.day}</td><td>{WD[new Date(`${h.day}T00:00:00Z`).getUTCDay() || 7]}</td><td>{h.name}</td>
                <td className="r"><DeleteHoliday action={deleteHoliday} id={h.id} /></td></tr>
            ))}</tbody>
          </table></div>
        ) : <p className="fa-muted">No holidays for {year} yet. A holiday is nobody&rsquo;s working day; someone who clocks in anyway is counted present.</p>}
      </section>
    </div>
  );
}
