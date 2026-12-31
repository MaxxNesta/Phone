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
//   npx tsx --env-file=.env scripts/set-package.mjs --role someone@shop.com=ACCOUNTANT     (a shop cannot change a role itself)
//
// Features: serial (IMEI) | orders | consignment | units (packs) | repairs | wht | hundi. Only here: no shop can set one itself.
//
// Packages: ESSENTIAL | STANDARD | ADVANCED (stored as STARTER | BUSINESS | ENTERPRISE).
import postgres from "postgres";
import { unitPacksOn } from "../lib/features.ts";
import { seatAllows } from "../lib/plans.ts";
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
    // Lines of a product that still has packs would go on offering them.
    if (unitPacksOn({ ...c, ...cur }) && !unitPacksOn({ ...c, features: next })) {
      const [used] = await sql`select count(distinct i.id)::int as n from item_uom iu join item i on i.id = iu.item_id where iu.company_id = ${c.id} and i.is_active`;
      if (used.n) throw new Error(`${used.n} product(s) still have packs. Remove their packs first, or leave units on.`);
    }
    await sql`update company set features = ${sql.json(next)} where id = ${c.id}`;
  }
  if (opt("role")) {
    const [email, role] = opt("role").split("=").map((s) => s.trim());
    if (!ROLES.includes(role)) throw new Error(`Role must be ${ROLES.join(", ")}`);
    const [u] = await sql`select id, name, role, seat, branch_id from app_user where company_id = ${c.id} and lower(email) = ${email.toLowerCase()}`;
    if (!u) throw new Error(`Nobody signs in with ${email}`);
    if (!seatAllows(u.seat, role)) throw new Error(`${u.name} holds a ${u.seat} seat, which cannot be ${role}. Move them to a package seat first (Settings > Users > Edit).`);
    if (!u.branch_id && !["ADMIN", "MANAGER"].includes(role)) throw new Error(`${u.name} works across all branches. Choose their branch first (Settings > Users > Edit).`);
    await sql`update app_user set role = ${role} where id = ${u.id}`;
    console.log(`${u.name}: ${u.role} -> ${role}`);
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
