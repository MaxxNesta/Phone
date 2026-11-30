import { sql } from "./db";
import { daysBetween } from "./attendance-calc";

/**
 * Leave reads (2026-11-30). A balance is worked out here, never stored: the
 * year's days (the person's own for that year, else the type's) less what is
 * approved and what is waiting.
 */

const where = (seen: string[] | null, col: string) => (seen ? sql`and ${sql(col)} = any(${seen}::uuid[])` : sql``);

export type LeaveType = {
  id: string; code: string; name: string; days_per_year: string | null; paid: boolean;
  counts: "WORKDAYS" | "CALENDAR"; half_days: boolean; min_service_months: number; seq: number; is_active: boolean;
};

/**
 * The starting types, from the Leaves and Holidays Act as the owner was told it
 * (2026-11-30, to be confirmed): every one is the company's to change.
 */
const DEFAULT_TYPES = [
  { code: "CASUAL", name: "Casual leave", days_per_year: 6, paid: true, counts: "WORKDAYS", half_days: true, min_service_months: 0, seq: 1 },
  { code: "EARNED", name: "Earned leave", days_per_year: 10, paid: true, counts: "WORKDAYS", half_days: false, min_service_months: 12, seq: 2 },
  { code: "MEDICAL", name: "Medical leave", days_per_year: 30, paid: true, counts: "WORKDAYS", half_days: true, min_service_months: 6, seq: 3 },
  { code: "MATERNITY", name: "Maternity leave", days_per_year: 98, paid: true, counts: "CALENDAR", half_days: false, min_service_months: 0, seq: 4 },
  { code: "UNPAID", name: "Unpaid leave", days_per_year: null, paid: false, counts: "WORKDAYS", half_days: true, min_service_months: 0, seq: 5 },
];

/** Gives a company the starting types the first time leave is opened. */
export async function ensureLeaveTypes(co: string) {
  const [r] = await sql`select exists (select 1 from hr_leave_type where company_id = ${co}) as has`;
  if (r.has) return;
  await sql`insert into hr_leave_type ${sql(DEFAULT_TYPES.map((t) => ({ ...t, company_id: co })))} on conflict (company_id, code) do nothing`;
}

export async function leaveTypes(co: string, activeOnly = false) {
  await ensureLeaveTypes(co);
  return (await sql`
    select id, code, name, days_per_year::text, paid, counts, half_days, min_service_months, seq, is_active
      from hr_leave_type where company_id = ${co} ${activeOnly ? sql`and is_active` : sql``}
     order by seq, code`) as unknown as LeaveType[];
}

export type Balance = { type: LeaveType; entitled: number | null; own: boolean; taken: number; waiting: number; left: number | null };

/** Each person's balance of each active type for a year. */
export async function balances(co: string, employeeIds: string[], year: number) {
  const types = await leaveTypes(co, true);
  if (!employeeIds.length) return { types, byEmployee: new Map<string, Balance[]>() };
  const [own, used] = await Promise.all([
    sql`select employee_id, leave_type_id, days::float8 as days from hr_leave_entitlement
         where company_id = ${co} and year = ${year} and employee_id = any(${employeeIds}::uuid[])`,
    sql`select employee_id, leave_type_id,
               sum(days) filter (where status = 'APPROVED')::float8 as taken,
               sum(days) filter (where status in ('PENDING', 'MANAGER_APPROVED'))::float8 as waiting
          from hr_leave_request
         where company_id = ${co} and employee_id = any(${employeeIds}::uuid[])
           and extract(year from start_date) = ${year} and status in ('PENDING', 'MANAGER_APPROVED', 'APPROVED')
         group by employee_id, leave_type_id`,
  ]);
  const key = (e: string, t: string) => `${e}:${t}`;
  const ownMap = new Map(own.map((r) => [key(r.employee_id, r.leave_type_id), Number(r.days)]));
  const usedMap = new Map(used.map((r) => [key(r.employee_id, r.leave_type_id), { taken: Number(r.taken ?? 0), waiting: Number(r.waiting ?? 0) }]));
  const byEmployee = new Map<string, Balance[]>();
  for (const e of employeeIds) {
    byEmployee.set(e, types.map((t) => {
      const k = key(e, t.id);
      const entitled = ownMap.has(k) ? ownMap.get(k)! : t.days_per_year == null ? null : Number(t.days_per_year);
      const u = usedMap.get(k) ?? { taken: 0, waiting: 0 };
      return { type: t, entitled, own: ownMap.has(k), taken: u.taken, waiting: u.waiting, left: entitled == null ? null : entitled - u.taken - u.waiting };
    }));
  }
  return { types, byEmployee };
}

export type LeaveRow = {
  id: string; employee_id: string; employee_code: string; employee_name: string; department: string | null; branch: string;
  manager_id: string | null; manager_user_id: string | null; employee_user_id: string | null;
  type_code: string; type_name: string; paid: boolean;
  start_date: string; end_date: string; part: "FULL" | "AM" | "PM"; days: string; reason: string | null; status: string;
  requested_by: string | null; requested_at: string; manager_by: string | null; manager_at: string | null;
  decided_by: string | null; decided_at: string | null; decision_note: string | null;
};

