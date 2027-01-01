// Set a company's package, add-on modules and seats — for testing only.
//
// The app shows these read-only; customers never change them. This is how the
// developer moves DEV between packages to test each one. It refuses any
// database but DEV unless --force is given (and pilot/production should be
// changed only when a customer has actually bought something).
//
//   npx tsx --env-file=.env scripts/set-package.mjs --show
//   npx tsx --env-file=.env scripts/set-package.mjs --plan STANDARD
//   npx tsx --env-file=.env scripts/set-package.mjs --addons hr,equity,fixed_assets
//   npx tsx --env-file=.env scripts/set-package.mjs --seats ENTERPRISE=0,BUSINESS=2,STARTER=0 --module-seats sales=1,purchases=0,inventory=0
//   npx tsx --env-file=.env scripts/set-package.mjs --features serial=off,repairs=on     (serial=default clears one)
//
//   npx tsx --env-file=.env scripts/set-package.mjs --role cashier1=ACCOUNTANT     (a shop cannot change a role itself; =ACCOUNTANT:package moves the seat too)
//
//   npx tsx --env-file=.env scripts/set-package.mjs --add "Aye Aye" --login cashier1 --as CASHIER --branch NTW
//     New account; prints a first password. --login is a plain name or an email. Also: --seat sales|purchases|inventory|accounting (else a package seat),
//     --level ESSENTIAL|STANDARD|ADVANCED, --sees-all. A shop cannot add anyone itself. ADMIN and MANAGER need no --branch.
//
// Features: serial (IMEI) | orders | consignment | units (packs) | repairs | wht | hundi. Only here: no shop can set one itself.
//
// Packages: ESSENTIAL | STANDARD | ADVANCED (stored as STARTER | BUSINESS | ENTERPRISE).
import { randomInt } from "node:crypto";
import postgres from "postgres";
import { hashPassword, noSeatFree } from "../lib/auth-core.ts";
import { initialsOf, personName, signInName } from "../lib/input.ts";
import { unitPacksOn } from "../lib/features.ts";
import { PLAN_NAME, planRank, seatAllows } from "../lib/plans.ts";
import { ROLES } from "../lib/roles.ts";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set"); process.exit(2); }
if (!url.includes("ep-winter-leaf") && !args.includes("--force")) {
  console.error("Refused: this is not the DEV database. Pass --force only for a real purchase.");
  process.exit(2);
}
const PLAN = { ESSENTIAL: "STARTER", STANDARD: "BUSINESS", ADVANCED: "ENTERPRISE", STARTER: "STARTER", BUSINESS: "BUSINESS", ENTERPRISE: "ENTERPRISE" };
const ADDONS = ["landed_cost", "fixed_assets", "hr", "equity", "logistics"];
const CORE = ["sales", "purchases", "inventory", "accounting"];
const pairs = (s) => Object.fromEntries((s ?? "").split(",").filter(Boolean).map((p) => p.split("=")).map(([k, v]) => [k.trim(), Number(v)]));

