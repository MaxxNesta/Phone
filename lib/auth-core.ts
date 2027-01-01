import { scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { hashSync as argon2Hash, verifySync as argon2Verify } from "@node-rs/argon2";
import { sql } from "./db";

// Roles, permissions, passwords and session lookup (migration 0118).
// No Next.js imports, so middleware can use it; lib/auth.ts adds cookies.
//
// The role → permission map lives here, in code, because every permission is
// checked by code. Server-side is the only check that counts: middleware gates
// pages by path, every server action calls requirePermission first, and the
// navigation hiding things is a courtesy on top.

import { ROLES, ROLE_LABEL, type Role } from "./roles";
import { SIGN_IN_REQUIRED } from "./features";
import { capPlan, packageSeatsAt, PLAN_NAME, type Plan, type Seat } from "./plans";
export { ROLES, ROLE_LABEL, type Role };

export type Permission =
  | "pos.sell"            // ring up a counter sale, take payment
  | "sales.view"
  | "sales.post"          // invoices, receipts from customers
  | "sales.return"        // customer returns, credit notes
  | "documents.void"      // void and correct posted documents
  | "discount.unlimited"  // above the role's discount ceiling
  | "cost.view"           // cost, margin, inventory value
  | "purchase.view"
  | "purchase.post"
  | "inventory.view"
  | "inventory.manage"    // receive, transfer, adjust, holds
  | "inventory.count"     // scan stock counts (0261); settling them needs inventory.manage
  | "partners.manage"
  | "items.manage"
  | "brands.manage"       // add a brand: owner only, the shop sells Apple
  | "items.duplicates"    // keep two variants of one configuration on purpose
  | "accounting.view"
  | "accounting.post"
  | "reports.view"
  | "settings.manage"
  | "receipts.manage"     // receipt templates: admins all; managers their own branch's
  | "users.manage"
  // HR & Payroll (migration 0186). Salaries are kept from everyone who is
  // not given them, accountants included: the ledger carries payroll per
  // account and branch, never per person.
  | "hr.employees.view"
  | "hr.employees.edit"
  | "hr.salary.view"       // salary settings, payslips, bank details
  | "hr.salary.edit"
  | "hr.advances"          // view and record salary advances
  | "hr.payroll.prepare"
  | "hr.payroll.post"      // post or reverse a payroll run
  | "hr.payroll.pay"       // record salary payments
  | "hr.payroll.accounting" // a run's totals and journal, without per-person figures
  | "hr.attendance.view"   // the team's attendance boards and sheets
  | "hr.attendance.manage" // shifts, holidays, branch pins; fix days and approve corrections
  | "hr.leave.manage"      // leave types and days, HR's approval, leave recorded for someone
  // Customer follow-up (0254). Use: your own customers' follow-ups, calls,
  // promises and money received. Manage: everyone's, owners, steps and phones.
  // Check payments: tick money received as seen in the account.
  | "crm.use"
  | "crm.manage"
  | "crm.payments.check";

const ALL: Permission[] = [
  "pos.sell", "sales.view", "sales.post", "sales.return", "documents.void",
  "discount.unlimited", "cost.view", "purchase.view", "purchase.post",
  "inventory.view", "inventory.manage", "inventory.count", "partners.manage", "items.manage", "brands.manage", "items.duplicates",
  "accounting.view", "accounting.post", "reports.view", "settings.manage", "users.manage",
  "receipts.manage",
  "hr.employees.view", "hr.employees.edit", "hr.salary.view", "hr.salary.edit", "hr.advances",
  "hr.payroll.prepare", "hr.payroll.post", "hr.payroll.pay", "hr.payroll.accounting",
  "hr.attendance.view", "hr.attendance.manage", "hr.leave.manage",
  "crm.use", "crm.manage", "crm.payments.check",
];

/** Pay is the owner's to see: a manager keeps the staff list and advances, not salaries or payroll. */
const HR_OWNER_ONLY: Permission[] = ["hr.salary.view", "hr.salary.edit", "hr.payroll.prepare",
  "hr.payroll.post", "hr.payroll.pay", "hr.payroll.accounting"];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  ADMIN: ALL,
  MANAGER: ALL.filter((p) => p !== "users.manage" && p !== "settings.manage" && !HR_OWNER_ONLY.includes(p)),
  CASHIER: ["pos.sell", "sales.view", "sales.post", "inventory.view", "inventory.count", "partners.manage", "crm.use"],
  SALESPERSON: ["pos.sell", "sales.view", "inventory.view", "inventory.count", "partners.manage", "crm.use"],
  // Stock is valued at cost, so whoever runs inventory sees it (2026-11-14).
  INVENTORY: ["inventory.view", "inventory.manage", "inventory.count", "purchase.view", "items.manage", "cost.view"],
  // Buys: orders, goods receipts, bills and supplier returns, and the
  // suppliers behind them. Sees stock to know what to buy; pays nobody.
  PURCHASER: ["purchase.view", "purchase.post", "inventory.view", "partners.manage"],
  ACCOUNTANT: ["sales.view", "purchase.view", "inventory.view", "cost.view",
    "accounting.view", "accounting.post", "reports.view", "partners.manage",
    // A run's totals and journal, and paying it as a batch; no one's salary.
    "hr.payroll.accounting", "hr.payroll.pay",
    // Sees the follow-ups and ticks collectors' money as seen in the account.
    "crm.use", "crm.payments.check"],
};

