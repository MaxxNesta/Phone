import { requirePermission, can } from "@/lib/auth";
import { onlyMyLocations } from "@/lib/branch-scope";
import { employeeImportRefs } from "@/lib/hr";
import { EmployeeImport } from "@/components/employee-import";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "Import employees" };

/** Employees › Import: paste the staff list from Excel (2026-11-30). */
export default async function ImportEmployees() {
  const user = await requirePermission("hr.employees.edit");
  const refs = await employeeImportRefs(user.companyId);
  refs.branches = await onlyMyLocations(refs.branches);
  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Employees", href: "/hr/employees" }, { label: "Import" }]} />
      <header className="hr3-head"><div><div className="hr3-kicker">From Excel</div><h1>Import employees</h1></div></header>
      <EmployeeImport refs={refs} mayPay={can(user, "hr.salary.edit")} />
    </div>
  );
}
