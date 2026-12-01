import { sql } from "@/lib/db";
import { can, type SessionUser } from "@/lib/auth-core";
import { seenLocations } from "@/lib/branch-scope";
import { staff, attendanceDays, holidays, shopNow } from "@/lib/attendance";
import { addDays, type Day } from "@/lib/attendance-calc";
import { leaveRequests } from "@/lib/leave";
import { approvalsFor } from "@/lib/approvals";

/**
 * The HR dashboard's figures (2026-12-01), in two rounds of queries however
 * many people there are: round one asks for the staff, headcount, approvals,
 * leave, holidays and the latest payroll together; round two is the day's
 * attendance for everyone at once (lib/attendance.ts, four queries).
 * Each part shows only to someone who may open the page it comes from.
 */
const branchWhere = (seen: string[] | null, col: string) => (seen ? sql`and ${sql(col)} = any(${seen}::uuid[])` : sql``);
const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

export type TodayRow = { id: string; name: string; role: string | null; branch: string; day: Day };

export async function hrDashboard(user: SessionUser) {
  const co = user.companyId;
  const seen = await seenLocations();
  const { today } = shopNow();
  const weekFrom = monday(today), weekTo = addDays(weekFrom, 6);
  const monthFrom = `${today.slice(0, 7)}-01`;
  const monthTo = addDays(`${new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 10)}`, -1);
  const lo = weekFrom < monthFrom ? weekFrom : monthFrom, hi = weekTo > monthTo ? weekTo : monthTo;
  const att = can(user, "hr.attendance.view"), people = can(user, "hr.employees.view");
  const pay = can(user, "hr.salary.view") || can(user, "hr.payroll.accounting");

  const [onAttendance, [heads], approvals, leave, hols, [payroll], birthdays] = await Promise.all([
    att ? staff(co, seen) : Promise.resolve([]),
    people ? sql`
      select count(*) filter (where status = 'ACTIVE')::int as active,
             count(*) filter (where status = 'ACTIVE' and joined_on >= ${monthFrom}::text::date)::int as joined
        from employee where company_id = ${co} ${branchWhere(seen, "branch_id")}` : Promise.resolve([null]),
    approvalsFor(user, seen),
    att ? leaveRequests(co, seen, { from: lo, to: hi }) : Promise.resolve([]),
    holidays(co, lo, hi),
    pay ? sql`
      select to_char(r.period_start, 'YYYY-MM-DD') as period_start, bool_or(r.status = 'DRAFT') as draft,
             count(s.id)::int as staff, coalesce(sum(s.gross), 0)::text as gross,
             coalesce(sum(s.deductions), 0)::text as deductions, coalesce(sum(s.net), 0)::text as net,
             coalesce(sum(s.paid), 0)::text as paid
        from hr_payroll_run r left join v_hr_payslip s on s.run_id = r.id
       where r.company_id = ${co} ${branchWhere(seen, "r.branch_id")}
         and r.period_start = (select max(period_start) from hr_payroll_run where company_id = ${co} ${branchWhere(seen, "branch_id")})
       group by r.period_start` : Promise.resolve([null]),
    // Birthdays this month (2026-12-01), by day.
    people ? sql`
      select id, full_name as name, position, to_char(birth_date, 'MM-DD') as md
        from employee where company_id = ${co} and status = 'ACTIVE' and birth_date is not null
         and extract(month from birth_date) = ${Number(today.slice(5, 7))} ${branchWhere(seen, "branch_id")}
       order by extract(day from birth_date), full_name` : Promise.resolve([]),
  ]);

  const day = att && onAttendance.length ? await attendanceDays(co, onAttendance, today, today) : null;
  const todayRows: TodayRow[] = (day?.rows ?? [])
    .filter((r) => r.days.length)
    .map((r) => ({ id: r.person.id, name: r.person.full_name, role: r.person.position ?? r.person.department, branch: r.person.branch, day: r.days[0] }));
  const live = leave.filter((r) => r.status !== "REJECTED" && r.status !== "CANCELLED");

  return {
    today, weekFrom, weekTo, monthFrom, monthTo,
    can: { att, people, pay },
    heads: heads as { active: number; joined: number } | null,
    todayRows,
    shift: day ? day.shifts.find((s) => s.is_default && s.is_active) ?? null : null,
    approvals,
    leave: live,
    holidays: new Map(hols.map((h) => [h.day as string, h.name as string])),
    birthdays: birthdays as unknown as { id: string; name: string; position: string | null; md: string }[],
    payroll: payroll as { period_start: string; draft: boolean; staff: number; gross: string; deductions: string; net: string; paid: string } | null,
  };
}
