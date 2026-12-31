import Link from "next/link";
import {
  ScanLine, ShoppingCart, Undo2, Percent, Package, Ship, Boxes, Smartphone, Tags, Users as UsersIcon,
  BookOpen, FileX, BarChart3, Landmark, Briefcase, Wallet, HandCoins, PieChart, Truck, Settings, UserCog, Receipt,
  Check, Minus, Lock, Search, Plus, ChevronDown, type LucideIcon,
} from "lucide-react";
import { sql } from "@/lib/db";
import { requirePermission, ROLE_LABEL, ROLE_PERMISSIONS, previewAllowed } from "@/lib/auth";
import type { Role } from "@/lib/roles";
import { UserForm } from "@/components/user-form";
import { PasswordForm } from "@/components/password-form";
import { DetailsCloser } from "@/components/details-closer";
import { dateTime } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { hasModule, PLAN_NAME, PLAN_ORDER, packageSeatsAt, type Module, type Plan } from "@/lib/plans";
import { previewRole } from "@/lib/preview-actions";
import { handOverOwnership } from "@/lib/auth-actions";

export const metadata = { title: "Users" };

/**
 * What a person can do, area by area: one row per thing they might open,
 * whether they can view it and whether they can work in it. Read-only:
 * the role decides, and only the provider changes a role.
 */
type Row = { label: string; icon: LucideIcon; view: string | null; work: string | null; module?: Module };
const GROUPS: { name: string; module?: Module; rows: Row[] }[] = [
  { name: "Sales", module: "sales", rows: [
    { label: "Counter sale", icon: ScanLine, view: "pos.sell", work: "pos.sell" },
    { label: "Sales invoices and receipts", icon: ShoppingCart, view: "sales.view", work: "sales.post" },
    { label: "Returns and credit notes", icon: Undo2, view: "sales.view", work: "sales.return" },
    { label: "Discounts above the limit", icon: Percent, view: null, work: "discount.unlimited" },
  ] },
  { name: "Purchases", module: "purchases", rows: [
    { label: "Orders, receipts and bills", icon: Package, view: "purchase.view", work: "purchase.post" },
    { label: "Landed cost", icon: Ship, view: "cost.view", work: "purchase.post", module: "landed_cost" },
  ] },
  { name: "Inventory", module: "inventory", rows: [
    { label: "Stock on hand", icon: Boxes, view: "inventory.view", work: "inventory.manage" },
    { label: "Stock counts", icon: ScanLine, view: null, work: "inventory.count" },
    { label: "Products", icon: Smartphone, view: "inventory.view", work: "items.manage" },
    { label: "Costs and margins", icon: Tags, view: "cost.view", work: null },
  ] },
  { name: "Customers and suppliers", rows: [
    { label: "Partners", icon: UsersIcon, view: "sales.view", work: "partners.manage" },
  ] },
  { name: "Accounting", module: "accounting", rows: [
    { label: "Cash, bank and journals", icon: BookOpen, view: "accounting.view", work: "accounting.post" },
    { label: "Void and correct documents", icon: FileX, view: null, work: "documents.void" },
    { label: "Reports", icon: BarChart3, view: "reports.view", work: null },
    { label: "Fixed assets", icon: Landmark, view: "accounting.view", work: "accounting.post", module: "fixed_assets" },
    { label: "Equity", icon: PieChart, view: "accounting.view", work: "accounting.post", module: "equity" },
  ] },
  { name: "HR & Payroll", module: "hr", rows: [
    { label: "Employees", icon: Briefcase, view: "hr.employees.view", work: "hr.employees.edit" },
    { label: "Salaries and payroll", icon: Wallet, view: "hr.salary.view", work: "hr.payroll.post" },
    { label: "Salary advances", icon: HandCoins, view: "hr.advances", work: "hr.advances" },
  ] },
  { name: "Settings", rows: [
    { label: "Company settings", icon: Settings, view: "settings.manage", work: "settings.manage" },
    { label: "Users", icon: UserCog, view: "users.manage", work: "users.manage" },
    { label: "Receipt templates", icon: Receipt, view: "receipts.manage", work: "receipts.manage" },
    { label: "Logistics", icon: Truck, view: "settings.manage", work: "settings.manage", module: "logistics" },
  ] },
];

