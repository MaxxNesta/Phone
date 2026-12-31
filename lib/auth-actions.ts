"use server";
import { SEATS, seatAllows, PLAN_ORDER, PLAN_NAME, planRank, packageSeatsAt, type Seat, type Plan } from "./plans";

import { str, personName } from "./input";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers, cookies } from "next/headers";
import { createHash, timingSafeEqual } from "node:crypto";
import { savedLocale } from "./locale";
import { LOCALE_COOKIE } from "@/i18n/config";
import { sql } from "./db";
import { tooManyFailures, recordFailure, clearFailures, logSignInProblem, deviceOf, LOGIN_LIMITS } from "./login-throttle";
import {
  createSession, endSession, hashPassword, requestFrom, verifyPassword, verifySignIn, needsRehash, MAX_PASSWORD, requirePermission,
  ROLES, ROLE_LABEL, ALL_BRANCH_ROLES, type Role,
} from "./auth";
import { SESSION_COOKIE, tokenHash, userChangeRefused } from "./auth-core";

type Result = { error: string } | { ok: string } | null;

const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

/**
 * Only a path on this site, so ?next= cannot send someone elsewhere. Resolved
 * the way a browser would: "/\evil.com" and "//evil.com" both leave the
 * origin and are refused, which a prefix check alone misses.
 */
const safeNext = (v: string) => {
  try {
    const u = new URL(v, "http://this.site");
    return u.origin === "http://this.site" && v.startsWith("/") ? u.pathname + u.search : "/";
  } catch {
    return "/";
  }
};

