import { randomBytes } from "node:crypto";
import { sql } from "./db";
import { tokenHash, userById, type SessionUser } from "./auth-core";
import { tooManyFailures, recordFailure } from "./login-throttle";

/**
 * The staff phone app's side of the server (2026-11-30): pairing a phone to
 * an employee, and knowing which phone (so which employee) a request is from.
 * A phone sends "Authorization: Bearer <key>"; only the key's hash is kept.
 */

export type Phone = {
  deviceId: string; co: string; companyName: string;
  emp: { id: string; code: string; full_name: string; branch_id: string; branch: string; clock_in: string; status: string;
    department: string | null; position: string | null; manager: string | null; user_id: string | null };
  /** The employee's login, if they have one: their decisions are made as it. */
  user: SessionUser | null;
};

/**
 * Who may call from a browser. The phone app is not a browser (no CORS), and
 * the web app is served by this site at /staff (same origin); only the app's
 * local preview (expo start --web, port 8081) calls from elsewhere, so other
 * sites get no CORS header at all and their pages cannot read the answers.
 */
export const CORS: Record<string, string> = {
  ...(process.env.NODE_ENV === "production" ? {} : {
    "Access-Control-Allow-Origin": "http://localhost:8081",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    Vary: "Origin",
  }),
  "Cache-Control": "no-store",
};
export const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });
export const refuse = (error: string, status = 400) => reply({ error }, status);

/** Codes avoid look-alike letters and digits (no 0/O, 1/I/L). */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newCode() {
  const b = randomBytes(8);
  const s = Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A one-time pairing code for an employee, ten minutes long. Earlier unused codes for them stop working. */
export async function issueCode(co: string, employeeId: string, by: string | null) {
  const code = newCode();
  await sql.begin(async (tx) => {
    await tx`update hr_pair_code set expires_at = now() where employee_id = ${employeeId} and used_at is null and expires_at > now()`;
    await tx`insert into hr_pair_code (code_hash, company_id, employee_id, created_by, expires_at)
             values (${tokenHash(normCode(code))}, ${co}, ${employeeId}, ${by}, now() + interval '10 minutes')`;
  });
  return code;
}

/**
 * Who a code is for, without using it: the shop and the employee, so the
 * phone can ask "Connect to MTK as Kyaw Zin?" before it connects. A wrong code
 * counts like a wrong pairing, so this cannot be used to guess codes either.
 */
export async function peek(code: string, ip: string | null) {
  if (await tooManyFailures(sql, "phone-pairing", ip)) throw new Error("Too many wrong codes. Wait a few minutes and scan a new one.");
  const [c] = await sql`
    select co.name as company, e.full_name as name from hr_pair_code p
      join employee e on e.id = p.employee_id join company co on co.id = p.company_id
     where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() and e.status = 'ACTIVE'`;
  if (!c) {
    await recordFailure(sql, "phone-pairing", ip);
    throw new Error("That code is wrong or has expired. Ask HR for a new one.");
  }
  return { company: c.company as string, name: c.name as string };
}

/**
 * Trades a code for a device key. Wrong codes count like failed sign-ins,
 * per address, so a code cannot be guessed in its ten minutes.
 */
export async function pair(code: string, name: string, platform: string | null, ip: string | null) {
  if (await tooManyFailures(sql, "phone-pairing", ip)) throw new Error("Too many wrong codes. Wait a few minutes and scan a new one.");
  const key = randomBytes(32).toString("base64url");
  const got = await sql.begin(async (tx) => {
    const [c] = await tx`
      select p.code_hash, p.company_id, p.employee_id, e.status from hr_pair_code p join employee e on e.id = p.employee_id
       where p.code_hash = ${tokenHash(normCode(code))} and p.used_at is null and p.expires_at > now() for update of p`;
    if (!c || c.status !== "ACTIVE") return null;
    const [d] = await tx`insert into hr_device (company_id, employee_id, name, key_hash, platform)
                         values (${c.company_id}, ${c.employee_id}, ${name.slice(0, 80) || "Phone"}, ${tokenHash(key)}, ${platform?.slice(0, 20) ?? null})
                         returning id`;
    await tx`update hr_pair_code set used_at = now(), device_id = ${d.id} where code_hash = ${c.code_hash}`;
    return d.id as string;
  });
  if (!got) {
    await recordFailure(sql, "phone-pairing", ip);
    throw new Error("That code is wrong or has expired. Ask HR for a new one.");
  }
  return key;
}

/** The phone a request is from, or null: unknown, revoked, or its employee no longer active. */
export async function phoneFrom(req: Request): Promise<Phone | null> {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const [d] = await sql`
    select d.id, d.company_id, c.name as company_name, d.last_seen_at < now() - interval '5 minutes' or d.last_seen_at is null as stale,
           e.id as emp_id, e.code, e.full_name, e.branch_id, l.name as branch, e.clock_in, e.status, e.department, e.position,
           mg.full_name as manager, e.user_id
      from hr_device d join employee e on e.id = d.employee_id join location l on l.id = e.branch_id
      join company c on c.id = d.company_id left join employee mg on mg.id = e.manager_id
     where d.key_hash = ${tokenHash(m[1])} and d.revoked_at is null`;
  if (!d || d.status !== "ACTIVE") return null;
  if (d.stale) await sql`update hr_device set last_seen_at = now() where id = ${d.id}`;
  return {
    deviceId: d.id, co: d.company_id, companyName: d.company_name,
    emp: { id: d.emp_id, code: d.code, full_name: d.full_name, branch_id: d.branch_id, branch: d.branch, clock_in: d.clock_in, status: d.status,
      department: d.department, position: d.position, manager: d.manager, user_id: d.user_id },
    user: await userById(d.user_id),
  };
}

/** An employee's phones, for their page. */
export async function devicesOf(employeeId: string) {
  return (await sql`select id, name, platform, created_at, last_seen_at from hr_device
                     where employee_id = ${employeeId} and revoked_at is null order by created_at desc`) as unknown as
    { id: string; name: string; platform: string | null; created_at: string; last_seen_at: string | null }[];
}