/** The largest line discount a role may give without discount.unlimited. */
export const DISCOUNT_CEILING_PCT = 5;

export type SessionUser = {
  id: string; companyId: string; name: string; initials: string;
  email: string; role: Role;
  /** The branch this person works at; null for every branch (admin/manager only). */
  branchId: string | null;
  /** May see every branch's documents and reports, though posting stays at branchId. */
  seesAllBranches: boolean;
  /** A package seat's level (0198); null means the company's package. */
  seatPlan?: string | null;
  /** package, or the one module this person's seat is for (0197). */
  seat?: string;
  /** The company's one owner (0280): the only one who may add or change administrators. */
  isOwner?: boolean;
};

/** Only these roles may work across every branch. */
export const ALL_BRANCH_ROLES: Role[] = ["ADMIN", "MANAGER"];

export function can(user: (Pick<SessionUser, "role"> & { branchId?: string | null }) | null | undefined, p: Permission) {
  // Company settings belong to company-wide administrators; a branch admin keeps the rest.
  if (p === "settings.manage" && user?.branchId) return false;
  return Boolean(user && ROLE_PERMISSIONS[user.role]?.includes(p));
}

/**
 * Who may change whom (0280), or why not: the owner changes anyone; a company
 * admin everyone but administrators and the owner; a branch admin only the
 * people of their own branch. `was` is the account as stored, null when new.
 * Nobody in the shop changes an existing person's role, the owner included: the
 * provider does, with scripts/set-package.mjs --role (owner, 2026-12-31).
 */
export function userChangeRefused(
  admin: Pick<SessionUser, "id" | "branchId" | "isOwner">,
  was: { id: string; role: string; isOwner: boolean; branchId: string | null },
  next: { role: string; branchId: string | null },
): string | null {
  const self = was.id === admin.id;
  if (was.isOwner && !self) return "Only the owner can change the owner's account.";
  if (was.role !== next.role) return "Roles are set by your provider. Ask them to change this person's role.";
  if (self && admin.isOwner && next.branchId) return "The owner works across every branch.";
  if (admin.isOwner) return null;
  if (!self && was.role === "ADMIN") return "Only the owner can change administrators.";
  if (self && next.branchId !== was.branchId) return "Only the owner can move an administrator to another branch.";
  if (admin.branchId && !self && (next.branchId !== admin.branchId || was.branchId !== admin.branchId)) {
    return "You manage the people of your own branch only.";
  }
  return null;
}

/**
 * Why this seat cannot take one more person, or null when it can. A seat's
 * level never counts above the company's, for them or for those already there.
 * Holds the company row, so inside a transaction two people cannot both take the last seat.
 */
export async function noSeatFree(db: typeof sql, companyId: string, seat: Seat, seatPlan: Plan | null, exceptId: string | null = null): Promise<string | null> {
  const [c] = await db`select plan, package_seats, module_seats from company where id = ${companyId} for no key update`;
  const level = capPlan(seatPlan, c.plan);
  const holders = await db`
    select u.seat_plan from app_user u
     where u.company_id = ${companyId} and u.is_active and u.seat = ${seat} and u.password_hash is not null
       and u.id is distinct from ${exceptId}::uuid`;
  const taken = holders.filter((h) => seat !== "package" || capPlan(h.seat_plan, c.plan) === level).length;
  const limit = seat === "package" ? packageSeatsAt(level, c.plan, c.package_seats) : Number(c.module_seats?.[seat] ?? 0);
  const what = seat === "package" ? `${PLAN_NAME[level]} package seat` : `${seat} seat`;
  return taken < limit ? null : `No ${what} is free.`;
}