export async function signIn(_prev: Result, fd: FormData): Promise<Result> {
  const email = str(fd, "email").toLowerCase();
  const password = String(fd.get("password") ?? "");
  // The caller's address as Vercel's edge saw it: the first hop, which the
  // platform sets itself rather than passing on what the client sent.
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const device = deviceOf(h.get("user-agent"));
  // Refused before the password is checked, and the same for an email that
  // does not exist, so the limit says nothing about which accounts there are.
  if (await tooManyFailures(sql, email, ip)) {
    await logSignInProblem(sql, email, "LOCKED", ip, device);
    return { error: `Too many failed sign-ins. Wait ${LOGIN_LIMITS.windowMinutes} minutes and try again.` };
  }
  const [u] = await sql`
    select id, password_hash, is_active from app_user where lower(email) = ${email}`;
  // One message for every failure, so the form does not say which emails exist.
  // An unknown email still pays for one hash, so how long the answer takes
  // does not tell which emails exist either.
  // An over-long password is simply wrong: same cost, same message, counted as a failure.
  const tooLong = password.length > MAX_PASSWORD;
  const ok = verifySignIn(tooLong ? "" : password, u?.password_hash ?? null) && !!u && !tooLong;
  if (!u || !u.is_active || !ok) {
    await recordFailure(sql, email, ip);
    await logSignInProblem(sql, email, "FAILED", ip, device);
    return { error: "That email and password do not match an active account." };
  }
  await clearFailures(sql, email);
  // Upgrade at sign-in: the only moment the plain password is in hand, so an
  // old scrypt hash becomes argon2id now. Shows once as "Password changed" in
  // the audit trail. A failure here must not stop the sign-in.
  if (needsRehash(u.password_hash)) {
    try {
      await sql`update app_user set password_hash = ${hashPassword(password)} where id = ${u.id} and password_hash = ${u.password_hash}`;
    } catch { /* stays on the old hash; tried again next time */ }
  }
  await createSession(u.id);
  // Their language comes back with them.
  const locale = await savedLocale(u.id);
  if (locale) (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  // The welcome island (components/welcome-island.tsx) plays once on the first page after this.
  (await cookies()).set("mtk_welcome", "1", { path: "/", maxAge: 120, sameSite: "lax" });
  redirect(safeNext(str(fd, "next")));
}

export async function signOut() {
  await endSession();
  redirect("/login");
}

/**
 * The first administrator, on a database with a company and nobody who can
 * sign in. Refused the moment anyone can — after that, people are added by
 * an administrator from Settings → Users.
 *
 * Not open to whoever arrives first: it needs the one-time setup code set as
 * SETUP_TOKEN on the deployment, compared in constant time. With no
 * SETUP_TOKEN it is refused outright — the owner instead sets their password
 * in Settings → Users while sign-in is still off. The check and the insert
 * run under one lock, so two people racing cannot both become the first.
 */
export async function createFirstAdmin(_prev: Result, fd: FormData): Promise<Result> {
  const expected = process.env.SETUP_TOKEN ?? "";
  const given = String(fd.get("setup_code") ?? "");
  const digest = (v: string) => createHash("sha256").update(v).digest();
  if (!expected || !timingSafeEqual(digest(expected), digest(given))) {
    return { error: expected
      ? "That setup code is not right."
      : "The first account cannot be created here on this deployment. Set your password in Settings → Users while sign-in is off." };
  }
  const who = personName(fd.get("name"));
  if ("error" in who) return { error: who.error };
  const name = who.name;
  const email = str(fd, "email").toLowerCase();
  if (!email.includes("@")) return { error: "Enter an email address." };
  let hash: string;
  try { hash = hashPassword(String(fd.get("password") ?? "")); }
  catch (e) { return { error: (e as Error).message }; }

  const made: { id: string } | { error: string } = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('first-admin'))`;
    const [co] = await tx`select id from company order by created_at limit 1`;
    if (!co) return { error: "Set up the company first." };
    const [any] = await tx`select 1 as yes from app_user where password_hash is not null limit 1`;
    if (any) return { error: "An administrator already exists. Sign in instead." };
    // The first account is the company's owner (0280), in place of the sign-in-off stand-in.
    await tx`update app_user set is_owner = false where company_id = ${co.id} and is_owner`;
    const [u] = await tx`
      insert into app_user (company_id, name, initials, email, password_hash, role, is_owner)
      values (${co.id}, ${name}, ${initialsOf(name)}, ${email}, ${hash}, 'ADMIN', true)
      on conflict (company_id, name) do update
        set email = excluded.email, password_hash = excluded.password_hash, role = 'ADMIN', is_active = true,
            branch_id = null, is_owner = true
      returning id`;
    return { id: u.id as string };
  });
  if ("error" in made) return { error: made.error };
  await createSession(made.id);
  redirect("/");
}

export async function saveUser(_prev: Result, fd: FormData): Promise<Result> {
  const admin = await requirePermission("users.manage");
  const id = str(fd, "id");
  let name = str(fd, "name");
  const email = str(fd, "email").toLowerCase();
  const role = str(fd, "role") as Role;
  const password = String(fd.get("password") ?? "");
  const active = fd.get("is_active") !== null;
  let branchId = str(fd, "branch_id") || null;
  const seat = (str(fd, "seat") || "package") as Seat;
  const level = seat === "package" ? (str(fd, "seat_plan") || null) : null;
  if (level && !PLAN_ORDER.includes(level as Plan)) return { error: "Choose a package level." };
  if (!SEATS.some((s) => s.key === seat)) return { error: "Choose a seat." };
  if (!seatAllows(seat, role)) {
    const s = SEATS.find((x) => x.key === seat)!;
    return { error: `A ${s.name.toLowerCase()} can only be ${s.roles!.map((r) => ROLE_LABEL[r as Role]).join(" or ")}. Move this person to a package seat, or buy the module for this role.` };
  }

  const who = personName(name);
  if ("error" in who) return { error: who.error };
  name = who.name;
  if (!email.includes("@")) return { error: "Enter an email address." };
  if (!ROLES.includes(role)) return { error: "Choose a role." };
  if (id === admin.id && (role !== "ADMIN" || !active)) {
    return { error: "You cannot remove your own administrator access." };
  }
  // A person works at one branch. Only an administrator or a manager may be
  // left without one, which means every branch.
  const branches = await sql`
    select id from location where company_id = ${admin.companyId} and parent_id is null and is_active`;
  if (branchId && !branches.some((b) => b.id === branchId)) return { error: "Choose one of the company's branches." };
  if (!branchId && !ALL_BRANCH_ROLES.includes(role) && branches.length > 1) {
    return { error: "Choose the branch this person works at. Only an administrator or a manager can work across all branches." };
  }
  // With one branch, an administrator or a manager works company-wide: the form sends the branch anyway.
  if (branches.length <= 1 && ALL_BRANCH_ROLES.includes(role)) branchId = null;
  const [was] = id ? await sql`
    select role, is_owner, branch_id, sees_all_branches, password_hash is not null as has_password from app_user
     where id = ${id} and company_id = ${admin.companyId}` : [];
  if (id && !was) return { error: "That account no longer exists." };
  // Edit gives a first password only: changing one has its own checks in setUserPassword.
  if (password && was?.has_password) return { error: "Use Change password for that." };
  const refused = userChangeRefused(admin, was ? { id, role: was.role, isOwner: was.is_owner, branchId: was.branch_id ?? null } : null, { role, branchId });
  if (refused) return { error: refused };
  // Seeing every branch is a company admin's to grant; a branch admin's form keeps what was there.
  const seesAll = admin.branchId ? Boolean(was?.sees_all_branches) : fd.get("sees_all_branches") !== null;

  // Seats: the package's included user plus those bought. Only adding a
  // person, or reactivating one, needs a free seat; editing never does.
  const [room] = await sql`
    select c.plan, c.package_seats, c.module_seats,
           (select is_active from app_user u where u.id = ${id || null}::uuid) as was_active,
           (select seat from app_user u where u.id = ${id || null}::uuid) as was_seat,
           (select coalesce(seat_plan, c.plan) from app_user u where u.id = ${id || null}::uuid) as was_level
      from company c where c.id = ${admin.companyId}`;
  const companyPlan = room.plan as Plan;
  const myLevel = (level ?? companyPlan) as Plan;
  // A seat's level never rises above the company's package.
  if (seat === "package" && planRank(myLevel) > planRank(companyPlan)) {
    return { error: `The company is on ${PLAN_NAME[companyPlan]}. Upgrade the company to ${PLAN_NAME[myLevel]} first, then add ${PLAN_NAME[myLevel]} seats.` };
  }
  const [{ others }] = await sql`
    select count(*)::int as others from app_user u
     where u.company_id = ${admin.companyId} and u.is_active and u.seat = ${seat} and u.password_hash is not null
       and (${seat} <> 'package' or coalesce(u.seat_plan, ${companyPlan}) = ${myLevel})
       and (${id || null}::uuid is null or u.id <> ${id || null}::uuid)`;
  // A seat is needed by someone new, someone reactivated, or someone moved to another seat or level.
  const needsSeat = active && (!id || room?.was_active === false || room?.was_seat !== seat
    || (seat === "package" && room?.was_level !== myLevel));
  if (needsSeat) {
    const limit = seat === "package" ? packageSeatsAt(myLevel, companyPlan, room.package_seats)
      : Number((room.module_seats as Record<string, number> | null)?.[seat] ?? 0);
    if (others + 1 > limit) {
      const s = SEATS.find((x) => x.key === seat)!;
      const what = seat === "package" ? `${PLAN_NAME[myLevel]} package seat` : s.name.toLowerCase();
      return { error: limit === 0
        ? (seat === "package" ? `No ${what}s are bought. Add one in Settings → Package, or choose another level.`
            : `No ${what}s are bought. Buy the ${s.name.replace(" seat", "")} module, or use a package seat.`)
        : `All ${limit} ${what}${limit === 1 ? "" : "s"} are in use. Add a seat, or deactivate someone first.` };
    }
  }

  try {
    const hash = password ? hashPassword(password) : null;
    if (id) {
      await sql`
        update app_user set name = ${name}, initials = ${initialsOf(name)}, email = ${email},
               role = ${role}, is_active = ${active}, seat = ${seat}, seat_plan = ${level === companyPlan ? null : level}, branch_id = ${branchId}, sees_all_branches = ${seesAll},
               password_hash = coalesce(${hash}, password_hash)
         where id = ${id} and company_id = ${admin.companyId}`;
      // A deactivated account or a changed password ends its sessions now.
      if (!active || hash) await sql`
        with gone as (delete from user_session where user_id = ${id} returning sign_in_id)
        update user_sign_in l set signed_out_at = now(), ended_by = 'REVOKED'
          from gone g where l.id = g.sign_in_id and l.signed_out_at is null`;
    } else {
      if (!hash) return { error: "A new account needs a password." };
      await sql`
        insert into app_user (company_id, name, initials, email, password_hash, role, is_active, branch_id, sees_all_branches, seat, seat_plan)
        values (${admin.companyId}, ${name}, ${initialsOf(name)}, ${email}, ${hash}, ${role}, ${active}, ${branchId}, ${seesAll}, ${seat}, ${level === companyPlan ? null : level})`;
    }
  } catch (e) {
    const msg = (e as Error).message;
    return { error: /unique|duplicate/i.test(msg) ? "Another account already uses that name or email." : msg };
  }
  revalidatePath("/settings/users");
  return { ok: id ? "Account updated" : "Account created" };
}

/**
 * A new password for someone who already has one. Their other sessions end now;
 * the window that asked stays, so an administrator changing their own is not
 * thrown out. Failed tries are forgotten too: whoever forgot the password has
 * usually just locked themselves out, and the new one would be refused as well.
 * One's own needs the current one too, so a screen left open cannot be taken over.
 */
export async function setUserPassword(_prev: Result, fd: FormData): Promise<Result> {
  const admin = await requirePermission("users.manage");
  const id = str(fd, "id");
  const [was] = await sql`
    select name, lower(email) as email, role, is_owner, branch_id, password_hash from app_user
     where id = ${id} and company_id = ${admin.companyId} and password_hash is not null`;
  if (!was) return { error: "This person has no password yet. Give them their first one under Edit." };
  const refused = userChangeRefused(admin,
    { id, role: was.role, isOwner: was.is_owner, branchId: was.branch_id ?? null }, { role: was.role, branchId: was.branch_id ?? null });
  if (refused) return { error: refused };
  let hash: string;
  try { hash = hashPassword(String(fd.get("password") ?? "")); }
  catch (e) { return { error: (e as Error).message }; }
  if (id === admin.id) {
    const { ip } = await requestFrom();
    // Counted by account, not email: an administrator can change their own email and start the count again.
    const tries = `user:${id}`;
    if (await tooManyFailures(sql, tries, ip)) return { error: `Too many wrong passwords. Wait ${LOGIN_LIMITS.windowMinutes} minutes and try again.` };
    const current = String(fd.get("current") ?? "");
    if (current.length > MAX_PASSWORD || !verifyPassword(current, was.password_hash)) {
      await recordFailure(sql, tries, ip);
      return { error: "Your current password is not right." };
    }
  }
  const here = tokenHash((await cookies()).get(SESSION_COOKIE)?.value ?? "");
  await sql.begin(async (tx) => {
    await tx`update app_user set password_hash = ${hash} where id = ${id} and company_id = ${admin.companyId}`;
    await tx`
      with gone as (delete from user_session where user_id = ${id} and token_hash <> ${here} returning sign_in_id)
      update user_sign_in l set signed_out_at = now(), ended_by = 'REVOKED'
        from gone g where l.id = g.sign_in_id and l.signed_out_at is null`;
    // Phones paired by QR (0254) open new sessions with their own key, no password asked.
    await tx`update crm_device set revoked_at = now() where user_id = ${id} and revoked_at is null`;
    await tx`update crm_pair_code set expires_at = now() where user_id = ${id} and used_at is null and expires_at > now()`;
    await tx`delete from login_failure where email in (${was.email}, ${`user:${id}`})`;
  });
  revalidatePath("/settings/users");
  return { ok: `Password changed for ${was.name}` };
}

/**
 * The owner hands the company to another administrator who works across every
 * branch and can sign in. Both rows change in one transaction, so there is
 * never a moment with no owner or two.
 *
 * mode "stay": the old owner stays an administrator; the new one must already
 * be active, in a seat of their own. mode "leave": the old owner steps down
 * and the new one takes over their seat, so a one-seat package can hand over
 * to someone added with sign-in off. Stepping down ends the old owner's sessions.
 */
export async function handOverOwnership(fd: FormData): Promise<void> {
  const owner = await requirePermission("users.manage");
  const to = str(fd, "id");
  const leave = str(fd, "mode") === "leave";
  let toast = "Only the owner can hand over the company.";
  let done = false;
  if (owner.isOwner && to && to !== owner.id) {
    toast = await sql.begin(async (tx) => {
      const [u] = await tx`
        select id, is_active from app_user
         where id = ${to} and company_id = ${owner.companyId} and role = 'ADMIN'
           and branch_id is null and password_hash is not null
         for update`;
      if (!u || (!leave && !u.is_active)) {
        return leave ? "The new owner must be an administrator for every branch with a password."
          : "The new owner must be an active administrator for every branch who can sign in.";
      }
      const [me] = await tx`
        update app_user set is_owner = false, is_active = ${!leave}
         where id = ${owner.id} and company_id = ${owner.companyId} and is_owner
        returning seat, seat_plan`;
      if (!me) return "Only the owner can hand over the company.";
      if (leave) {
        await tx`update app_user set is_owner = true, is_active = true, seat = ${me.seat}, seat_plan = ${me.seat_plan} where id = ${to}`;
        await tx`
          with gone as (delete from user_session where user_id = ${owner.id} returning sign_in_id)
          update user_sign_in l set signed_out_at = now(), ended_by = 'REVOKED'
            from gone g where l.id = g.sign_in_id and l.signed_out_at is null`;
      } else {
        await tx`update app_user set is_owner = true where id = ${to}`;
      }
      done = true;
      return "Ownership handed over";
    });
  }
  revalidatePath("/settings/users");
  if (done && leave) redirect("/login");
  redirect(`/settings/users?u=${encodeURIComponent(to)}&toast=${encodeURIComponent(toast)}`);
}