const sql = postgres(url, { max: 1, prepare: false });
try {
  const [c] = await sql`select id, plan, retail_mode from company order by created_at limit 1`;
  if (!c) throw new Error("No company");
  const plan = opt("plan") ? PLAN[opt("plan").toUpperCase()] : undefined;
  if (opt("plan") && !plan) throw new Error("Package must be ESSENTIAL, STANDARD or ADVANCED");
  if (plan) await sql`update company set plan = ${plan} where id = ${c.id}`;
  if (opt("addons") !== undefined) {
    const picked = opt("addons").split(",").map((s) => s.trim()).filter(Boolean);
    const bad = picked.filter((m) => !ADDONS.includes(m));
    if (bad.length) throw new Error(`Not add-ons: ${bad.join(", ")} (add-ons are ${ADDONS.join(", ")})`);
    await sql`update company set modules = ${[...CORE, ...picked]} where id = ${c.id}`;
  }
  if (opt("seats")) {
    const s = pairs(opt("seats"));
    for (const k of Object.keys(s)) if (!["STARTER", "BUSINESS", "ENTERPRISE"].includes(PLAN[k.toUpperCase()])) throw new Error(`Not a level: ${k}`);
    const norm = Object.fromEntries(Object.entries(s).map(([k, v]) => [PLAN[k.toUpperCase()], v]));
    await sql`update company set package_seats = ${sql.json(norm)} where id = ${c.id}`;
  }
  if (opt("module-seats")) {
    await sql`update company set module_seats = ${sql.json(pairs(opt("module-seats")))} where id = ${c.id}`;
  }
  if (opt("features")) {
    // Company feature switches (0200). on / off sets one; default removes it,
    // so the app's built-in default applies again.
    const KEY = { serial: "serial_tracking", orders: "orders_deliveries", consignment: "consignment", units: "unit_packs", repairs: "repairs", wht: "wht", hundi: "hundi" };
    const [cur] = await sql`select features from company where id = ${c.id}`;
    const next = { ...(cur.features ?? {}) };
    for (const [k, v] of Object.entries(Object.fromEntries((opt("features") ?? "").split(",").filter(Boolean).map((p) => p.split("=").map((x) => x.trim()))))) {
      if (!KEY[k] || !["on", "off", "default"].includes(v)) throw new Error(`Feature must be ${Object.keys(KEY).join("|")} = on|off|default (got ${k}=${v})`);
      if (v === "default") delete next[KEY[k]]; else next[KEY[k]] = v === "on";
    }
    // Off hides every pack (0307) and keeps it for when units are on again.
    if (unitPacksOn({ ...c, ...cur }) && !unitPacksOn({ ...c, features: next })) {
      const [used] = await sql`select count(distinct i.id)::int as n from item_uom iu join item i on i.id = iu.item_id where iu.company_id = ${c.id} and i.is_active`;
      if (used.n) console.log(`${used.n} product(s) have packs: hidden while units are off, back when units are on.`);
    }
    await sql`update company set features = ${sql.json(next)} where id = ${c.id}`;
  }
  if (opt("role")) {
    const [email, to = ""] = opt("role").split("=").map((s) => s.trim());
    const [role, toSeat] = to.split(":");
    if (!ROLES.includes(role)) throw new Error(`Role must be ${ROLES.join(", ")}`);
    const [u] = await sql`select id, name, role, seat, branch_id from app_user where company_id = ${c.id} and lower(email) = ${email.toLowerCase()}`;
    if (!u) throw new Error(`Nobody signs in with ${email}`);
    const seat = toSeat ?? u.seat;
    if (!seatAllows(seat, role)) throw new Error(`A ${seat} seat cannot be ${role}. Name the seat too: ${email}=${role}:package`);
    if (!u.branch_id && !["ADMIN", "MANAGER"].includes(role)) throw new Error(`${u.name} works across all branches. Choose their branch first (Settings > Users > Edit).`);
    await sql`update app_user set role = ${role}, seat = ${seat}, seat_plan = case when seat = ${seat} then seat_plan end where id = ${u.id}`;
    console.log(`${u.name}: ${u.role} (${u.seat}) -> ${role} (${seat})`);
  }
  if (opt("add")) {
    const who = personName(opt("add")), to = signInName(opt("login") ?? opt("email")), role = opt("as"), seat = opt("seat") ?? "package";
    if (who.error) throw new Error(who.error);
    if (to.error) throw new Error(`--login: ${to.error}`);
    const email = to.login;
    if (!ROLES.includes(role)) throw new Error(`Say the role: --as ${ROLES.join("|")}`);
    if (!seatAllows(seat, role)) throw new Error(`The ${seat} seat cannot hold ${role}`);
    const level = opt("level") ? PLAN[opt("level").toUpperCase()] : null;
    if (opt("level") && !level) throw new Error("Level must be ESSENTIAL, STANDARD or ADVANCED");
    const now = plan ?? c.plan;
    if (level && planRank(level) > planRank(now)) throw new Error(`The company is on ${PLAN_NAME[now]}; a seat cannot be above it`);
    const places = await sql`select id, code, name from location where company_id = ${c.id} and parent_id is null and is_active order by code`;
    const across = ["ADMIN", "MANAGER"].includes(role);
    const branch = opt("branch") ? places.find((b) => b.code.toLowerCase() === opt("branch").toLowerCase()) : across ? null : places.length === 1 ? places[0] : undefined;
    if (branch === undefined) throw new Error(`Say the branch: --branch ${places.map((b) => b.code).join("|")}`);
    const full = await noSeatFree(sql, c.id, seat, level);
    if (full) throw new Error(`${full} Add one with --seats or --module-seats first.`);
    // Nothing that reads alike (0/o, 1/l): it is told to the person and typed by hand.
    const letters = "abcdefghjkmnpqrstuvwxyz23456789";
    const password = Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join("").replace(/(.{4})(?=.)/g, "$1-");
    await sql`
      insert into app_user (company_id, name, initials, email, password_hash, role, branch_id, sees_all_branches, seat, seat_plan)
      values (${c.id}, ${who.name}, ${initialsOf(who.name)}, ${email}, ${hashPassword(password)}, ${role}, ${branch?.id ?? null}, ${args.includes("--sees-all")}, ${seat}, ${level === now ? null : level})`
      .catch((e) => { throw new Error(/unique|duplicate/i.test(e.message) ? "Another account already uses that name or sign-in name." : e.message); });
    console.log(`Added ${who.name} (${role}, ${branch?.name ?? "all branches"}). Sign-in name: ${email}  First password: ${password}`);
  }
  const [now] = await sql`select plan, modules, package_seats, module_seats, features,
    (select count(*)::int from app_user u where u.company_id = c.id and u.is_active and u.password_hash is not null) as signing_in
    from company c where id = ${c.id}`;
  console.log(now);
} catch (e) {
  console.error(e.message); process.exitCode = 1;
} finally {
  await sql.end();
}
