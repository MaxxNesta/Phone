import Link from "next/link";
import { Users, AlarmClockOff, UserX, MapPinOff, ClipboardCheck, Settings2, Plane } from "lucide-react";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, attendanceDays, pendingCorrections, shopNow } from "@/lib/attendance";
import { hhmm, hours, addDays, STATUS_LABEL } from "@/lib/attendance-calc";
import { StatusPill, Flags } from "@/components/attendance-view";
import { DataTable, type DataRow } from "@/components/data-table";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Attendance" };

/** Who is in on one day (today by default), for the branches this person sees. */
export default async function Attendance({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const sp = await searchParams;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") && sp.date! <= today ? sp.date! : today;
  const people = await staff(co, seen);
  const [{ rows, shifts }, pending] = await Promise.all([attendanceDays(co, people, day, day), pendingCorrections(co, seen)]);
  const list = rows.map((r) => ({ ...r, d: r.days[0] }));
  const scheduled = list.filter((r) => r.d.scheduled || r.d.in != null);
  const inCount = list.filter((r) => r.d.in != null).length;
  const late = list.filter((r) => r.d.status === "LATE" || (r.d.status === "WORKING" && r.d.late > 0)).length;
  const missing = list.filter((r) => r.d.status === "ABSENT" || r.d.status === "NOT_IN").length;
  const flagged = list.filter((r) => r.d.flags.some((f) => f !== "MANUAL")).length;
  const onLeave = list.filter((r) => r.d.status === "LEAVE" || (r.d.leave && r.d.scheduled)).length;
  const manage = can(user, "hr.attendance.manage");
  const departments = [...new Set(people.map((p) => p.department).filter(Boolean))].sort() as string[];
  const statuses = [...new Set(list.map((r) => r.d.status))].filter((s) => s !== "UPCOMING");

  const data: DataRow[] = list.map(({ person: p, shift, d }) => ({
    key: p.id,
    searchText: [p.code, p.full_name, p.department, p.position, p.branch].filter(Boolean).join(" ").toLowerCase(),
    facet: { status: d.status, department: p.department ?? "", flagged: d.flags.some((f) => f !== "MANUAL") ? "yes" : "no" },
    sort: { code: p.code, name: p.full_name, in: d.in ?? 99999, out: d.out ?? -1, worked: d.worked, status: d.status },
    csv: { code: p.code, name: p.full_name, department: p.department ?? "", branch: p.branch, shift: shift?.code ?? "",
      status: STATUS_LABEL[d.status], in: hhmm(d.in), out: d.out != null ? hhmm(d.out) : "", worked: hours(d.worked),
      late: d.late || "", notes: d.flags.join(" ") },
    node: (
      <tr key={p.id}>
        <td className="code"><Link href={`/hr/attendance/${p.id}?month=${day.slice(0, 7)}`}>{p.code}</Link></td>
        <td className="wrap"><strong>{p.full_name}</strong>{p.position && <div className="subline">{p.position}</div>}</td>
        <td>{p.department ?? "—"}</td>
        <td>{shift ? `${hhmm(shift.start)}–${hhmm(shift.end)}` : <span className="fa-muted">No shift</span>}</td>
        <td><StatusPill status={d.status} late={d.late} /></td>
        <td className="r num">{hhmm(d.in)}</td>
        <td className="r num">{d.out != null ? hhmm(d.out) : "—"}</td>
        <td className="r num">{hours(d.worked)}</td>
        <td><Flags day={d} />{d.leave && <span className="fa-muted">{d.leave}</span>}</td>
      </tr>
    ),
  }));

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Attendance" }]} />
      <div className="fa-head">
        <div><h1>Attendance <HelpHint label="About attendance">Who clocked in on a day, worked out from punches, shifts and holidays. Click an ID for that person&rsquo;s month.</HelpHint></h1></div>
        <div className="fa-head-actions">
          <Link className="ie-btn" href="/hr/attendance/corrections"><ClipboardCheck size={15} aria-hidden="true" /> Corrections{pending ? ` (${pending})` : ""}</Link>
          {manage && <Link className="ie-btn" href="/hr/attendance/setup"><Settings2 size={15} aria-hidden="true" /> Shifts &amp; locations</Link>}
        </div>
      </div>

      <form className="att-daynav" method="get">
        <Link className="ie-btn sm" href={`/hr/attendance?date=${addDays(day, -1)}`}>‹</Link>
        <input type="date" name="date" defaultValue={day} max={today} />
        <button type="submit" className="ie-btn sm">Show</button>
        {day < today && <Link className="ie-btn sm" href={`/hr/attendance?date=${addDays(day, 1)}`}>›</Link>}
        {day !== today && <Link className="ie-btn sm" href="/hr/attendance">Today</Link>}
      </form>

      {!shifts.some((s) => s.is_active) && (
        <div className="alert">No shift is set up yet, so nobody can be late or absent. {manage ? <Link href="/hr/attendance/setup">Add a shift</Link> : "Ask an HR manager to add one."}</div>
      )}

      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<Users size={16} aria-hidden="true" />} label="Present" value={`${inCount}/${scheduled.length}`} hint="Clocked in, out of everyone due to work this day." />
        <KpiCard icon={<AlarmClockOff size={16} aria-hidden="true" />} label="Late" value={late} tone={late ? "warn" : undefined} hint="Clocked in after the shift start plus its grace minutes." />
        <KpiCard icon={<UserX size={16} aria-hidden="true" />} label={day === today ? "Not in / absent" : "Absent"} value={missing} tone={missing ? "bad" : undefined} hint="Due to work and no clock-in: not in yet while the shift is on, absent once it is over." />
        <KpiCard icon={<Plane size={16} aria-hidden="true" />} label="On leave" value={onLeave} hint="Approved leave on this day, full or half." />
        <KpiCard icon={<MapPinOff size={16} aria-hidden="true" />} label="Flagged" value={flagged} tone={flagged ? "warn" : undefined} hint="Clocked in outside the branch radius, with no location, or with a fake location." />
      </div>

      <section className="card">
        {people.length === 0 ? (
          <div className="fa-empty"><strong>Nobody is on attendance</strong><span>Active employees appear here unless their clock-in is set to Not on attendance.</span></div>
        ) : (
          <DataTable
            rows={data}
            storageKey="hr-attendance"
            csvFilename={`attendance-${day}.csv`}
            searchPlaceholder="Search ID, name, department…"
            defaultSort={{ key: "code", dir: "asc" }}
            filters={[
              { key: "status", allLabel: "All statuses", label: "Status", options: statuses.map((s) => ({ value: s, label: STATUS_LABEL[s] })) },
              { key: "department", allLabel: "All departments", label: "Department", options: departments.map((d) => ({ value: d, label: d })) },
              { key: "flagged", allLabel: "Flagged or not", label: "Flagged", options: [{ value: "yes", label: "Flagged" }, { value: "no", label: "Not flagged" }] },
            ]}
            columns={[
              { key: "code", label: "ID", sortable: true },
              { key: "name", label: "Name", sortable: true },
              { key: "department", label: "Department" },
              { key: "shift", label: "Shift" },
              { key: "status", label: "Status", sortable: true },
              { key: "in", label: "In", sortable: true, align: "r" },
              { key: "out", label: "Out", sortable: true, align: "r" },
              { key: "worked", label: "Worked", sortable: true, align: "r" },
              { key: "notes", label: "Notes" },
            ]}
          />
        )}
      </section>
    </div>
  );
}