/** The whole-business dashboard is the owner's and manager's; everyone else starts on their own overview. */
export function seesMainDashboard(user: Pick<SessionUser, "role"> | null | undefined) {
  return Boolean(user && (user.role === "ADMIN" || user.role === "MANAGER"));
}

/** Where a person lands: the main dashboard, or the first overview their role may open. */
export function homeFor(user: Pick<SessionUser, "role" | "seat">): string {
  // A module seat starts in its own module.
  const seatHome: Record<string, string> = { sales: can(user, "sales.view") ? "/sales" : "/pos", purchases: "/purchases", inventory: "/inventory", accounting: "/finance/journal" };
  if (user.seat && seatHome[user.seat]) return seatHome[user.seat];
  if (seesMainDashboard(user)) return "/";
  if (can(user, "sales.view")) return "/sales";
  if (can(user, "purchase.view")) return "/purchases";
  if (can(user, "pos.sell")) return "/pos";
  return "/inventory";
}

// ------------------------------------------------------------ passwords --

// argon2id at OWASP's first setting: 19 MiB, 2 passes, 1 lane (~15-50 ms).
// Sync on purpose: hashes run one at a time, so a burst of sign-ins never
// holds more than one 19 MiB block of the function's 2 GB.
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
const ARGON2_PREFIX = `$argon2id$v=19$m=${ARGON2.memoryCost},t=${ARGON2.timeCost},p=${ARGON2.parallelism}$`;

/** Longer is refused: a form may post 12 MB (uploads), and no one types more. */
export const MAX_PASSWORD = 256;

export function hashPassword(password: string): string {
  if (password.length < 8) throw new Error("A password needs at least 8 characters");
  if (password.length > MAX_PASSWORD) throw new Error(`A password can be at most ${MAX_PASSWORD} characters`);
  return argon2Hash(password, ARGON2);
}