export async function leaveRequests(co: string, seen: string[] | null, opts: { employeeId?: string; managerOf?: string; status?: string; open?: boolean; from?: string; to?: string } = {}) {
  return (await sql`
    select r.id, r.employee_id, e.code as employee_code, e.full_name as employee_name, e.department, l.name as branch,
           e.manager_id, m.user_id as manager_user_id, e.user_id as employee_user_id,
           t.code as type_code, t.name as type_name, t.paid,
           to_char(r.start_date, 'YYYY-MM-DD') as start_date, to_char(r.end_date, 'YYYY-MM-DD') as end_date, r.part,
           r.days::text, r.reason, r.status, ru.name as requested_by, r.requested_at,
           mu.name as manager_by, r.manager_at, du.name as decided_by, r.decided_at, r.decision_note
      from hr_leave_request r
      join employee e on e.id = r.employee_id join location l on l.id = e.branch_id
      join hr_leave_type t on t.id = r.leave_type_id
      left join employee m on m.id = e.manager_id
      left join app_user ru on ru.id = r.requested_by left join app_user mu on mu.id = r.manager_by
      left join app_user du on du.id = r.decided_by
     where r.company_id = ${co} ${where(seen, "e.branch_id")}
       ${opts.employeeId ? sql`and r.employee_id = ${opts.employeeId}` : sql``}
       ${opts.managerOf ? sql`and e.manager_id = ${opts.managerOf}` : sql``}
       ${opts.status ? sql`and r.status = ${opts.status}` : sql``}
       ${opts.open ? sql`and r.status in ('PENDING', 'MANAGER_APPROVED')` : sql``}
       ${opts.from ? sql`and r.end_date >= ${opts.from}::text::date` : sql``}
       ${opts.to ? sql`and r.start_date <= ${opts.to}::text::date` : sql``}
     order by r.start_date desc, r.requested_at desc
     limit 1000`) as unknown as LeaveRow[];
}

/** Approved leave of these employees by day, from..to: employee → day → "Casual leave (AM)". */
export async function leaveByDay(co: string, employeeIds: string[], from: string, to: string) {
  const out = new Map<string, Map<string, string>>();
  if (!employeeIds.length) return out;
  const rows = await sql`
    select r.employee_id, to_char(r.start_date, 'YYYY-MM-DD') as s, to_char(r.end_date, 'YYYY-MM-DD') as e, r.part, t.name
      from hr_leave_request r join hr_leave_type t on t.id = r.leave_type_id
     where r.company_id = ${co} and r.status = 'APPROVED' and r.employee_id = any(${employeeIds}::uuid[])
       and r.end_date >= ${from}::text::date and r.start_date <= ${to}::text::date`;
  for (const r of rows) {
    const m = out.get(r.employee_id) ?? new Map<string, string>();
    const label = r.part === "FULL" ? r.name : `${r.name} (${r.part})`;
    for (const d of daysBetween(r.s > from ? r.s : from, r.e < to ? r.e : to)) m.set(d, label);
    out.set(r.employee_id, m);
  }
  return out;
}

/** The working weekdays a person's leave is counted on: their shift's, else the default's, else Monday to Saturday. */
export async function workDaysOf(co: string, employeeId: string) {
  const [r] = await sql`
    select coalesce(s.work_days, d.work_days) as days from employee e
      left join hr_shift s on s.id = e.shift_id and s.is_active
      left join hr_shift d on d.company_id = e.company_id and d.is_default and d.is_active
     where e.id = ${employeeId} and e.company_id = ${co}`;
  return (r?.days ?? null) as number[] | null;
}

export async function holidaySet(co: string, from: string, to: string) {
  const rows = await sql`select to_char(day, 'YYYY-MM-DD') as d from hr_holiday
                          where company_id = ${co} and day between ${from}::text::date and ${to}::text::date`;
  return new Set(rows.map((r) => r.d as string));
}

export const LEAVE_STATUS: Record<string, [string, string]> = {
  PENDING: ["Waiting for manager", "due"], MANAGER_APPROVED: ["Waiting for HR", "partial"],
  APPROVED: ["Approved", "posted"], REJECTED: ["Rejected", "exception"], CANCELLED: ["Cancelled", "none"],
};

/** A request's status for people: a first step with no line manager to take it waits for HR. */
export function leaveStatus(r: Pick<LeaveRow, "status" | "manager_user_id">): [string, string] {
  if (r.status === "PENDING" && !r.manager_user_id) return ["Waiting for HR", "partial"];
  return LEAVE_STATUS[r.status];
}

export const fmtDays = (n: number | string | null) => (n == null ? "No limit" : `${Number(n) % 1 ? Number(n).toFixed(1) : Number(n)} day${Number(n) === 1 ? "" : "s"}`);

/** "2 Dec" or "2–5 Dec" or "30 Nov – 2 Dec", with the half if any. */
export function leaveSpan(r: Pick<LeaveRow, "start_date" | "end_date" | "part">) {
  const f = (d: string, withMonth = true) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", ...(withMonth ? { month: "short" } : {}), timeZone: "UTC" });
  const half = r.part === "AM" ? " (morning)" : r.part === "PM" ? " (afternoon)" : "";
  if (r.start_date === r.end_date) return f(r.start_date) + half;
  return r.start_date.slice(0, 7) === r.end_date.slice(0, 7) ? `${f(r.start_date, false)}–${f(r.end_date)}` : `${f(r.start_date)} – ${f(r.end_date)}`;
}

