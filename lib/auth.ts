import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { currentActor } from "./actor";
import { deviceOf } from "./login-throttle";
import { sql } from "./db";
import { hasModule, isPackageModule, type Module, type Plan } from "./plans";
import {
  can, userForToken, tokenHash, SESSION_COOKIE, ROLE_LABEL, ROLES, authRequired, ownerUser, SESSION_HOURS, SESSION_IDLE_MINUTES,
  type Permission, type SessionUser,
} from "./auth-core";

export * from "./auth-core";

// Cookie-bound half of sign-in: making and ending sessions, and asking who
// is on this request. Server-side checks are the ones that count — every
// server action calls requirePermission before it does anything.

// ------------------------------------------------------------- sessions --

/** Signs this browser in; returns the new session's token hash, for whoever keeps track of it (a QR phone, 0255). */
export async function createSession(userId: string): Promise<string> {
  // Ended sessions are deleted rather than left to pile up; their sign-in
  // rows are stamped first, at the last activity, as timed out (0202).
  await sql`
    with gone as (
      delete from user_session where expires_at < now()
          or last_seen_at < now() - make_interval(mins => ${SESSION_IDLE_MINUTES})
      returning sign_in_id, last_seen_at)
    update user_sign_in l set signed_out_at = g.last_seen_at, ended_by = 'TIMEOUT'
      from gone g where l.id = g.sign_in_id and l.signed_out_at is null`;
  const token = randomBytes(32).toString("base64url");
  const where = await requestFrom();
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000);
  await sql`
    with log as (
      insert into user_sign_in (company_id, user_id, ip, device)
      select company_id, id, ${where.ip}, ${where.device} from app_user where id = ${userId}
      returning id)
    insert into user_session (user_id, token_hash, expires_at, sign_in_id)
    values (${userId}, ${tokenHash(token)}, ${expires}, (select id from log))`;
  await sql`update app_user set last_login_at = now() where id = ${userId}`;
  // Next year's calendar, three months early (0308). A failure must not stop the sign-in; the next one tries again.
  await sql`select fn_open_fiscal_years(company_id) from app_user where id = ${userId}`.catch((e) => console.error("fiscal year not opened", e));
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", path: "/", expires,
    secure: process.env.NODE_ENV === "production",
  });
  return tokenHash(token);
}

/** The address and device a request came from, for the sign-in record (0253). */
export async function requestFrom(): Promise<{ ip: string | null; device: string | null }> {
  try {
    const h = await headers();
    return { ip: h.get("x-forwarded-for")?.split(",")[0]?.trim() || null, device: deviceOf(h.get("user-agent")) };
  } catch { return { ip: null, device: null }; }
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  // Signing out stamps the sign-in row (0202) as the session goes.
  if (token) await sql`
    with gone as (delete from user_session where token_hash = ${tokenHash(token)} returning sign_in_id)
    update user_sign_in l set signed_out_at = now(), ended_by = 'SIGN_OUT'
      from gone g where l.id = g.sign_in_id and l.signed_out_at is null`;
  jar.delete(SESSION_COOKIE);
}

/** Who is asking, once per request. */
/** Test sites only: with sign-in off, the owner can look at the app as another role. */
export const PREVIEW_ROLE_COOKIE = "preview_role";
export const PREVIEW_BRANCH_COOKIE = "preview_branch";
export const PREVIEW_PLAN_COOKIE = "preview_plan";
export const previewAllowed = () => !authRequired() && process.env.VERCEL_ENV !== "production";

/**
 * A request from the staff phone app (app/api/staff) acts as the login linked
 * to the phone's employee, through the same checks as the website: every
 * permission, branch and "not your own" rule reads the user from here.
 */
const actingAs = new AsyncLocalStorage<SessionUser>();
export function asUser<T>(user: SessionUser, fn: () => Promise<T>): Promise<T> {
  return actingAs.run(user, fn);
}

export const currentUser = async (): Promise<SessionUser | null> => actingAs.getStore() ?? sessionUser();

