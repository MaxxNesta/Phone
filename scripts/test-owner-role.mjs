// The owner and the two kinds of administrator (0280).
//
//   ./node_modules/.bin/tsx scripts/test-owner-role.mjs
//
// The rule saveUser follows (userChangeRefused), the company-settings rule in
// can(), and the database's own guard: one owner per company, always a
// company-wide active administrator. The database part runs in a transaction
// that is rolled back, so nothing is left behind.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require",
  prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
const { userChangeRefused, can, noSeatFree } = await import("../lib/auth-core.ts");

let bad = 0;
const check = (label, ok, detail = "") => {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};
const A = "branch-a", B = "branch-b";
const owner = { id: "o", branchId: null, isOwner: true };
const coAdmin = { id: "c", branchId: null, isOwner: false };
const brAdmin = { id: "b", branchId: A, isOwner: false };
const acct = (id, role, branchId, isOwner = false) => ({ id, role, branchId, isOwner });
const ok = (who, was, next) => userChangeRefused(who, was, next) === null;

try {
  console.log("\n  Who may change whom\n");
  check("owner changes a branch admin", ok(owner, acct("x", "ADMIN", A), { role: "ADMIN", branchId: B }));
  check("owner edits themselves", ok(owner, acct("o", "ADMIN", null, true), { role: "ADMIN", branchId: null }));
  check("owner cannot put themselves at a branch", !ok(owner, acct("o", "ADMIN", null, true), { role: "ADMIN", branchId: A }));

  check("owner cannot change a cashier into an accountant", !ok(owner, acct("y", "CASHIER", A), { role: "ACCOUNTANT", branchId: A }));
  check("company admin cannot change a cashier into an accountant", !ok(coAdmin, acct("y", "CASHIER", A), { role: "ACCOUNTANT", branchId: A }));
  check("company admin moves a cashier to another branch", ok(coAdmin, acct("y", "CASHIER", A), { role: "CASHIER", branchId: B }));
  check("company admin cannot promote a manager to administrator", !ok(coAdmin, acct("m", "MANAGER", null), { role: "ADMIN", branchId: null }));
  check("company admin cannot change another administrator", !ok(coAdmin, acct("x", "ADMIN", A), { role: "MANAGER", branchId: A }));
  check("company admin cannot change the owner", !ok(coAdmin, acct("o", "ADMIN", null, true), { role: "ADMIN", branchId: null }));
  check("company admin edits themselves", ok(coAdmin, acct("c", "ADMIN", null), { role: "ADMIN", branchId: null }));
  check("company admin cannot move themselves to a branch", !ok(coAdmin, acct("c", "ADMIN", null), { role: "ADMIN", branchId: A }));

  check("branch admin cannot take someone from another branch", !ok(brAdmin, acct("y", "CASHIER", B), { role: "CASHIER", branchId: A }));
  check("branch admin cannot send their cashier to another branch", !ok(brAdmin, acct("y", "CASHIER", A), { role: "CASHIER", branchId: B }));
  check("branch admin cannot widen themselves to every branch", !ok(brAdmin, acct("b", "ADMIN", A), { role: "ADMIN", branchId: null }));
  check("branch admin edits themselves at their branch", ok(brAdmin, acct("b", "ADMIN", A), { role: "ADMIN", branchId: A }));

  console.log("\n  Company settings\n");
  check("company admin keeps company settings", can({ role: "ADMIN", branchId: null }, "settings.manage"));
  check("branch admin has no company settings", !can({ role: "ADMIN", branchId: A }, "settings.manage"));
  check("branch admin still manages users", can({ role: "ADMIN", branchId: A }, "users.manage"));
  check("branch admin still posts accounting", can({ role: "ADMIN", branchId: A }, "accounting.post"));

  console.log("\n  The database's guard\n");
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [{ n }] = await sql`select count(*)::int as n from app_user where company_id = ${co.id} and is_owner`;
  check("the company has exactly one owner", n === 1, `${n}`);
  const [br] = await sql`select id from location where company_id = ${co.id} and parent_id is null order by code limit 1`;
  const refusedBy = async (label, body) => {
    let err = "";
    try { await sql.begin(async (tx) => { await body(tx); throw new Error("ROLLBACK"); }); }
    catch (e) { err = e.message; }
    check(label, err !== "ROLLBACK" && err !== "", err.slice(0, 70));
  };
  const made = (tx, role, branch, isOwner) => tx`
    insert into app_user (company_id, name, initials, role, branch_id, is_owner)
    values (${co.id}, ${"ZZOWN " + Math.random()}, 'ZZ', ${role}, ${branch}, ${isOwner}) returning id`;
  await refusedBy("a second owner is refused", (tx) => made(tx, "ADMIN", null, true));
  await refusedBy("a branch admin cannot be owner", async (tx) => {
    await tx`update app_user set is_owner = false where company_id = ${co.id} and is_owner`;
    await made(tx, "ADMIN", br.id, true);
  });
  await refusedBy("a manager cannot be owner", async (tx) => {
    await tx`update app_user set is_owner = false where company_id = ${co.id} and is_owner`;
    await made(tx, "MANAGER", null, true);
  });
  await refusedBy("the owner cannot be deactivated", (tx) =>
    tx`update app_user set is_active = false where company_id = ${co.id} and is_owner`);
  console.log("\n  Seats\n");
  try {
    await sql.begin(async (tx) => {
      await tx`update app_user set is_active = false where company_id = ${co.id} and not is_owner`;
      await tx`update app_user set password_hash = null where company_id = ${co.id}`;
      await tx`update company set plan = 'STARTER', package_seats = '{}', module_seats = '{"sales": 1}' where id = ${co.id}`;
      check("the package's own seat is free", (await noSeatFree(tx, co.id, "package", null)) === null);
      const seated = (seat, level) => tx`insert into app_user (company_id, name, initials, role, branch_id, seat, seat_plan, password_hash)
        values (${co.id}, ${"ZZSEAT " + Math.random()}, 'ZZ', 'CASHIER', ${br.id}, ${seat}, ${level}, 'x')`;
      await seated("package", "ENTERPRISE");
      check("someone left above a lowered package still holds a seat", (await noSeatFree(tx, co.id, "package", null)) !== null);
      check("a bought module seat is free, then taken", (await noSeatFree(tx, co.id, "sales", null)) === null
        && (await seated("sales", null), (await noSeatFree(tx, co.id, "sales", null)) !== null));
      check("a module never bought has none", (await noSeatFree(tx, co.id, "accounting", null)) !== null);
      throw new Error("ROLLBACK");
    });
  } catch (e) { if (e.message !== "ROLLBACK") check("seats", false, e.message); }
  // A hand-over: unset, then set, in one transaction.
  let handed = false;
  try {
    await sql.begin(async (tx) => {
      const [u] = await made(tx, "ADMIN", null, false);
      await tx`update app_user set is_owner = false where company_id = ${co.id} and is_owner`;
      await tx`update app_user set is_owner = true where id = ${u.id}`;
      handed = true;
      throw new Error("ROLLBACK");
    });
  } catch {}
  check("ownership hands over inside one transaction", handed);
} finally {
  await sql.end();
}

console.log(bad ? `\n  ${bad} failed\n` : "\n  All passed\n");
process.exit(bad ? 1 : 0);
