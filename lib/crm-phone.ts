import { randomBytes } from "node:crypto";
import { sql } from "./db";
import { tokenHash } from "./auth-core";
import { tooManyFailures, recordFailure } from "./login-throttle";
import { newCode, normCode } from "./staff-api";

/**
 * Phones signed in to the follow-up space by QR (0254, 0255), the HR staff
 * app's pairing (lib/staff-api.ts) for a login rather than an employee: a
 * manager shows a ten-minute code; the phone trades it for its own key (only
 * the hash is kept) and a normal session. When that session ends, the key
 * opens a new one without a password, until a manager disconnects the phone.
 */

export const PHONE_COOKIE = "crm_phone";
export const PHONE_DAYS = 90;

export async function issueCrmCode(co: string, userId: string, by: string | null) {
  const code = newCode();
  await sql.begin(async (tx) => {
    await tx`update crm_pair_code set expires_at = now() where user_id = ${userId} and used_at is null and expires_at > now()`;
    await tx`insert into crm_pair_code (code_hash, company_id, user_id, created_by, expires_at)
             values (${tokenHash(normCode(code))}, ${co}, ${userId}, ${by}, now() + interval '10 minutes')`;
  });
  return code;
}

const WRONG = "That code is wrong or has expired. Ask your manager for a new one.";
const SLOW = "Too many wrong codes. Wait a few minutes and scan a new one.";

/** Who a code is for, without using it. A wrong code counts like a wrong sign-in. */
export async function peekCrmCode(code: string, ip: string | null) {
  if (await tooManyFailures(sql, "crm-pairing", ip)) throw new Error(SLOW);
  const [c] = await sql`
    select co.name as company, u.name from crm_pair_code p join app_user u on u.id = p.user_id join company co on co.id = p.company_id
     where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() and u.is_active`;
  if (!c) { await recordFailure(sql, "crm-pairing", ip); throw new Error(WRONG); }
  return { company: c.company as string, name: c.name as string };
}

/** Trades a code for a device key. Returns the key and whose login it is. */
export async function pairCrmPhone(code: string, name: string, ip: string | null) {
  if (await tooManyFailures(sql, "crm-pairing", ip)) throw new Error(SLOW);
  const key = randomBytes(32).toString("base64url");
  const got = await sql.begin(async (tx) => {
    const [c] = await tx`
      select p.code_hash, p.company_id, p.user_id, u.is_active from crm_pair_code p join app_user u on u.id = p.user_id
       where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() for update of p`;
    if (!c || !c.is_active) return null;
    const [d] = await tx`insert into crm_device (company_id, user_id, name, key_hash)
                         values (${c.company_id}, ${c.user_id}, ${name.slice(0, 80) || "Phone"}, ${tokenHash(key)}) returning id`;
    await tx`update crm_pair_code set used_at = now(), device_id = ${d.id} where code_hash = ${c.code_hash}`;
    return { deviceId: d.id as string, userId: c.user_id as string };
  });
  if (!got) { await recordFailure(sql, "crm-pairing", ip); throw new Error(WRONG); }
  return { key, ...got };
}

/** The phone behind a key, if it is still connected and its login still active. */
export async function phoneForKey(key: string | undefined) {
  if (!key || !/^[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  const [d] = await sql`select d.id, d.user_id from crm_device d join app_user u on u.id = d.user_id
                         where d.key_hash = ${tokenHash(key)} and d.revoked_at is null and u.is_active`;
  return d ? { deviceId: d.id as string, userId: d.user_id as string } : null;
}

export async function rememberSession(deviceId: string, sessionHash: string) {
  await sql`update crm_device set session_hash = ${sessionHash}, last_seen_at = now() where id = ${deviceId}`;
}

/** A person's connected phones, for the team page. */
export async function phonesOf(co: string) {
  return (await sql`select d.id, d.user_id, d.name, d.created_at, d.last_seen_at from crm_device d
                     where d.company_id = ${co} and d.revoked_at is null order by d.created_at desc`) as unknown as
    { id: string; user_id: string; name: string; created_at: string; last_seen_at: string | null }[];
}
