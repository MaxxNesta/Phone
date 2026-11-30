import Link from "next/link";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, attendanceDays, pendingCorrections, shopNow } from "@/lib/attendance";
import { hhmm, hours, addDays, STATUS_LABEL } from "@/lib/attendance-calc";
import { dayNote } from "@/components/hr3-view";
import { TeamToday, type TeamRow } from "@/components/team-today";

export const metadata = { title: "Attendance" };

const TONE: Record<string, string> = { PRESENT: "present", LATE: "late", WORKING: "in", INCOMPLETE: "incomplete", ABSENT: "absent", HOLIDAY: "holiday", LEAVE: "leave" };
const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** Team today (2026-11-30): who is in on a day, for the branches this person sees. Look: the Astryx preview (.hr3). */
export default async function Attendance({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const sp = await searchParams;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") && sp.date! <= today ? sp.date! : today;
  const people = await staff(co, seen);
  const [{ rows, shifts }, pending] = await Promise.all([attendanceDays(co, people, day, day), pendingCorrections(co, seen)]);
  const list = rows.filter((r) => r.days.length).map((r) => ({ ...r, d: r.days[0] }));
  const due = list.filter((r) => r.d.scheduled || r.d.in != null);
  const inNow = list.filter((r) => r.d.in != null).length;
  const late = list.filter((r) => r.d.late > 0).length;
  const missing = list.filter((r) => r.d.status === "ABSENT" || r.d.status === "NOT_IN").length;
  const onLeave = list.filter((r) => r.d.status === "LEAVE" || (r.d.leave && r.d.scheduled)).length;
  const flagged = list.filter((r) => r.d.flags.some((f) => f !== "MANUAL")).length;
  const manage = can(user, "hr.attendance.manage");
  const branches = [...new Set(people.map((p) => p.branch))];

  const data: TeamRow[] = list.map(({ person: p, shift, d }) => {
    const n = dayNote(d);
    const badge = d.status === "LATE" ? `Late ${hours(d.late)}` : d.status === "WORKING" ? (d.late ? `In · late ${hours(d.late)}` : "In") : STATUS_LABEL[d.status] || "—";
    return {
      id: p.id, code: p.code, name: p.full_name, department: p.department ?? "",
      sub: [p.position ?? p.department, shift ? `${hhmm(shift.start)}–${hhmm(shift.end)}` : "no shift"].filter(Boolean).join(" · "),
      status: d.status, badge, tone: d.status === "WORKING" && d.late ? "late" : TONE[d.status] ?? "",
      inT: hhmm(d.in), outT: d.out != null ? hhmm(d.out) : "—", worked: hours(d.worked),
      note: [...n.flags, n.plain].filter(Boolean).join(" · "), flagged: n.flags.length > 0,
      href: `/hr/attendance/${p.id}?month=${day.slice(0, 7)}`,
    };
  });
  const pct = (n: number) => (due.length ? (n / due.length) * 100 : 0);

  return (
    <div className="hr3">
      <header className="hr3-head">
        <div>
          <div className="hr3-kicker">{longDate(day)}{branches.length === 1 ? ` · ${branches[0]}` : ""}</div>
          <h1>{day === today ? "Team today" : "Team attendance"}</h1>
        </div>
        <div className="hr3-actions">
          <Link className="hr3-btn ghost" href={`/hr/attendance?date=${addDays(day, -1)}`} aria-label="Previous day">‹</Link>
          <form method="get" className="hr3-actions"><input type="date" name="date" defaultValue={day} max={today} className="hr3-input" style={{ width: 150 }} aria-label="Day" /><button type="submit" className="hr3-btn">Show</button></form>
          {day < today && <Link className="hr3-btn ghost" href={`/hr/attendance?date=${addDays(day, 1)}`} aria-label="Next day">›</Link>}
          {day !== today && <Link className="hr3-btn" href="/hr/attendance">Today</Link>}
          <Link className="hr3-btn" href="/hr/attendance/corrections">Corrections &amp; overtime{pending ? ` · ${pending}` : ""}</Link>
          {manage && <Link className="hr3-btn ghost" href="/hr/attendance/setup">Shifts &amp; locations</Link>}
        </div>
      </header>

      {!shifts.some((s) => s.is_active) && (
        <div className="hr3-card hr3-pad">No shift is set up yet, so nobody can be late or absent. {manage ? <Link href="/hr/attendance/setup">Add a shift</Link> : "Ask an HR manager to add one."}</div>
      )}

      <section className="hr3-card hr3-pad">
        <div className="hr3-summary">
          <div><div className="hr3-big">{inNow}<small>/{due.length}</small></div><span className="hr3-muted">{day === today ? "in today" : "came in"}</span></div>
          <div>
            <div className="hr3-bar" style={{ height: 8, display: "flex" }}>
              <i style={{ width: `${pct(inNow - late)}%`, borderRadius: 0 }} />
              <i style={{ width: `${pct(late)}%`, background: "#f59e0b", borderRadius: 0 }} />
              <i style={{ width: `${pct(onLeave)}%`, background: "#0a84ff", borderRadius: 0 }} />
            </div>
            <div className="hr3-legend">
              <span><i style={{ background: "var(--ink)" }} />{inNow - late} on time</span>
              <span><i style={{ background: "#f59e0b" }} />{late} late</span>
              <span><i style={{ background: "#0a84ff" }} />{onLeave} on leave</span>
              <span><i style={{ background: "#ef4444" }} />{missing} {day === today ? "not in" : "absent"}</span>
              {flagged > 0 && <span><i style={{ background: "#fb923c" }} />{flagged} flagged</span>}
            </div>
          </div>
        </div>
      </section>

      {people.length === 0
        ? <div className="hr3-card hr3-pad"><b>Nobody is on attendance</b><div className="hr3-muted">Active employees appear here unless their clock-in is set to Not on attendance.</div></div>
        : <TeamToday rows={data} day={day} />}
    </div>
  );
}
