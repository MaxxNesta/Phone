import { can, homeFor, type Permission, type SessionUser } from "@/lib/auth-core";
import { hrOnly, type CompanyFeatures } from "@/lib/features";

/**
 * The HR area's own menu (2026-12-01): HR opens as its own space, with a top
 * menu instead of the ERP sidebar, whether HR is sold alone or inside the
 * ERP. Each item needs what its page needs (lib/auth-core.ts PAGE_PERMISSIONS);
 * the employee's own pages need only a linked employee.
 */
export type HrNavItem = { href: string; label: string; exact?: boolean };
type Linked = { clock_in: string; manages: boolean } | null | undefined;
type Labels = (key: string) => string;

export function hrNavItems(user: Pick<SessionUser, "role"> | null, linked: Linked, n: Labels): HrNavItem[] {
  const may = (p: Permission) => can(user, p);
  const items: (HrNavItem | false)[] = [
    (may("hr.attendance.view") || may("hr.employees.view")) && { href: "/hr", label: n("dashboard"), exact: true },
    !!linked && linked.clock_in !== "NONE" && { href: "/hr/me", label: n("myAttendance"), exact: true },
    !!linked && { href: "/hr/me/leave", label: n("myLeave") },
    (linked?.manages || may("hr.attendance.manage") || may("hr.leave.manage")) && { href: "/hr/approvals", label: n("approvals") },
    may("hr.attendance.view") && { href: "/hr/attendance", label: n("attendance") },
    may("hr.attendance.view") && { href: "/hr/leave", label: n("leave") },
    may("hr.employees.view") && { href: "/hr/employees", label: n("employees") },
    may("hr.advances") && { href: "/hr/advances", label: n("salaryAdvances") },
    (may("hr.salary.view") || may("hr.payroll.accounting") || may("hr.payroll.prepare")) && { href: "/hr/payroll", label: n("payroll") },
    may("hr.salary.view") && { href: "/hr/payslips", label: n("payslips") },
    may("hr.salary.view") && { href: "/hr/bonuses", label: n("bonusesFines") },
    (may("hr.attendance.view") || may("hr.salary.view")) && { href: "/hr/reports", label: n("hrReports") },
    may("settings.manage") && { href: "/hr/settings", label: n("hrSettings") },
  ];
  return items.filter((i): i is HrNavItem => Boolean(i));
}

/** Work outside HR: any of these means the ERP has a page for this person. */
const ERP_WORK: Permission[] = ["pos.sell", "sales.view", "purchase.view", "inventory.view", "items.manage", "accounting.view"];

/**
 * Where "Back to ERP" goes, or null when it should not show: HR sold alone,
 * or a person whose role is HR only (nothing else in the ERP is theirs).
 */
export function backToErp(user: Pick<SessionUser, "role" | "seat"> | null, company: { features?: CompanyFeatures | null } | null): string | null {
  if (!user || hrOnly(company)) return null;
  return ERP_WORK.some((p) => can(user, p)) ? homeFor(user) : null;
}
