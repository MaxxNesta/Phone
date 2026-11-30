import Link from "next/link";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { staff, shopNow, holidays } from "@/lib/attendance";
import { leaveTypes, leaveRequests, holidaySet, leaveStatus, fmtDays, leaveSpan } from "@/lib/leave";
import { daysBetween, weekday } from "@/lib/attendance-calc";
import { requestLeave, decideLeave, cancelLeave } from "@/lib/leave-actions";
import { LeaveAsk, DecideLeave, CancelLeave } from "@/components/leave-forms";
import { monthRange } from "@/components/attendance-view";
import { Badge, Who, initials } from "@/components/hr3-view";
import { DataTable, type DataRow } from "@/components/data-table";

export const metadata = { title: "Leave" };

const TONE: Record<string, string> = { due: "waiting", partial: "waiting", posted: "approved", exception: "rejected", none: "" };
const MONTH = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const shift = (m: string, n: number) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

/**
 * Leave (2026-11-30): the month as a timeline (a row per person, leave as
 * bars), what waits for this person to decide, who is off today, every
 * request, and leave HR records for someone. Look: the Astryx preview (.hr3).
 */
export default async function Leave({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await requirePermission("hr.attendance.view");
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const sp = await searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const year = Number(today.slice(0, 4));
  const hr = can(user, "hr.leave.manage");
  const [types, all, people, hols, holSet] = await Promise.all([
    leaveTypes(co, true), leaveRequests(co, seen), staff(co, seen), holidays(co, from, to), holidaySet(co, `${year - 1}-01-01`, `${year + 1}-12-31`),
  ]);
  const days = daysBetween(from, to);
  const holidayOn = new Map(hols.map((h) => [h.day, h.name]));
  const typeIdx = new Map(types.map((t, i) => [t.code, i % 6]));
  const live = all.filter((r) => ["APPROVED", "PENDING", "MANAGER_APPROVED"].includes(r.status) && r.end_date >= from && r.start_date <= to);
  const withLeave = new Set(live.map((r) => r.employee_id));
  const rowsOrder = [...people.filter((p) => withLeave.has(p.id)), ...people.filter((p) => !withLeave.has(p.id))];
  const offToday = all.filter((r) => r.status === "APPROVED" && r.start_date <= today && r.end_date >= today);
  const decidable = all.filter((r) => r.employee_user_id !== user.id &&
    (hr ? r.status === "PENDING" || r.status === "MANAGER_APPROVED" : r.status === "PENDING" && r.manager_user_id === user.id));
  const col = (d: string) => Number(d.slice(8)) + 1;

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
          <td><Link href={`/hr/attendance/${r.employee_id}?month=${r.start_date.slice(0, 7)}`}>{r.employee_name}</Link><div className="subline">{r.employee_code}</div></td>
          <td>{r.type_name}{!r.paid && <span className="fa-muted"> · unpaid</span>}</td>
          <td className="nowrap">{leaveSpan(r)}</td>
          <td className="r num">{fmtDays(r.days)}</td>
          <td className="wrap">{r.reason ?? "—"}{r.decision_note && <div className="subline">{r.decision_note}</div>}</td>
          <td><Badge label={label} tone={TONE[cls] ?? ""} />{r.decided_by && r.status !== "MANAGER_APPROVED" && <div className="subline">by {r.decided_by}</div>}</td>
          <td className="r">{hr && r.status === "APPROVED" && <CancelLeave action={cancelLeave} id={r.id} />}</td>
        </tr>
      ),
    };
  });

  return (
    <div className="hr3">
      <header className="hr3-head">
        <div><div className="hr3-kicker">{people.length} people{decidable.length ? ` · ${decidable.length} waiting for you` : ""}</div><h1>Leave</h1></div>
        <div className="hr3-actions">
          <Link className="hr3-btn ghost" href={`/hr/leave?month=${shift(month, -1)}`} aria-label="Previous month">‹</Link>
          <b style={{ minWidth: 130, textAlign: "center" }}>{MONTH(month)}</b>
          <Link className="hr3-btn ghost" href={`/hr/leave?month=${shift(month, 1)}`} aria-label="Next month">›</Link>
          {month !== today.slice(0, 7) && <Link className="hr3-btn" href="/hr/leave">This month</Link>}
          {hr && <a className="hr3-btn" href="#record">Record leave</a>}
          {hr && <Link className="hr3-btn ghost" href="/hr/leave/setup">Types &amp; days</Link>}
        </div>
      </header>

      <div className="hr3-cal">
        <section className="hr3-card">
          <div className="tl" style={{ ["--days" as string]: days.length }}>
            <div className="tl-head">
              <span className="tl-name" />
              {days.map((d) => (
                <span key={d} style={{ gridColumn: col(d) }} title={holidayOn.get(d)}
                  className={`tl-day${weekday(d) === 7 || holidayOn.has(d) ? " sun" : ""}${d === today ? " now" : ""}`}>
                  <small>{"MTWTFSS"[weekday(d) - 1]}</small>{Number(d.slice(8))}
                </span>
              ))}
            </div>
            {rowsOrder.map((p) => (
              <div key={p.id} className="tl-row">
                <Link className="tl-name" href={`/hr/attendance/${p.id}?month=${month}`}><span className="hr3-av sm" aria-hidden="true">{initials(p.full_name)}</span>{p.full_name}</Link>
                {days.map((d) => <span key={d} style={{ gridColumn: col(d) }} className={`tl-cell${weekday(d) === 7 || holidayOn.has(d) ? " sun" : ""}`} />)}
                {live.filter((r) => r.employee_id === p.id).map((r) => {
                  const s = r.start_date < from ? from : r.start_date, e = r.end_date > to ? to : r.end_date;
                  const wait = r.status !== "APPROVED";
                  const span = col(e) - col(s);
                  return (
                    <span key={r.id} title={`${r.type_name} · ${leaveSpan(r)} · ${leaveStatus(r)[0]}`} style={{ gridColumn: `${col(s)} / ${col(e) + 1}` }}
                      className={`tl-bar t${typeIdx.get(r.type_code) ?? 0}${wait ? " wait" : ""}${r.part !== "FULL" ? ` half${r.part === "PM" ? " pm" : ""}` : ""}`}>
                      {span >= 1 ? r.type_name.replace(/ leave$/i, "") : ""}
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="tl-legend">
            {types.map((t) => <span key={t.id}><i className={`t${typeIdx.get(t.code)}`} />{t.name.replace(/ leave$/i, "")}</span>)}
            <span><i className="wait" />Waiting</span><span><i className="sun" />Sunday or holiday</span>
          </div>
        </section>

        <aside className="hr3-card">
          <div className="hr3-cardhead"><h2>Waiting for you</h2>{decidable.length > 0 && <Badge label={String(decidable.length)} tone="waiting" />}</div>
          {decidable.length === 0 && <div className="hr3-appr"><span className="hr3-muted">Nothing to decide.</span></div>}
          {decidable.map((r) => (
            <div key={r.id} className="hr3-appr">
              <Who name={r.employee_name} sub={r.status === "PENDING" ? (r.manager_user_id ? "Manager step" : "No line manager") : `Approved by ${r.manager_by ?? "manager"}`} />
              <div><b>{r.type_name.replace(/ leave$/i, "")} · {leaveSpan(r)}</b><div className="hr3-muted">{fmtDays(r.days)}{r.reason ? ` · ${r.reason}` : ""}</div></div>
              <DecideLeave action={decideLeave} id={r.id} label={hr ? "Approve" : "Approve, send to HR"} />
            </div>
          ))}
          <div className="hr3-cardhead" style={{ borderTop: "1px solid var(--line)" }}><h3>Off today</h3></div>
          {offToday.length === 0 && <div className="hr3-appr" style={{ borderTop: 0, paddingTop: 0 }}><span className="hr3-muted">Everyone is in.</span></div>}
          {offToday.map((r) => (
            <div key={r.id} className="hr3-appr" style={{ borderTop: 0, paddingTop: 0 }}><Who small name={r.employee_name} sub={`${r.type_name}${r.part !== "FULL" ? ` · ${r.part === "AM" ? "morning" : "afternoon"}` : ""}`} /></div>
          ))}
        </aside>
      </div>

      {hr && (
        <section className="hr3-card hr3-pad" id="record">
          <h2 style={{ margin: 0, fontSize: 16 }}>Record leave for someone</h2>
          <p className="hr3-muted" style={{ margin: "4px 0 0" }}>For staff without a login, or leave agreed in person. Approved as recorded; it still counts against their days.</p>
          <LeaveAsk action={requestLeave} today={today} workDays={null} holidays={[...holSet]}
            employees={people.map((p) => ({ id: p.id, label: `${p.code} · ${p.full_name}` }))}
            types={types.map((t) => ({ id: t.id, name: t.name, counts: t.counts, half_days: t.half_days, left: null }))} />
        </section>
      )}

      <section className="hr3-card">
        <div className="hr3-cardhead"><h2>All requests</h2></div>
        {all.length === 0 ? <div className="hr3-row"><span className="hr3-muted">No leave yet. Staff ask from My leave; HR can record it above.</span></div> : (
          <DataTable rows={data} storageKey="hr-leave" csvFilename="leave.csv" searchPlaceholder="Search name, type, reason…"
            defaultSort={{ key: "start", dir: "desc" }}
            filters={[
              { key: "status", allLabel: "All statuses", label: "Status", options: [["PENDING", "Waiting for manager"], ["MANAGER_APPROVED", "Waiting for HR"], ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["CANCELLED", "Cancelled"]].map(([value, label]) => ({ value, label })) },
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
