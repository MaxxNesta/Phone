import Link from "next/link";
import { redirect } from "next/navigation";
import { AlarmClock, CalendarCheck, CalendarDays, Wallet, TrendingUp, Users, Timer, Settings2, UserX, LogOut, Gift, Gavel, Clock, ArrowUpRight, Percent } from "lucide-react";
import { requireUser, can } from "@/lib/auth";
import { seenLocations, seenBranches } from "@/lib/branch-scope";
import { faBranches } from "@/lib/fixed-assets";
import { hrSettings } from "@/lib/hr";
import { kyat, latePay, paySetup } from "@/lib/hr-calc";
import { hours } from "@/lib/attendance-calc";
import { shopNow } from "@/lib/attendance";
import { attendanceReport, leaveReport, payReport, wageReport } from "@/lib/hr-reports";
import { DataTable, type DataRow } from "@/components/data-table";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";
import { AutoSubmit } from "@/components/auto-submit";

export const metadata = { title: "HR reports" };

const REPORTS = [
  { key: "late", label: "Late arrivals", icon: AlarmClock, perm: "hr.attendance.view", period: "month" },
  { key: "attendance", label: "Attendance", icon: CalendarCheck, perm: "hr.attendance.view", period: "month" },
  { key: "leave", label: "Leave left", icon: CalendarDays, perm: "hr.attendance.view", period: "year" },
  { key: "pay", label: "Pay summary", icon: Wallet, perm: "hr.salary.view", period: "month" },
  { key: "wages", label: "Wage history", icon: TrendingUp, perm: "hr.salary.view", period: null },
] as const;
type Key = (typeof REPORTS)[number]["key"];

const n0 = (n: number) => (n ? n.toLocaleString("en-US") : "—");
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * HR reports (2026-12-01): late arrivals by person and branch, the month's
 * attendance, leave left by type, the month's pay by line and the history of
 * salary changes. Each shows only to someone who may see what it is made of;
 * pay and wages need salaries. Every table exports to CSV.
 */
export default async function HrReports({ searchParams }: { searchParams: Promise<{ r?: string; m?: string; y?: string }> }) {
  const user = await requireUser();
  const mine = REPORTS.filter((r) => can(user, r.perm));
  if (!mine.length) redirect("/hr");
  const sp = await searchParams;
  const pick = mine.find((r) => r.key === sp.r) ?? mine[0];
  const today = shopNow().today;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.m ?? "") ? sp.m! : today.slice(0, 7);
  const year = /^\d{4}$/.test(sp.y ?? "") ? Number(sp.y) : Number(today.slice(0, 4));
  const co = user.companyId, seen = await seenLocations();
  const multiBranch = (await faBranches(co).then(seenBranches)).length > 1;

  const body = await (async () => {
    switch (pick.key as Key) {
      case "late": return <LateReport rows={await attendanceReport(co, seen, month)} set={paySetup(await hrSettings(co))} month={month} multiBranch={multiBranch} />;
      case "attendance": return <AttendanceReport rows={await attendanceReport(co, seen, month)} month={month} multiBranch={multiBranch} />;
      case "leave": return <LeaveReport data={await leaveReport(co, seen, year)} year={year} multiBranch={multiBranch} />;
      case "pay": return <PayReport rows={await payReport(co, seen, month)} month={month} multiBranch={multiBranch} />;
      case "wages": return <WageReport rows={await wageReport(co, seen)} multiBranch={multiBranch} />;
    }
  })();

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Reports" }]} />
      <header className="hr3-head">
        <div><div className="hr3-kicker">HR reports</div><h1>{pick.label}</h1></div>
        {pick.period && (
          <form className="hrr-period" method="get">
            <input type="hidden" name="r" value={pick.key} />
            {pick.period === "month"
              ? <input type="month" name="m" defaultValue={month} max={today.slice(0, 7)} aria-label="Month" />
              : <select name="y" defaultValue={String(year)} aria-label="Year">{[0, 1, 2, 3].map((i) => Number(today.slice(0, 4)) - i).map((y) => <option key={y}>{y}</option>)}</select>}
            <AutoSubmit />
            <noscript><button className="hr3-btn">Show</button></noscript>
          </form>
        )}
      </header>
      <nav className="hrr-tabs" aria-label="Reports">
        {mine.map((r) => (
          <Link key={r.key} href={`/hr/reports?r=${r.key}${r.period === "month" ? `&m=${month}` : r.period === "year" ? `&y=${year}` : ""}`}
            className={r.key === pick.key ? "on" : ""} aria-current={r.key === pick.key ? "page" : undefined}>
            <r.icon size={15} aria-hidden="true" /> {r.label}
          </Link>
        ))}
      </nav>
      {body}
    </div>
  );
}

