// HR area menu and "Back to ERP" by role (lib/hr-nav.ts). No database.
// Run: DATABASE_URL=postgres://unused@127.0.0.1/none npx tsx scripts/check-hr-nav.mts (nothing connects)
import assert from "node:assert/strict";
import { hrNavItems, backToErp } from "../lib/hr-nav.ts";
import { ROLES } from "../lib/auth-core.ts";

const n = (k: string) => k;
const erp = { features: {} }, hrOnly = { features: { hr_only: true } };
const hrefs = (role: string, linked: { clock_in: string; manages: boolean } | null = null) =>
  hrNavItems({ role } as never, linked, n).map((i) => i.href);

// Back to ERP: everyone with work outside HR, inside the ERP; nobody on an HR-only site.
for (const role of ROLES) {
  assert.ok(backToErp({ role } as never, erp), `${role} has ERP work, so a way back`);
  assert.equal(backToErp({ role } as never, hrOnly), null, `${role}: HR sold alone has no ERP`);
}
assert.equal(backToErp({ role: "ADMIN" } as never, erp), "/");
assert.equal(backToErp({ role: "CASHIER" } as never, erp), "/sales");
assert.equal(backToErp(null, erp), null);

// Menu follows permissions.
assert.deepEqual(hrefs("ADMIN"), ["/hr", "/hr/approvals", "/hr/attendance", "/hr/leave", "/hr/employees", "/hr/advances", "/hr/payroll", "/hr/payslips", "/hr/settings"]);
assert.ok(!hrefs("MANAGER").includes("/hr/payroll"), "a manager does not see pay");
assert.ok(!hrefs("MANAGER").includes("/hr/settings"));
assert.deepEqual(hrefs("ACCOUNTANT"), ["/hr/payroll"], "payroll totals only");
assert.deepEqual(hrefs("CASHIER"), [], "a cashier with no linked employee has nothing here");
assert.deepEqual(hrefs("CASHIER", { clock_in: "SITE", manages: false }), ["/hr/me", "/hr/me/leave"]);
assert.deepEqual(hrefs("CASHIER", { clock_in: "NONE", manages: false }), ["/hr/me/leave"], "not on attendance: no clock-in page");
assert.ok(hrefs("SALESPERSON", { clock_in: "SITE", manages: true }).includes("/hr/approvals"), "a line manager approves");

console.log("hr-nav: all checks passed");
