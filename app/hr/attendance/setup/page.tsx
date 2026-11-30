import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { shifts, holidays, sites, shopNow, attendanceFrom } from "@/lib/attendance";
import { hhmm } from "@/lib/attendance-calc";
import { saveShift, saveHoliday, deleteHoliday, saveSite, saveAttendanceFrom } from "@/lib/attendance-actions";
import { ShiftForm, HolidayForm, DeleteHoliday, SiteForm, AttendanceFromForm } from "@/components/attendance-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Badge } from "@/components/hr3-view";

export const metadata = { title: "Shifts & locations" };

const WD = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const days = (d: number[]) => (d.length === 7 ? "Every day" : d.join() === "1,2,3,4,5,6" ? "Mon–Sat" : d.join() === "1,2,3,4,5" ? "Mon–Fri" : d.map((x) => WD[x]).join(" "));
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Shifts, public holidays, each branch's pin for GPS clock-in, and when attendance starts. Look: the Astryx preview (.hr3). */
export default async function Setup() {
  const user = await requirePermission("hr.attendance.manage");
  const co = user.companyId;
  const { today } = shopNow();
  const year = today.slice(0, 4);
  const [shiftList, hols, siteList, startsOn] = await Promise.all([shifts(co), holidays(co, `${year}-01-01`, `${Number(year) + 1}-12-31`), sites(co, await seenLocations()), attendanceFrom(co)]);

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance", href: "/hr/attendance" }, { label: "Shifts & locations" }]} />
      <header className="hr3-head"><div><div className="hr3-kicker">Attendance</div><h1>Shifts &amp; locations</h1></div></header>

      <div className="hr3-two">
        <section className="hr3-card">
          <div className="hr3-cardhead"><h2>Shifts</h2><span className="hr3-muted">Late counts from the start plus the grace minutes</span></div>
          {shiftList.map((s) => (
            <details key={s.id} className={`hr3-edit${s.is_active ? "" : " retired"}`}>
              <summary>
                <div><b>{s.name}</b> {s.is_default && <Badge label="Default" tone="leave" />}{!s.is_active && <span className="hr3-muted"> · retired</span>}
                  <div className="hr3-muted">{hhmm(s.start)} – {hhmm(s.end)} · {days(s.days)} · late after {s.grace} min · break {s.brk ? `${s.brk} min` : "none"}</div></div>
                <span className="hr3-muted">{s.staff} staff</span><span className="hr3-editlink">Edit</span>
              </summary>
              <div><ShiftForm action={saveShift} value={{ id: s.id, code: s.code, name: s.name, start_time: s.start_time, end_time: s.end_time, grace: s.grace, brk: s.brk, days: s.days, is_default: s.is_default, is_active: s.is_active }} /></div>
            </details>
          ))}
          <details className="hr3-edit" open={shiftList.length === 0}>
            <summary><div><b>Add a shift</b><div className="hr3-muted">A shift may run past midnight: end before start.</div></div><span /><span className="hr3-editlink">Add</span></summary>
            <div><ShiftForm action={saveShift} value={{ code: shiftList.length ? "" : "DAY", name: shiftList.length ? "" : "Day shift", start_time: "09:00", end_time: "18:00", grace: 10, brk: 60, days: [1, 2, 3, 4, 5, 6], is_default: shiftList.length === 0, is_active: true }} /></div>
          </details>
        </section>

        <div className="hr3-col">
          <section className="hr3-card">
            <div className="hr3-cardhead"><h2>Branch locations</h2><span className="hr3-muted">GPS indoors can be 50–200 m off</span></div>
            {siteList.map((s) => (
              <details key={s.id} className="hr3-edit">
                <summary>
                  <div><b>{s.name}</b><div className="hr3-muted">{s.lat ? `${Number(s.lat).toFixed(5)}, ${Number(s.lng).toFixed(5)} · ${s.radius} m` : "No pin: clock-ins here are not checked"} · {s.staff} staff</div></div>
                  {s.lat ? <Badge label="Pin set" tone="approved" /> : <Badge label="No pin" />}<span className="hr3-editlink">Edit</span>
                </summary>
                <div><SiteForm action={saveSite} id={s.id} lat={s.lat} lng={s.lng} radius={s.radius} /></div>
              </details>
            ))}
          </section>

          <section className="hr3-card">
            <div className="hr3-cardhead"><h2>Public holidays</h2></div>
            <div style={{ padding: "0 20px 14px" }}><HolidayForm action={saveHoliday} /></div>
            {hols.map((h) => (
              <div key={h.id} className="hr3-setrow"><div><b>{h.name}</b><div className="hr3-muted">{longDay(h.day)} {h.day.slice(0, 4)}</div></div><span /><DeleteHoliday action={deleteHoliday} id={h.id} /></div>
            ))}
            {hols.length === 0 && <div className="hr3-setrow"><span className="hr3-muted">No holidays yet. A holiday is nobody&rsquo;s working day.</span></div>}
          </section>

          {startsOn && (
            <section className="hr3-card">
              <div className="hr3-cardhead"><h2>Attendance starts</h2></div>
              <div style={{ padding: "0 20px 16px" }}>
                <p className="hr3-muted" style={{ marginTop: 0 }}>Nobody is present or absent before this day; each person starts at the later of this and their joining date.</p>
                <AttendanceFromForm action={saveAttendanceFrom} value={startsOn} />
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