/** Saved the old way (scrypt, or argon2id at other settings): re-save it at the next sign-in. */
export function needsRehash(stored: string | null): boolean {
  return !!stored && !stored.startsWith(ARGON2_PREFIX);
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  if (stored.startsWith("$argon2id$")) {
    try { return argon2Verify(stored, password); } catch { return false; }
  }
  // Hashes from before 2026-12-19, and from the DEV scripts: scrypt$salt$hash.
  const [scheme, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

let dummies: { argon2: string; scrypt: string } | null = null;

/**
 * Sign-in's check: every attempt pays for one argon2id and one scrypt, so how
 * long the answer takes says neither whether the email exists nor how its
 * password is saved (unknown, no password, old scrypt, argon2id).
 */
export function verifySignIn(password: string, stored: string | null): boolean {
  const salt = Buffer.alloc(16);
  dummies ??= {
    argon2: hashPassword("not a password anyone has"),
    scrypt: `scrypt$${salt.toString("base64")}$${scryptSync("not a password anyone has", salt, 64).toString("base64")}`,
  };
  const ok = verifyPassword(password, stored);
  if (!stored?.startsWith("$argon2id$")) verifyPassword(password, dummies.argon2);
  if (!stored?.startsWith("scrypt$")) verifyPassword(password, dummies.scrypt);
  return ok;
}

export const SESSION_COOKIE = "erp_session";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** A session ends 12 hours after sign-in, or after 2 hours with nobody using it. */
export const SESSION_HOURS = 12;
export const SESSION_IDLE_MINUTES = 120;

/** The user a session token belongs to, if it is live. Shared with middleware. */
export async function userForToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const hash = tokenHash(token);
  const [u] = await sql`
    select u.id, u.company_id, u.name, u.initials, u.email, u.role, u.branch_id, u.sees_all_branches, u.seat_plan, u.seat, u.is_owner,
           s.last_seen_at < now() - interval '5 minutes' as stale
      from user_session s join app_user u on u.id = s.user_id
     where s.token_hash = ${hash} and s.expires_at > now()
       and s.last_seen_at > now() - make_interval(mins => ${SESSION_IDLE_MINUTES})
       and u.is_active`;
  if (!u) return null;
  // Marked as used at most every five minutes, not on every request.
  if (u.stale) await sql`update user_session set last_seen_at = now() where token_hash = ${hash}`;
  return { id: u.id, companyId: u.company_id, name: u.name, initials: u.initials,
           email: u.email, role: u.role as Role, branchId: u.branch_id ?? null,
           seesAllBranches: Boolean(u.sees_all_branches), seatPlan: (u.seat_plan as string | null) ?? null, seat: (u.seat as string) ?? "package", isOwner: Boolean(u.is_owner) };
}

/** An active login by id, as a session would carry it: the staff phone app acts as its employee's login. */
export async function userById(id: string | null | undefined): Promise<SessionUser | null> {
  if (!id) return null;
  const [u] = await sql`
    select u.id, u.company_id, u.name, u.initials, u.email, u.role, u.branch_id, u.sees_all_branches, u.seat_plan, u.seat, u.is_owner
      from app_user u where u.id = ${id} and u.is_active`;
  if (!u) return null;
  return { id: u.id, companyId: u.company_id, name: u.name, initials: u.initials,
           email: u.email, role: u.role as Role, branchId: u.branch_id ?? null,
           seesAllBranches: Boolean(u.sees_all_branches), seatPlan: (u.seat_plan as string | null) ?? null, seat: (u.seat as string) ?? "package", isOwner: Boolean(u.is_owner) };
}

/**
 * Whether anyone has to sign in: the developer switch SIGN_IN_REQUIRED in
 * lib/features.ts. Off, every request acts as the owner. On, it fails closed:
 * only a run outside production may switch it off, and only with
 * AUTH_DISABLED=true. AUTH_REQUIRED=true turns it on regardless, for testing.
 * Nothing below needs to know which mode it is in.
 */
export function authRequired(): boolean {
  return signInRule(SIGN_IN_REQUIRED, process.env);
}

/** The rule itself, apart from the switch and the process, so it can be tested in every combination. */
export function signInRule(switchOn: boolean, env: Record<string, string | undefined>): boolean {
  if (env.AUTH_REQUIRED === "true") return true;
  if (!switchOn) return false;
  return !(env.AUTH_DISABLED === "true" && env.VERCEL_ENV !== "production");
}

/**
 * The owner, for when sign-in is off: an administrator row in app_user,
 * made the first time it is needed, so documents still say who posted them.
 *
 * Read first: the row exists on every request but the first, so the upsert —
 * a write, and an extra round trip — runs only when the row is missing or no
 * longer an active administrator, which is exactly when it changes anything.
 */
export async function ownerUser(): Promise<SessionUser | null> {
  const toUser = (u: Record<string, any>): SessionUser => ({
    id: u.id, companyId: u.company_id, name: u.name, initials: u.initials,
    // With sign-in off there is one person, the owner, and the owner works everywhere.
    email: u.email ?? "", role: u.role as Role, branchId: null, seesAllBranches: true, isOwner: true });
  // The company is found inside the same statement, with no parameters: one
  // round trip, and it need not wait for the layout's own company lookup.
  const [found] = await sql`
    select u.id, u.company_id, u.name, u.initials, u.email, u.role, u.is_active
      from app_user u
     where u.name = 'Owner'
       and u.company_id = (select id from company order by created_at limit 1)`;
  if (found && found.role === "ADMIN" && found.is_active) return toUser(found);
  const [co] = await sql`select id from company order by created_at limit 1`;
  if (!co) return null;
  const coId = co.id;
  const [u] = await sql`
    insert into app_user (company_id, name, initials, role, is_owner)
    values (${coId}, 'Owner', 'OW', 'ADMIN', not exists (select 1 from app_user where company_id = ${coId} and is_owner))
    on conflict (company_id, name) do update set role = 'ADMIN', is_active = true, branch_id = null
    returning id, company_id, name, initials, email, role`;
  return toUser(u);
}

// ------------------------------------------------------- page gating ----
//
// First match wins, so narrower prefixes come first. A path not listed needs
// only a signed-in user.

export const PATH_PERMISSIONS: Array<[string, Permission]> = [
  // Voids and amendments across every branch and document type.
  ["/documents/history", "accounting.view"],
  ["/settings/users", "users.manage"],
  ["/settings/receipt-templates", "receipts.manage"],
  // Rates are kept by whoever buys stock; the page itself refuses edits to
  // the currency list to anyone but an administrator.
  ["/settings/currencies", "purchase.view"],
  ["/settings", "settings.manage"],
  ["/finance", "accounting.view"],
  ["/ledger", "accounting.view"],
  ["/payables", "accounting.view"],
  // The ratios read the balance sheet, so they open with the books, not with sales reports.
  ["/reports/financial-ratios", "accounting.view"],
  ["/reports/executive", "accounting.view"],
  // Every person, branch and sign-in address: administrators only (0253).
  ["/reports/audit", "users.manage"],
  ["/reports", "reports.view"],
  ["/sales/reports", "reports.view"],
  ["/sales/deliver/carriers", "partners.manage"],
  ["/sales/service/new", "pos.sell"],
  ["/sales", "sales.view"],
  ["/repairs/new", "pos.sell"],
  ["/repairs", "sales.view"],
  ["/receivables", "sales.view"],
  // Any posted sale's receipt or voucher prints from its invoice: the page itself checks sales.view.
  ["/pos/receipt", "sales.view"],
  ["/pos", "pos.sell"],
  // A landed cost shows and changes what stock cost, so cost visibility,
  // not purchasing, is what opens it.
  ["/purchases/landed-costs", "cost.view"],
  ["/purchases/landed-cost-clearing", "cost.view"],
  ["/purchases", "purchase.view"],
  // Only a redirect to the margin and aging reports now.
  ["/inventory/intelligence", "cost.view"],
  ["/inventory/counts", "inventory.count"],
  ["/inventory", "inventory.view"],
  ["/warehouses", "inventory.view"],
  ["/items", "inventory.view"],
  ["/products", "items.manage"],
  ["/logistics", "settings.manage"],
  // Customer follow-up: the team, owners, steps and phones are managers'.
  ["/crm/team", "crm.manage"],
  ["/crm/settings", "crm.manage"],
  ["/crm/import", "crm.manage"],
  ["/crm", "crm.use"],
  // HR & Payroll. Payroll runs open with salaries or with payroll accounting;
  // the pages check which, and show per-person figures only with salaries.
  ["/hr/settings", "settings.manage"],
  ["/hr/employees", "hr.employees.view"],
  ["/hr/advances", "hr.advances"],
  ["/hr/payslips", "hr.salary.view"],
  ["/hr/bonuses", "hr.salary.view"],
  // Attendance: the team's boards. Clocking in yourself is /hr/me, open to any
  // login linked to an employee.
  ["/hr/attendance", "hr.attendance.view"],
  // The team's leave; asking for your own is /hr/me/leave.
  ["/hr/leave", "hr.attendance.view"],
];

/**
 * What it takes to open a document, by its type.
 *
 * /documents/<id> sits under no listed prefix, so the path check let any
 * signed-in user open any document — a cashier could read a goods receipt
 * and the cost of every phone on it. A document is the side of the business
 * it belongs to: a purchase needs purchase.view, a voucher accounting.view.
 * An unknown type needs the most, not the least.
 */
const DOCUMENT_PERMISSIONS: Record<string, Permission> = {
  SALES_ORDER: "sales.view", SALES_INVOICE: "sales.view", SALES_RETURN: "sales.view",
  CUSTOMER_RECEIPT: "sales.view", CUSTOMER_REFUND: "sales.view", CREDIT_NOTE: "sales.view", SUPPLIER_REFUND: "purchase.view",
  PURCHASE_ORDER: "purchase.view", GOODS_RECEIPT: "purchase.view", PURCHASE_INVOICE: "purchase.view",
  PURCHASE_RETURN: "purchase.view", SUPPLIER_PAYMENT: "purchase.view", DEBIT_NOTE: "purchase.view",
  CONSIGNMENT_RECEIPT: "purchase.view", LANDED_COST: "cost.view",
  DELIVERY: "inventory.view", FREE_GOODS: "inventory.view", STOCK_TRANSFER: "inventory.view", STOCK_ADJUSTMENT: "inventory.view",
  BASKET_MADE: "inventory.view", BASKET_OPENED: "inventory.view",
};

export function permissionForDocument(docType: string): Permission {
  return DOCUMENT_PERMISSIONS[docType] ?? "accounting.view";
}

/** Whether this person may see a document of this type at all (lists, search, attachments). */
export function canSeeDocument(user: Pick<SessionUser, "role"> | null | undefined, docType: string) {
  return can(user, permissionForDocument(docType));
}

/** A total this person may not see: a document they may not open, or a stock document's, which is what the goods cost. */
const TOTAL_IS_COST = new Set(["DELIVERY", "STOCK_TRANSFER", "STOCK_ADJUSTMENT", "BASKET_MADE", "BASKET_OPENED"]);
export function hidesTotal(user: Pick<SessionUser, "role"> | null | undefined, docType: string) {
  return !canSeeDocument(user, docType) || (TOTAL_IS_COST.has(docType) && !can(user, "cost.view"));
}

export function permissionForPath(path: string): Permission | null {
  // A product's photo is shown wherever its phone is: on the IMEI page anyone may open.
  if (/^\/items\/[^/]+\/photo$/.test(path)) return null;
  // The assistant's question log: anyone signed in reads their own; admins read all (the page decides).
  if (path === "/reports/assistant") return null;
  for (const [prefix, p] of PATH_PERMISSIONS) {
    if (path === prefix || path.startsWith(prefix + "/")) return p;
  }
  return null;
}
