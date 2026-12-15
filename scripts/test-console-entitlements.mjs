// The console's shop function (0217, brought up to today's packages in 0281).
//
//   ./node_modules/.bin/tsx scripts/test-console-entitlements.mjs
//
// What the console may sell and switch, what it is refused, that a retried
// change applies once, and that the console's login (console_agent) reaches
// the three functions and no table. Every check runs in a transaction that is
// rolled back, so the shop is left exactly as it was.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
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

let bad = 0;
const check = (label, ok, detail = "") => {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};
/** Runs body in a transaction that is always rolled back; returns its value or the error message. */
async function trial(body) {
  let out;
  try { await sql.begin(async (tx) => { out = await body(tx); throw new Error("ROLLBACK"); }); }
  catch (e) { if (e.message !== "ROLLBACK") return { error: e.message }; }
  return { value: out };
}
const apply = (tx, change, key = randomUUID()) =>
  tx`select fn_apply_entitlement(${key}::uuid, ${tx.json(change)}, 'test', 'test') as r`.then(([x]) => x.r);
const refused = async (label, change, plan = null) => {
  const r = await trial(async (tx) => { if (plan) await apply(tx, { plan }); return apply(tx, change); });
  check(label, Boolean(r.error), r.error?.slice(0, 70) ?? "applied");
};

try {
  console.log("\n  What the console may set\n");
  let r = await trial(async (tx) => apply(tx, { plan: "BUSINESS", addons: ["hr", "crm", "product_photos", "ai_assistant", "management"] }));
  check("Standard with every add-on", r.value?.applied === true, r.error ?? "");
  check("  the shop's modules are the core plus those add-ons",
    ["sales", "purchases", "inventory", "accounting", "hr", "crm", "product_photos", "ai_assistant", "management"]
      .every((m) => r.value?.state?.modules?.includes(m)), JSON.stringify(r.value?.state?.modules));
  r = await trial(async (tx) => apply(tx, { features: { consignment: true, orders_deliveries: false, serial_tracking: null } }));
  check("switches: consignment on, orders off, IMEI back to the default", r.value?.state?.features?.consignment === true
    && r.value?.state?.features?.orders_deliveries === false && !("serial_tracking" in (r.value?.state?.features ?? {})), r.error ?? "");
  r = await trial(async (tx) => apply(tx, { features: { spare_parts: null } }));
  check("an old switch can be cleared", r.value?.applied === true, r.error ?? "");
  r = await trial(async (tx) => apply(tx, { features: { hr_only: true } }));
  check("HR only", r.value?.state?.features?.hr_only === true, r.error ?? "");
  r = await trial(async (tx) => apply(tx, { access_status: "read_only", access_until: "2027-01-31" }));
  check("read-only until a date", r.value?.state?.access_status === "read_only" && r.value?.state?.access_until === "2027-01-31", r.error ?? "");

  console.log("\n  What it is refused\n");
  await refused("landed cost is not sold alone", { addons: ["landed_cost"] });
  await refused("fixed assets are not sold alone", { addons: ["fixed_assets"] });
  await refused("equity and logistics are not sold alone", { addons: ["equity", "logistics"] });
  await refused("Essential cannot have management reports", { addons: ["management"] }, "STARTER");
  await refused("spare parts is no longer a switch", { features: { spare_parts: true } });
  await refused("unit packs is the shop's own switch", { features: { unit_packs: true } });
  await refused("HR only and CRM only together", { features: { hr_only: true, crm_only: true } });
  await refused("an unknown package", { plan: "GOLD" });

  console.log("\n  Once only\n");
  r = await trial(async (tx) => {
    const key = randomUUID();
    const first = await apply(tx, { addons: ["hr"] }, key);
    const again = await apply(tx, { addons: ["crm"] }, key);
    return { first, again };
  });
  check("the same change twice applies once", r.value?.first?.applied === true && r.value?.again?.already === true
    && !r.value?.again?.state?.modules?.includes("crm"), r.error ?? "");

  console.log("\n  The console's login\n");
  // Asked of Postgres directly: the test's own login need not be able to become console_agent.
  const [p] = await sql`
    select has_function_privilege('console_agent', 'fn_console_state()', 'execute') as state,
           has_function_privilege('console_agent', 'fn_console_usage()', 'execute') as usage,
           has_function_privilege('console_agent', 'fn_apply_entitlement(uuid, jsonb, text, text)', 'execute') as apply,
           has_table_privilege('console_agent', 'company', 'select') as company,
           has_table_privilege('console_agent', 'document', 'select') as document,
           has_table_privilege('console_agent', 'app_user', 'select') as users`;
  check("console_agent may call the three functions", p.state && p.usage && p.apply, JSON.stringify(p));
  check("console_agent cannot read the company, documents or users", !p.company && !p.document && !p.users);
  const [{ s: st }] = await sql`select fn_console_state() as s`;
  check("the state says the shop's migration", /^\d{4}_/.test(st.migration ?? ""), st.migration ?? "");
} finally {
  await sql.end();
}

console.log(bad ? `\n  ${bad} failed\n` : "\n  All passed\n");
process.exit(bad ? 1 : 0);
