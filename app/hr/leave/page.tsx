import Link from "next/link";
import { Hourglass, UserCheck, Plane, CalendarDays, Settings2 } from "lucide-react";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, shopNow } from "@/lib/attendance";
import { leaveTypes, leaveRequests, holidaySet, LEAVE_STATUS, leaveStatus, fmtDays, leaveSpan } from "@/lib/leave";
import { requestLeave, decideLeave, cancelLeave } from "@/lib/leave-actions";
import { LeaveForm, DecideLeave, CancelLeave } from "@/components/leave-forms";
import { DataTable, type DataRow } from "@/components/data-table";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Leave" };

/** The team's leave: what waits, who is off today, every request, and leave HR records for someone. */
export default async function Leave() {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const year = Number(today.slice(0, 4));
  const hr = can(user, "hr.leave.manage");
  const [types, all, people, hols] = await Promise.all([
    leaveTypes(co, true), leaveRequests(co, seen), staff(co, seen), holidaySet(co, `${year - 1}-01-01`, `${year + 1}-12-31`),
  ]);
  const waitingManager = all.filter((r) => r.status === "PENDING" && r.manager_user_id);
  const waitingHr = all.filter((r) => r.status === "MANAGER_APPROVED" || (r.status === "PENDING" && !r.manager_user_id));
  const offToday = all.filter((r) => r.status === "APPROVED" && r.start_date <= today && r.end_date >= today);
  // HR decides anything open; a line manager here decides only their own team's first step.
  const decidable = all.filter((r) => r.employee_user_id !== user.id &&
    (hr ? r.status === "PENDING" || r.status === "MANAGER_APPROVED" : r.status === "PENDING" && r.manager_user_id === user.id));

  const data: DataRow[] = all.map((r) => {
    const [label, cls] = leaveStatus(r);
    return {
      key: r.id,
      searchText: [r.employee_code, r.employee_name, r.department, r.type_name, r.reason].filter(Boolean).join(" ").toLowerCase(),
      facet: { status: r.status, type: r.type_code },
      sort: { start: r.start_date, name: r.employee_name, days: Number(r.days), status: r.status },
      csv: { code: r.employee_code, name: r.employee_name, type: r.type_name, start: r.start_date, end: r.end_date,
        part: r.part, days: Number(r.days), status: label, reason: r.reason ?? "", decided: r.decided_by ?? "" },
      node: (
        <tr key={r.id}>
          <td><Link href={`/hr/attendance/${r.employee_id}?month=${r.start_date.slice(0, 7)}`}>{r.employee_code}</Link><div className="subline">{r.employee_name}</div></td>
          <td>{r.type_name}{!r.paid && <span className="fa-muted"> · unpaid</span>}</td>
          <td className="nowrap">{leaveSpan(r)}</td>
          <td className="r num">{fmtDays(r.days)}</td>
          <td className="wrap">{r.reason ?? "—"}{r.decision_note && <div className="subline">{r.decision_note}</div>}</td>
          <td><span className={`fa-pill ${cls}`}>{label}</span>
            {r.manager_by && <div className="subline">manager: {r.manager_by}</div>}
            {r.decided_by && r.status !== "MANAGER_APPROVED" && <div className="subline">by {r.decided_by}</div>}</td>
          <td className="r">{hr && r.status === "APPROVED" && <CancelLeave action={cancelLeave} id={r.id} />}</td>
        </tr>
      ),
    };
  });

  return (
    <div className="fa">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Leave" }]} />
      <div className="fa-head">
        <div><h1>Leave <HelpHint label="About leave">The line manager approves first, then HR. HR approving at either step completes it. Leave HR records for someone is approved as recorded.</HelpHint></h1></div>
        <div className="fa-head-actions">
          <Link className="ie-btn" href="/hr/leave/calendar"><CalendarDays size={15} aria-hidden="true" /> Calendar</Link>
          {hr && <Link className="ie-btn" href="/hr/leave/setup"><Settings2 size={15} aria-hidden="true" /> Types &amp; days</Link>}
        </div>
      </div>

      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<Hourglass size={16} aria-hidden="true" />} label="Waiting for manager" value={waitingManager.length} hint="Asked for; the line manager has not decided yet. HR may approve straight away." />
        <KpiCard icon={<UserCheck size={16} aria-hidden="true" />} label="Waiting for HR" value={waitingHr.length} tone={waitingHr.length ? "warn" : undefined} hint="Approved by the line manager, or with no line manager to ask; HR approves next." />
        <KpiCard icon={<Plane size={16} aria-hidden="true" />} label="On leave today" value={offToday.length} hint="Approved leave covering today." />
      </div>

      {decidable.length > 0 && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>Waiting for you</h2></div>
          <div className="tablewrap"><table>
            <thead><tr><th>Employee</th><th>Leave</th><th>Dates</th><th className="r">Days</th><th>Reason</th><th>Step</th><th /></tr></thead>
            <tbody>{decidable.map((r) => (
              <tr key={r.id}><td>{r.employee_name}<div className="subline">{r.employee_code}</div></td><td>{r.type_name}</td>
                <td className="nowrap">{leaveSpan(r)}</td><td className="r num">{fmtDays(r.days)}</td><td className="wrap">{r.reason ?? "—"}</td>
                <td>{r.status === "PENDING" ? (r.manager_user_id ? "Manager" : "No line manager") : `Manager approved${r.manager_by ? ` (${r.manager_by})` : ""}`}</td>
                <td className="r"><DecideLeave action={decideLeave} id={r.id} label={hr ? "Approve" : "Approve, send to HR"} /></td></tr>
            ))}</tbody>
          </table></div>
        </section>
      )}

      {offToday.length > 0 && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>On leave today</h2></div>
          <div className="lv-today">{offToday.map((r) => (
            <div key={r.id} className="lv-person"><strong>{r.employee_name}</strong><span className="fa-muted">{r.type_name} · {leaveSpan(r)}</span></div>
          ))}</div>
        </section>
      )}

      {hr && (
        <section className="card fa-panel">
          <div className="fa-panel-head"><h2>Record leave for someone</h2></div>
          <p className="fa-muted">For staff without a login, or leave agreed in person. It is approved as recorded and still counts against their days.</p>
          <LeaveForm action={requestLeave} today={today} workDays={null} holidays={[...hols]}
            employees={people.map((p) => ({ id: p.id, label: `${p.code} · ${p.full_name}` }))}
            types={types.map((t) => ({ id: t.id, name: t.name, counts: t.counts, half_days: t.half_days, left: null }))} />
        </section>
      )}

      <section className="card">
        {all.length === 0 ? <div className="fa-empty"><strong>No leave yet</strong><span>Staff ask from My leave; HR can record it here.</span></div> : (
          <DataTable rows={data} storageKey="hr-leave" csvFilename="leave.csv" searchPlaceholder="Search name, type, reason…"
            defaultSort={{ key: "start", dir: "desc" }}
            filters={[
              { key: "status", allLabel: "All statuses", label: "Status", options: Object.entries(LEAVE_STATUS).map(([v, [l]]) => ({ value: v, label: l })) },
              { key: "type", allLabel: "All types", label: "Type", options: types.map((t) => ({ value: t.code, label: t.name })) },
            ]}
            columns={[
              { key: "name", label: "Employee", sortable: true }, { key: "type", label: "Leave" }, { key: "start", label: "Dates", sortable: true },
              { key: "days", label: "Days", sortable: true, align: "r" }, { key: "reason", label: "Reason" }, { key: "status", label: "Status", sortable: true }, { key: "x", label: "" },
            ]} />
        )}
      </section>
    </div>
  );
}