type AttRows = Awaited<ReturnType<typeof attendanceReport>>;

function LateReport({ rows, set, month, multiBranch }: { rows: AttRows; set: ReturnType<typeof paySetup>; month: string; multiBranch: boolean }) {
  const rule = set.late;
  const cost = (lates: number[]) => {
    if (rule.mode === "OFF") return "—";
    const lp = latePay(lates, rule, 1);
    if (rule.mode === "PER_LATES") { const u = Math.floor(lp.counted / Math.max(1, rule.every)); return u ? `${u} × ${rule.days === 1 ? "1 day" : "½ day"}` : "—"; }
    return lp.amount ? kyat(lp.amount) : "—";
  };
  const late = rows.filter((r) => r.late > 0);
  const branches = [...new Map(rows.map((r) => [r.branch_id, r.branch])).entries()].map(([id, name]) => {
    const mine = rows.filter((r) => r.branch_id === id);
    return { id, name, staff: mine.length, people: mine.filter((r) => r.late).length, times: mine.reduce((t, r) => t + r.late, 0), minutes: mine.reduce((t, r) => t + r.lateMinutes, 0) };
  }).sort((a, b) => b.times - a.times);
  const totalTimes = rows.reduce((t, r) => t + r.late, 0), totalMin = rows.reduce((t, r) => t + r.lateMinutes, 0);
  const data: DataRow[] = late.map((r) => ({
    key: r.id,
    searchText: `${r.code} ${r.name} ${r.branch} ${r.department ?? ""}`.toLowerCase(),
    facet: { branch: r.branch_id },
    sort: { name: r.name, branch: r.branch, times: r.late, minutes: r.lateMinutes, avg: r.lateMinutes / r.late, early: r.early },
    csv: { id: r.code, name: r.name, branch: r.branch, times: String(r.late), minutes: String(r.lateMinutes), avg: String(Math.round(r.lateMinutes / r.late)),
           early: String(r.early), cost: cost(r.lates) },
    node: (
      <tr key={r.id}>
        <td className="wrap"><Link href={`/hr/attendance/${r.id}?month=${month}`} className="fa-jlink">{r.code}</Link> {r.name}</td>
        {multiBranch && <td>{r.branch}</td>}
        <td className="r"><strong>{r.late}</strong></td>
        <td className="r">{r.lateMinutes} min</td>
        <td className="r">{Math.round(r.lateMinutes / r.late)} min</td>
        <td className="r">{n0(r.early)}</td>
        <td className="r">{cost(r.lates)}</td>
      </tr>
    ),
  }));
  return (
    <>
      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<AlarmClock size={16} aria-hidden="true" />} label="Lates" value={totalTimes} hint={`Late arrivals in ${monthLabel(month)}, to today.`} />
        <KpiCard icon={<Users size={16} aria-hidden="true" />} label="People late" value={`${late.length} / ${rows.length}`} hint="Staff on attendance who were late at least once." />
        <KpiCard icon={<Timer size={16} aria-hidden="true" />} label="Minutes late" value={totalMin.toLocaleString("en-US")} hint="All late minutes added up, after each shift's grace minutes." />
        <KpiCard icon={<Settings2 size={16} aria-hidden="true" />} label="Rule" value={rule.mode === "OFF" ? "No deduction" : rule.mode === "PER_TIME" ? `${kyat(rule.amount)} each` : rule.mode === "PER_MINUTE" ? `${kyat(rule.amount)} / min` : `${rule.every} lates = ${rule.days === 1 ? "1" : "½"} day`}
          hint={`Settings → Late arrivals.${rule.free ? ` First ${rule.free} each month free.` : ""}`} />
      </div>
      {multiBranch && branches.length > 1 && (
        <section className="hr3-card">
          <div className="hr3-cardhead"><h2>By branch</h2></div>
          <div className="hrr-branches">
            {branches.map((b) => (
              <div key={b.id}><span>{b.name}</span><b>{b.times}</b><small>{b.people} of {b.staff} people · {b.minutes} min</small></div>
            ))}
          </div>
        </section>
      )}
      <section className="card">
        {data.length === 0 ? <div className="fa-empty"><strong>Nobody was late in {monthLabel(month)}</strong><span>Counted from clock-ins after each shift&apos;s grace minutes.</span></div> : (
          <DataTable rows={data} storageKey="hr-report-late" csvFilename={`late-arrivals-${month}.csv`} searchPlaceholder="Search name, ID…"
            defaultSort={{ key: "times", dir: "desc" }}
            filters={multiBranch ? [{ key: "branch", allLabel: "All branches", label: "Branch", options: branches.map((b) => ({ value: b.id, label: b.name })) }] : []}
            columns={[{ key: "name", label: "Employee", sortable: true }, ...(multiBranch ? [{ key: "branch", label: "Branch", sortable: true }] : []),
              { key: "times", label: "Times late", sortable: true, align: "r" as const }, { key: "minutes", label: "Minutes", sortable: true, align: "r" as const },
              { key: "avg", label: "Average", sortable: true, align: "r" as const }, { key: "early", label: "Left early", sortable: true, align: "r" as const },
              { key: "cost", label: "Late deduction", align: "r" as const }]} />
        )}
      </section>
    </>
  );
}

