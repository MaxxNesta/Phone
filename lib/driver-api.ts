import { randomBytes } from "node:crypto";
import { sql } from "./db";
import { tokenHash } from "./auth-core";
import { tooManyFailures, recordFailure } from "./login-throttle";
import { newCode, normCode } from "./staff-api";

/**
 * The driver phone's side of the server (2026-12-01). The same pairing as the
 * staff app (lib/staff-api.ts, proven there): a ten-minute one-time code shown
 * as a QR, traded for a key whose hash alone is kept; the phone then sends
 * "Authorization: Bearer <key>" and acts as its driver only. Its own tables
 * (0247), because a driver need not be an employee in HR.
 */

export { CORS, reply, refuse } from "./staff-api";

export type DriverPhone = { deviceId: string; co: string; companyName: string; driver: { id: string; code: string; name: string; phone: string | null } };

/** A one-time code for a driver, ten minutes long; earlier unused codes stop working. */
export async function issueDriverCode(co: string, driverId: string, by: string | null) {
  const code = newCode();
  await sql.begin(async (tx) => {
    await tx`update driver_pair_code set expires_at = now() where driver_id = ${driverId} and used_at is null and expires_at > now()`;
    await tx`insert into driver_pair_code (code_hash, company_id, driver_id, created_by, expires_at)
             values (${tokenHash(normCode(code))}, ${co}, ${driverId}, ${by}, now() + interval '10 minutes')`;
  });
  return code;
}

const WRONG = "That code is wrong or has expired. Ask the office for a new one.";

/** Who a code is for, without using it. A wrong code counts like a wrong pairing. */
export async function peekDriver(code: string, ip: string | null) {
  if (await tooManyFailures(sql, "phone-pairing", ip)) throw new Error("Too many wrong codes. Wait a few minutes and scan a new one.");
  const [c] = await sql`
    select co.name as company, d.name from driver_pair_code p
      join driver d on d.id = p.driver_id join company co on co.id = p.company_id
     where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() and d.is_active`;
  if (!c) { await recordFailure(sql, "phone-pairing", ip); throw new Error(WRONG); }
  return { company: c.company as string, name: c.name as string };
}

/** Trades a code for a device key. */
export async function pairDriver(code: string, name: string, platform: string | null, ip: string | null) {
  if (await tooManyFailures(sql, "phone-pairing", ip)) throw new Error("Too many wrong codes. Wait a few minutes and scan a new one.");
  const key = randomBytes(32).toString("base64url");
  const got = await sql.begin(async (tx) => {
    const [c] = await tx`
      select p.code_hash, p.company_id, p.driver_id, d.is_active from driver_pair_code p join driver d on d.id = p.driver_id
       where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() for update of p`;
    if (!c || !c.is_active) return null;
    const [d] = await tx`insert into driver_device (company_id, driver_id, name, key_hash, platform)
                         values (${c.company_id}, ${c.driver_id}, ${name.slice(0, 80) || "Phone"}, ${tokenHash(key)}, ${platform?.slice(0, 20) ?? null})
                         returning id`;
    await tx`update driver_pair_code set used_at = now(), device_id = ${d.id} where code_hash = ${c.code_hash}`;
    return d.id as string;
  });
  if (!got) { await recordFailure(sql, "phone-pairing", ip); throw new Error(WRONG); }
  return key;
}

/** The driver phone a request is from, or null: unknown, disconnected, or the driver no longer active. */
export async function driverPhoneFrom(req: Request): Promise<DriverPhone | null> {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const [d] = await sql`
    select v.id, v.company_id, c.name as company_name, v.last_seen_at < now() - interval '5 minutes' or v.last_seen_at is null as stale,
           r.id as driver_id, r.code, r.name, r.phone, r.is_active
      from driver_device v join driver r on r.id = v.driver_id join company c on c.id = v.company_id
     where v.key_hash = ${tokenHash(m[1])} and v.revoked_at is null`;
  if (!d || !d.is_active) return null;
  if (d.stale) await sql`update driver_device set last_seen_at = now() where id = ${d.id}`;
  return { deviceId: d.id, co: d.company_id, companyName: d.company_name, driver: { id: d.driver_id, code: d.code, name: d.name, phone: d.phone } };
}

/** A driver's connected phones, for the Drivers page. */
export async function driverDevicesOf(driverId: string) {
  return (await sql`select id, name, platform, created_at, last_seen_at from driver_device
                     where driver_id = ${driverId} and revoked_at is null order by created_at desc`) as unknown as
    { id: string; name: string; platform: string | null; created_at: string; last_seen_at: string | null }[];
}