/**
 * The person lib/db.ts names to the database for the audit trail (0253):
 * whoever an action said is acting, else whoever this request belongs to.
 * Outside a request (a script, an import) nobody — never a guess.
 */
export async function auditActorId(): Promise<string | null> {
  const named = currentActor() ?? actingAs.getStore()?.id;
  if (named) return named;
  try { await cookies(); } catch { return null; }
  return (await currentUser())?.id ?? null;
}

const sessionUser = cache(async (): Promise<SessionUser | null> => {
  // Sign-in off: everyone is the owner — or, on a test site, the role being previewed.
  if (!authRequired()) {
    const owner = await ownerUser();
    if (!owner || !previewAllowed()) return owner;
    // Outside a request (a script calling an action) there is no browser and
    // so no role being previewed: plain owner.
    let jar: Awaited<ReturnType<typeof cookies>>;
    try { jar = await cookies(); } catch { return owner; }
    const as = jar.get(PREVIEW_ROLE_COOKIE)?.value;
    if (!as || !(ROLES as readonly string[]).includes(as)) return owner;
    // A branch id means "works at this branch only"; none means all branches.
    const branch = jar.get(PREVIEW_BRANCH_COOKIE)?.value || null;
    const plan = jar.get(PREVIEW_PLAN_COOKIE)?.value || null;
    return { ...owner, role: as as SessionUser["role"], branchId: branch, seesAllBranches: !branch, seatPlan: plan, isOwner: false };
  }
  return userForToken((await cookies()).get(SESSION_COOKIE)?.value);
});

export async function requireUser(): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) throw new Error("Your session has ended. Sign in again.");
  return u;
}

/**
 * Refuses any change while the provider's console has this shop read-only or
 * suspended (0217). requirePermission calls it for every permission that is
 * not a ".view"; an action that checks rights its own way (can() after
 * requireUser) must call it too, or it writes straight past the block.
 * Tagged, because a production build hides an error's message from the
 * browser but passes its digest on: app/error.tsx reads the tag and says why.
 */
export async function assertShopWritable(): Promise<void> {
  const [c] = await sql`select access_status from company order by created_at limit 1`;
  if (c && (c.access_status === "read_only" || c.access_status === "suspended")) {
    const e = new Error("This shop is read-only until its subscription is renewed. Contact your provider.") as Error & { digest?: string };
    e.digest = "SHOP_READ_ONLY";
    throw e;
  }
}

/**
 * Refuses an action from an add-on the company has not bought (2026-12-04).
 * The menu hiding it is not the check: this is. Asks of the company, not the
 * seat: a module seat narrows the menus, not what the shop paid for. Tagged
 * "(add-on key)" so the refusal opens the "Not in your package" popup.
 */
export async function requireAddon(m: Module): Promise<void> {
  const { getCompany } = await import("./queries");
  const c = await getCompany();
  if (!hasModule({ modules: c?.modules, plan: (c?.company_plan ?? c?.plan) as Plan | undefined, features: c?.features, addons_off: c?.addons_off }, m)) {
    // Equity, Logistics, Fixed Assets and Landed cost come with Standard and Advanced rather than being bought on their own.
    throw new Error(`This is not in this company's package (${isPackageModule(m) ? "package" : "add-on"} ${m}).`);
  }
}

export async function requirePermission(p: Permission): Promise<SessionUser> {
  const u = await requireUser();
  if (!can(u, p)) {
    throw new Error(`${ROLE_LABEL[u.role]} accounts cannot do this (${p}). Ask a manager.`);
  }
  // Every HR permission is the HR add-on's: one check here covers its actions.
  if (p.startsWith("hr.")) await requireAddon("hr");
  if (p.startsWith("crm.")) await requireAddon("crm");
  // A shop the provider has set to read-only or suspended may still look
  // but not change anything (assertShopWritable).
  if (!p.endsWith(".view")) await assertShopWritable();
  return u;
}