function AttendanceReport({ rows, month, multiBranch }: { rows: AttRows; month: string; multiBranch: boolean }) {
  const sum = (k: "absent" | "leave" | "incomplete" | "late") => rows.reduce((t, r) => t + r[k], 0);
  const data: DataRow[] = rows.map((r) => ({
    key: r.id,
    searchText: `${r.code} ${r.name} ${r.branch} ${r.department ?? ""}`.toLowerCase(),
    facet: { branch: r.branch_id, absent: r.absent ? "YES" : "NO" },
    sort: { name: r.name, branch: r.branch, due: r.due, present: r.present, late: r.late, absent: r.absent, leave: r.leave, incomplete: r.incomplete, worked: r.worked },
    csv: { id: r.code, name: r.name, branch: r.branch, due: String(r.due), present: String(r.present), late: String(r.late), absent: String(r.absent),
           leave: String(r.leave), incomplete: String(r.incomplete), hours: (r.worked / 60).toFixed(1) },
    node: (
      <tr key={r.id}>
        <td className="wrap"><Link href={`/hr/attendance/${r.id}?month=${month}`} className="fa-jlink">{r.code}</Link> {r.name}</td>
        {multiBranch && <td>{r.branch}</td>}
        <td className="r">{r.due}</td>
        <td className="r"><strong>{r.present}</strong></td>
        <td className="r">{n0(r.late)}</td>
        <td className="r">{r.absent ? <span className="hr3-badge absent">{r.absent}</span> : "—"}</td>
        <td className="r">{n0(r.leave)}</td>
        <td className="r">{r.incomplete ? <span className="hr3-badge waiting">{r.incomplete}</span> : "—"}</td>
        <td className="r">{r.worked ? hours(r.worked) : "—"}</td>
      </tr>
    ),
  }));
  const branchOpts = [...new Map(rows.map((r) => [r.branch_id, r.branch])).entries()].map(([value, label]) => ({ value, label }));
  return (
    <>
      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<Users size={16} aria-hidden="true" />} label="On attendance" value={rows.length} hint="Active staff who clock in." />
        <KpiCard icon={<UserX size={16} aria-hidden="true" />} label="Absent days" value={sum("absent")} hint="Working days with no clock-in and no leave." />
        <KpiCard icon={<CalendarDays size={16} aria-hidden="true" />} label="Leave days" value={sum("leave")} hint="Days on approved leave." />
        <KpiCard icon={<LogOut size={16} aria-hidden="true" />} label="Missing clock-out" value={sum("incomplete")} hint="Clocked in, never out. Fix them on the person's month sheet." />
      </div>
      <section className="card">
        {data.length === 0 ? <div className="fa-empty"><strong>Nobody is on attendance</strong><span>Set clock-in on each employee.</span></div> : (
          <DataTable rows={data} storageKey="hr-report-attendance" csvFilename={`attendance-${month}.csv`} searchPlaceholder="Search name, ID…"
            defaultSort={{ key: "absent", dir: "desc" }}
            filters={[...(multiBranch ? [{ key: "branch", allLabel: "All branches", label: "Branch", options: branchOpts }] : []),
              { key: "absent", allLabel: "Everyone", label: "Absent", options: [{ value: "YES", label: "Absent at least once" }, { value: "NO", label: "Never absent" }] }]}
            columns={[{ key: "name", label: "Employee", sortable: true }, ...(multiBranch ? [{ key: "branch", label: "Branch", sortable: true }] : []),
              { key: "due", label: "Working days", sortable: true, align: "r" as const }, { key: "present", label: "Present", sortable: true, align: "r" as const },
              { key: "late", label: "Late", sortable: true, align: "r" as const }, { key: "absent", label: "Absent", sortable: true, align: "r" as const },
              { key: "leave", label: "Leave", sortable: true, align: "r" as const }, { key: "incomplete", label: "No clock-out", sortable: true, align: "r" as const },
              { key: "worked", label: "Hours", sortable: true, align: "r" as const }]} />
        )}
      </section>
    </>
  );
}