export default async function Users({ searchParams }: { searchParams: Promise<{ u?: string; q?: string; new?: string }> }) {
  const admin = await requirePermission("users.manage");
  const sp = await searchParams;
  const [users, branches, company, [seat]] = await Promise.all([
    sql`select u.id, u.name, u.initials, u.email, u.role, u.seat, u.seat_plan, u.is_active, u.password_hash is not null as can_sign_in, u.last_login_at, u.branch_id, u.sees_all_branches, u.is_owner, b.name as branch_name
          from app_user u left join location b on b.id = u.branch_id
         where u.company_id = ${admin.companyId}
           -- A branch admin manages the people of their own branch only.
           and (${admin.branchId}::uuid is null or u.branch_id = ${admin.branchId})
         order by u.is_active desc, u.name`,
    sql`select id, code, name from location
         where company_id = ${admin.companyId} and parent_id is null and is_active
           and (${admin.branchId}::uuid is null or id = ${admin.branchId}) order by code`,
    getCompany(),
    sql`select plan, package_seats, module_seats from company where id = ${admin.companyId}`,
  ]);
  const people = users as any[];
  const manyBranches = branches.length > 1;
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = q ? people.filter((u) => `${u.name} ${u.email ?? ""} ${ROLE_LABEL[u.role as Role] ?? ""}`.toLowerCase().includes(q)) : people;
  const adding = sp.new === "1";
  const picked = adding ? null : people.find((u) => u.id === sp.u) ?? shown[0] ?? null;
  // The grid shows what the picked person sees: a module seat, its module only.
  const theirs = company && picked ? { ...company, seat: picked.seat ?? "package" } : company;
  const companyPlan = (seat?.plan ?? company?.company_plan ?? "STARTER") as Plan;
  const levelOf = (u: any) => (u.seat_plan ?? companyPlan) as Plan;
  const seats = PLAN_ORDER.reduce((t, p) => t + packageSeatsAt(p, companyPlan, seat?.package_seats), 0);
  const active = people.filter((u) => u.is_active).length;
  // A seat is a person who can sign in; the stand-in Owner (sign-in off) has no password and takes none.
  const signs = (u: any) => u.is_active && u.can_sign_in;
  const inSeat = (k: string) => people.filter((u) => signs(u) && (u.seat ?? "package") === k).length;
  const ms = (seat?.module_seats ?? {}) as Record<string, number>;
  const bought: Record<string, number> = { package: seats, sales: ms.sales ?? 0, purchases: ms.purchases ?? 0, inventory: ms.inventory ?? 0, accounting: ms.accounting ?? 0 };
  const free: Record<string, number> = Object.fromEntries(Object.entries(bought).map(([k, n]) => [k, Math.max(0, n - inSeat(k))]));
  for (const p of PLAN_ORDER) {
    const used = people.filter((u) => signs(u) && (u.seat ?? "package") === "package" && levelOf(u) === p).length;
    free[`pkg:${p}`] = Math.max(0, packageSeatsAt(p, companyPlan, seat?.package_seats) - used);
  }
  const SEAT_NAME: Record<string, string> = { package: "Package seat", sales: "Sales seat", purchases: "Purchases seat", inventory: "Inventory seat", accounting: "Accounting seat" };
  const perms = picked ? (ROLE_PERMISSIONS[picked.role as Role] as string[]) : [];
  // Company settings are for company-wide administrators only (lib/auth-core can()).
  const has = (p: string | null) => !!p && perms.includes(p) && !(p === "settings.manage" && picked?.branch_id);
  // The owner changes anyone; others leave administrators and the owner alone, themselves aside.
  const mayEdit = (u: any) => admin.isOwner || u.id === admin.id || (u.role !== "ADMIN" && !u.is_owner);
  const canPreview = previewAllowed();
  const href = (o: Record<string, string | undefined>) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: sp.q, ...o })) if (v) s.set(k, v);
    return `/settings/users${s.size ? `?${s}` : ""}`;
  };
  const scope = (u: any) => !manyBranches ? null
    : u.branch_name ? `${u.branch_name}${u.sees_all_branches ? " · sees all branches" : ""}`
    : ["ADMIN", "MANAGER"].includes(u.role) ? "All branches" : "Branch not set";

  return (
    <>
      <div className="page-head hero">
        <h1>Users</h1>
        <p className="page-sub">
          {inSeat("package")} of {seats} package seats in use
          {(["sales", "purchases", "inventory", "accounting"] as const).filter((k) => bought[k] > 0 || inSeat(k) > 0)
            .map((k) => ` · ${inSeat(k)} of ${bought[k]} ${SEAT_NAME[k].toLowerCase()}s`).join("")}
          {company ? ` · ${PLAN_NAME[company.plan]} package` : ""}
        </p>
      </div>

      <div className="ppl">
        {/* The people. */}
        <aside className="card ppl-list">
          {/* Folds away so the person's details take the full width. */}
          <details className="ppl-fold" open>
          <summary className="ppl-fold-head"><span>People <span className="page-sub">{people.length}</span></span><ChevronDown size={16} aria-hidden="true" className="ppl-fold-caret" /></summary>
          <form className="ppl-search" role="search">
            <Search size={15} aria-hidden="true" />
            <input name="q" defaultValue={sp.q ?? ""} placeholder="Search people…" aria-label="Search people" />
          </form>
          <Link href={href({ new: "1" })} className={`ppl-add${adding ? " on" : ""}`}><Plus size={15} aria-hidden="true" /> Add a person</Link>
          <ul>
            {shown.map((u) => (
              <li key={u.id}>
                <Link href={href({ u: u.id })} className={`ppl-row${picked?.id === u.id ? " on" : ""}${u.is_active ? "" : " off"}`}>
                  <span className="ppl-avatar">{u.initials ?? u.name.slice(0, 2).toUpperCase()}</span>
                  <span className="ppl-who">
                    <strong>{u.name}</strong>
                    <span>{ROLE_LABEL[u.role as Role] ?? u.role}{u.is_owner ? " · Owner" : ""}{u.is_active ? "" : " · inactive"}</span>
                  </span>
                  {/* Which seat they hold: the package level, or the module. */}
                  {u.is_active && u.can_sign_in && (
                    <span className={`acct-seat-pill ppl-seat ${(u.seat ?? "package") === "package" ? levelOf(u).toLowerCase() : "module"}`}>
                      {(u.seat ?? "package") === "package" ? PLAN_NAME[levelOf(u)] : SEAT_NAME[u.seat].replace(" seat", "")}
                    </span>
                  )}
                </Link>
              </li>
            ))}
            {shown.length === 0 && <li className="page-sub ppl-empty">Nobody matches.</li>}
          </ul>
          </details>
        </aside>

        {/* The selected person, or the form to add one. */}
        <section className="card ppl-detail">
          {adding ? (
            <>
              <div className="ppl-head"><div><h2>Add a person</h2><span className="page-sub">They sign in with their email and this password.</span></div></div>
              <div className="card-body"><UserForm branches={branches as never} free={free} companyPlan={companyPlan} noAdmin={!admin.isOwner} /></div>
            </>
          ) : picked ? (
            <>
              <div className="ppl-head">
                <span className="ppl-avatar lg">{picked.initials ?? picked.name.slice(0, 2).toUpperCase()}</span>
                <div className="ppl-head-who">
                  <h2>{picked.name}{!picked.is_active && <span className="pill reversed">inactive</span>}</h2>
                  <span className="page-sub">
                    {ROLE_LABEL[picked.role as Role] ?? picked.role}{picked.is_owner ? " · Owner" : ""}
                    {(picked.seat ?? "package") === "package" ? ` · ${PLAN_NAME[levelOf(picked)]} seat` : ` · ${SEAT_NAME[picked.seat]}`}
                    {scope(picked) ? ` · ${scope(picked)}` : ""}
                    {` · last sign-in ${picked.last_login_at ? dateTime(picked.last_login_at) : "never"}`}
                  </span>
                </div>
                <div className="ppl-head-actions">
                  <DetailsCloser selector="details.ppl-edit" />
                  {canPreview && picked.role !== "ADMIN" && (
                    <form action={previewRole}>
                      <input type="hidden" name="role" value={picked.role} />
                      <input type="hidden" name="branch" value={picked.sees_all_branches ? "" : picked.branch_id ?? ""} />
                      <input type="hidden" name="seat_plan" value={(picked.seat ?? "package") === "package" ? levelOf(picked) : ""} />
                      <button type="submit" className="btn">View as {picked.name.split(" ")[0]}</button>
                    </form>
                  )}
                  {admin.isOwner && picked.id !== admin.id && picked.role === "ADMIN" && !picked.branch_id && picked.can_sign_in && (
                    <details className="ppl-edit">
                      <summary className="btn">Make owner</summary>
                      <div className="ppl-edit-pop form">
                        <p className="page-sub">{picked.name} becomes the owner and the only one who can add or change administrators.</p>
                        {picked.is_active && (
                          <form action={handOverOwnership}>
                            <input type="hidden" name="id" value={picked.id} />
                            <input type="hidden" name="mode" value="stay" />
                            <button type="submit" className="btn">Hand over, I stay an administrator</button>
                          </form>
                        )}
                        <form action={handOverOwnership}>
                          <input type="hidden" name="id" value={picked.id} />
                          <input type="hidden" name="mode" value="leave" />
                          <button type="submit" className="btn danger">Hand over and step down</button>
                        </form>
                        <span className="hint">Stepping down signs you out and switches your account off. {picked.name.split(" ")[0]} takes over your seat, so no extra seat is needed.</span>
                      </div>
                    </details>
                  )}
                  {/* Keyed by person: without it the open form kept the last person's role and seat. */}
                  {mayEdit(picked) && picked.can_sign_in && <details className="ppl-edit" key={`pw-${picked.id}`}>
                    <summary className="btn">Change password</summary>
                    <div className="ppl-edit-pop"><PasswordForm id={picked.id} name={picked.name} self={picked.id === admin.id} /></div>
                  </details>}
                  {mayEdit(picked) && <details className="ppl-edit" key={`ed-${picked.id}`}>
                    <summary className="btn">Edit</summary>
                    <div className="ppl-edit-pop">
                      <UserForm branches={branches as never} free={free} companyPlan={companyPlan} noAdmin={!admin.isOwner && picked.id !== admin.id} user={{ id: picked.id, name: picked.name, email: picked.email ?? "", role: picked.role, is_active: picked.is_active, has_password: picked.can_sign_in, branch_id: picked.branch_id, sees_all_branches: picked.sees_all_branches, seat: picked.seat ?? "package", seat_plan: picked.seat_plan }} />
                    </div>
                  </details>}
                </div>
              </div>

              <div className="perm">
                <p className="perm-note">
                  <Lock size={15} aria-hidden="true" />
                  <span>
                    <strong>Set by the role. You can’t change these here.</strong>{" "}
                    This is what {/^[AEIOU]/.test(ROLE_LABEL[picked.role as Role]) ? "an" : "a"} {ROLE_LABEL[picked.role as Role]} can do. To change what {picked.name.split(" ")[0]} can do, ask your provider for another role.
                  </span>
                </p>
                {GROUPS.filter((g) => !g.module || hasModule(theirs, g.module)).map((g) => {
                  const rows = g.rows.filter((r) => !r.module || hasModule(theirs, r.module));
                  if (rows.length === 0) return null;
                  return (
                    <table key={g.name} className="perm-table">
                      <colgroup><col /><col className="perm-col" /><col className="perm-col" /></colgroup>
                      <thead><tr><th>{g.name}</th><th>View</th><th>Work in</th></tr></thead>
                      <tbody>
                        {rows.map((r) => {
                          const Icon = r.icon;
                          const v = has(r.view) || has(r.work), w = has(r.work);
                          return (
                            <tr key={r.label}>
                              <td><span className="perm-label"><Icon size={16} aria-hidden="true" />{r.label}</span></td>
                              <td><Tick on={r.view === null ? null : v} locked={w && r.view !== null} /></td>
                              <td><Tick on={r.work === null ? null : w} /></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="card-body page-sub">Nobody yet. Add a person to begin.</div>
          )}
        </section>
      </div>
    </>
  );
}

/** A read-only tick: yes, no, or nothing to grant here. `locked`: on because Work in is. */
function Tick({ on, locked }: { on: boolean | null; locked?: boolean }) {
  if (on === null) return <span className="tick na" aria-label="not applicable" />;
  return (
    <span className={`tick${on ? " yes" : ""}${locked ? " locked" : ""}`} title={locked ? "Comes with Work in · set by the role" : "Set by the role"}>
      <span className="tick-box">{locked ? <Lock size={10} strokeWidth={2.5} aria-hidden="true" /> : on ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : <Minus size={10} aria-hidden="true" />}</span>
      <span className="tick-text">{locked ? "Included" : on ? "Yes" : "No"}</span>
    </span>
  );
}