function LeaveReport({ data: d, year, multiBranch }: { data: Awaited<ReturnType<typeof leaveReport>>; year: number; multiBranch: boolean }) {
  const cell = (b: { entitled: number | null; taken: number; waiting: number; left: number | null } | undefined) =>
    !b ? "—" : b.entitled == null ? (b.taken ? `${b.taken} taken` : "—") : `${b.left} / ${b.entitled}`;
  const rows: DataRow[] = d.people.map((p) => {
    const bal = d.byEmployee.get(p.id) ?? [];
    const of = (id: string) => bal.find((b) => b.type.id === id);
    return {
      key: p.id,
      searchText: `${p.code} ${p.name} ${p.branch} ${p.department ?? ""}`.toLowerCase(),
      facet: { branch: p.branch_id },
      sort: { name: p.name, branch: p.branch, ...Object.fromEntries(d.types.map((t) => [t.id, of(t.id)?.left ?? of(t.id)?.taken ?? 0])) },
      csv: { id: p.code, name: p.name, branch: p.branch, ...Object.fromEntries(d.types.map((t) => [t.id, cell(of(t.id))])) },
      node: (
        <tr key={p.id}>
          <td className="wrap"><Link href={`/hr/employees/${p.id}`} className="fa-jlink">{p.code}</Link> {p.name}</td>
          {multiBranch && <td>{p.branch}</td>}
          {d.types.map((t) => { const b = of(t.id); return <td key={t.id} className="r">{cell(b)}{b?.waiting ? <small className="hrx-sub"> · {b.waiting} waiting</small> : null}</td>; })}
        </tr>
      ),
    };
  });
  const branchOpts = [...new Map(d.people.map((p) => [p.branch_id, p.branch])).entries()].map(([value, label]) => ({ value, label }));
  return (
    <section className="card">
      <p className="ie-note" style={{ margin: "14px 16px 0" }}>Days left of days for {year}, after approved and waiting requests. Types without a yearly limit show the days taken.</p>
      {rows.length === 0 ? <div className="fa-empty"><strong>No active employees</strong></div> : (
        <DataTable rows={rows} storageKey="hr-report-leave" csvFilename={`leave-left-${year}.csv`} searchPlaceholder="Search name, ID…"
          defaultSort={{ key: "name", dir: "asc" }}
          filters={multiBranch ? [{ key: "branch", allLabel: "All branches", label: "Branch", options: branchOpts }] : []}
          columns={[{ key: "name", label: "Employee", sortable: true }, ...(multiBranch ? [{ key: "branch", label: "Branch", sortable: true }] : []),
            ...d.types.map((t) => ({ key: t.id, label: t.name, sortable: true, align: "r" as const }))]} />
      )}
    </section>
  );
}

const PAY_COLS: [string, string, string[]][] = [
  ["basic", "Basic", ["BASIC"]], ["allow", "Allowances", ["ALLOWANCE"]], ["ot", "Overtime", ["OVERTIME"]], ["bonus", "Bonuses", ["BONUS", "COMMISSION", "OTHER_EARNING"]],
  ["late", "Late", ["LATE"]], ["fine", "Fines", ["FINE"]], ["ssb", "SSB", ["STATUTORY"]], ["adv", "Advances", ["ADVANCE"]], ["other", "Tax & other", ["TAX", "OTHER_DEDUCTION"]],
];

function PayReport({ rows, month, multiBranch }: { rows: Awaited<ReturnType<typeof payReport>>; month: string; multiBranch: boolean }) {
  const val = (r: (typeof rows)[number], kinds: string[]) => kinds.reduce((t, k) => t + (r.amounts[k] ?? 0), 0);
  const tot = (kinds: string[]) => rows.reduce((t, r) => t + val(r, kinds), 0);
  const data: DataRow[] = rows.map((r) => ({
    key: r.payslip_id,
    searchText: `${r.code} ${r.name} ${r.branch} ${r.run_no}`.toLowerCase(),
    facet: { branch: r.branch_id, state: r.posted ? "POSTED" : "DRAFT" },
    sort: { name: r.name, branch: r.branch, run: r.run_no, gross: r.gross, net: r.net, ...Object.fromEntries(PAY_COLS.map(([k, , kinds]) => [k, val(r, kinds)])) },
    csv: { id: r.code, name: r.name, branch: r.branch, run: r.run_no, ...Object.fromEntries(PAY_COLS.map(([k, , kinds]) => [k, String(val(r, kinds))])),
           gross: String(r.gross), net: String(r.net), state: r.posted ? "Posted" : "Draft" },
    node: (
      <tr key={r.payslip_id}>
        <td className="wrap"><Link href={`/hr/payslips/${r.payslip_id}`} className="fa-jlink">{r.code}</Link> {r.name}</td>
        {multiBranch && <td>{r.branch}</td>}
        <td><Link href={`/hr/payroll/${r.run_id}`}>{r.run_no}</Link>{!r.posted && <span className="hrx-sub"> · draft</span>}</td>
        {PAY_COLS.map(([k, , kinds]) => <td key={k} className="r">{n0(val(r, kinds))}</td>)}
        <td className="r"><strong>{kyat(r.net)}</strong></td>
      </tr>
    ),
  }));
  const branchOpts = [...new Map(rows.map((r) => [r.branch_id, r.branch])).entries()].map(([value, label]) => ({ value, label }));
  return (
    <>
      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<Wallet size={16} aria-hidden="true" />} label="Net pay" value={kyat(rows.reduce((t, r) => t + r.net, 0))} hint={`${rows.length} payslips for ${monthLabel(month)}, drafts included.`} />
        <KpiCard icon={<Gift size={16} aria-hidden="true" />} label="Bonuses" value={kyat(tot(["BONUS"]))} hint="Perfect attendance and bonuses given." />
        <KpiCard icon={<Gavel size={16} aria-hidden="true" />} label="Late & fines" value={kyat(tot(["LATE", "FINE"]))} hint="Taken from pay for lates and fines." />
        <KpiCard icon={<Clock size={16} aria-hidden="true" />} label="Overtime" value={kyat(tot(["OVERTIME"]))} hint="Approved overtime paid." />
      </div>
      <section className="card">
        {data.length === 0 ? <div className="fa-empty"><strong>No payroll for {monthLabel(month)}</strong><span><Link href="/hr/payroll">Prepare one</Link> to see it here.</span></div> : (
          <DataTable rows={data} storageKey="hr-report-pay" csvFilename={`pay-summary-${month}.csv`} searchPlaceholder="Search name, ID, payroll…"
            defaultSort={{ key: "name", dir: "asc" }} defaultHidden={["other"]}
            filters={[...(multiBranch ? [{ key: "branch", allLabel: "All branches", label: "Branch", options: branchOpts }] : []),
              { key: "state", allLabel: "Drafts and posted", label: "Payroll", options: [{ value: "POSTED", label: "Posted" }, { value: "DRAFT", label: "Draft" }] }]}
            columns={[{ key: "name", label: "Employee", sortable: true }, ...(multiBranch ? [{ key: "branch", label: "Branch", sortable: true }] : []),
              { key: "run", label: "Payroll", sortable: true }, ...PAY_COLS.map(([k, l]) => ({ key: k, label: l, sortable: true, align: "r" as const })),
              { key: "net", label: "Net pay", sortable: true, align: "r" as const }]} />
        )}
      </section>
    </>
  );
}

function WageReport({ rows, multiBranch }: { rows: Awaited<ReturnType<typeof wageReport>>; multiBranch: boolean }) {
  const raises = rows.filter((r) => r.before != null && r.basic > r.before!);
  const data: DataRow[] = rows.map((r) => {
    const change = r.before == null ? null : r.basic - r.before;
    const pct = change != null && r.before ? (change / r.before) * 100 : null;
    return {
      key: r.id,
      searchText: `${r.code} ${r.name} ${r.branch} ${r.notes ?? ""}`.toLowerCase(),
      facet: { branch: r.branch_id, kind: change == null ? "FIRST" : change > 0 ? "UP" : change < 0 ? "DOWN" : "SAME" },
      sort: { date: r.effective_from, name: r.name, branch: r.branch, before: r.before ?? 0, basic: r.basic, change: change ?? 0, pct: pct ?? 0 },
      csv: { date: r.effective_from, id: r.code, name: r.name, branch: r.branch, before: r.before == null ? "" : String(r.before), basic: String(r.basic),
             change: change == null ? "" : String(change), pct: pct == null ? "" : pct.toFixed(1), allowances: String(r.allowances), notes: r.notes ?? "" },
      node: (
        <tr key={r.id}>
          <td className="nowrap">{r.effective_from}</td>
          <td className="wrap"><Link href={`/hr/employees/${r.employee_id}`} className="fa-jlink">{r.code}</Link> {r.name}</td>
          {multiBranch && <td>{r.branch}</td>}
          <td className="r">{r.before == null ? <span className="hrx-sub">First</span> : kyat(r.before)}</td>
          <td className="r"><strong>{kyat(r.basic)}</strong></td>
          <td className="r">{change == null || change === 0 ? "—" : <span className={change > 0 ? "hrr-up" : "hrr-down"}>{change > 0 ? "+" : ""}{kyat(change)}</span>}</td>
          <td className="r">{pct == null || change === 0 ? "—" : `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`}</td>
          <td className="r">{n0(r.allowances)}</td>
          <td className="wrap">{r.notes ?? ""}</td>
        </tr>
      ),
    };
  });
  const branchOpts = [...new Map(rows.map((r) => [r.branch_id, r.branch])).entries()].map(([value, label]) => ({ value, label }));
  return (
    <>
      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<TrendingUp size={16} aria-hidden="true" />} label="Salary changes" value={rows.filter((r) => r.before != null).length} hint="New salary settings after the first." />
        <KpiCard icon={<ArrowUpRight size={16} aria-hidden="true" />} label="Raises" value={raises.length} hint="Changes where basic went up." />
        <KpiCard icon={<Percent size={16} aria-hidden="true" />} label="Average raise" value={raises.length ? `${(raises.reduce((t, r) => t + (r.basic - r.before!) / r.before!, 0) / raises.length * 100).toFixed(1)}%` : "—"} hint="Across the raises listed." />
      </div>
      <section className="card">
        {data.length === 0 ? <div className="fa-empty"><strong>No salary settings yet</strong><span>Set basic salary on each employee&apos;s page.</span></div> : (
          <DataTable rows={data} storageKey="hr-report-wages" csvFilename="wage-history.csv" searchPlaceholder="Search name, ID, note…"
            defaultSort={{ key: "date", dir: "desc" }}
            filters={[...(multiBranch ? [{ key: "branch", allLabel: "All branches", label: "Branch", options: branchOpts }] : []),
              { key: "kind", allLabel: "All changes", label: "Change", options: [{ value: "UP", label: "Raises" }, { value: "DOWN", label: "Cuts" }, { value: "FIRST", label: "First salary" }] }]}
            columns={[{ key: "date", label: "From", sortable: true }, { key: "name", label: "Employee", sortable: true }, ...(multiBranch ? [{ key: "branch", label: "Branch", sortable: true }] : []),
              { key: "before", label: "Before", sortable: true, align: "r" as const }, { key: "basic", label: "Basic", sortable: true, align: "r" as const },
              { key: "change", label: "Change", sortable: true, align: "r" as const }, { key: "pct", label: "%", sortable: true, align: "r" as const },
              { key: "allowances", label: "Allowances", align: "r" as const }, { key: "notes", label: "Note" }]} />
        )}
      </section>
    </>
  );
}
