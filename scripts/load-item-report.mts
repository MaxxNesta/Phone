// Load the old system's item list (Code, Description, Class, Category, Unit, Sale Price…) as
// products, one Class at a time, through the same steps as Products → Import: readItemReport,
// planWithNewGroups (new categories and sub categories), addMasterData, planImport, importItems.
//
//   DATABASE_URL=… npx tsx scripts/load-item-report.mts <sheet.tsv> [--track Phone=IMEI,…] [--add Phone=IMEI,…]
//     [--skip "Q0011 .",…] [--only Class] [--commit]
//
// --add: categories to add as new although a name already here is close ("Phone" ~ "iPhone"), as
// choosing "add as new" on the page does. --skip: Stock IDs left out (a stray copy of another row).
//
// The sheet is tab-separated text with the heading row first (copy the sheet, or export it).
// Without --commit nothing is written: each class's rows, new groups, problems and warnings are listed.
// A product already there (same code or barcode) is left as it is, as the page does.
import { readFileSync } from "node:fs";
import { sql } from "../lib/db";
import { getImportMasterData } from "../lib/queries";
import { readItemReport, planImport, PASTE_MAX, type MasterData } from "../lib/import-items";
import { planWithNewGroups, addMasterData, readTracking } from "../lib/item-import-groups";
import { importItems } from "../lib/posting";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const commit = args.includes("--commit");
if (!file) { console.error("usage: load-item-report.mts <sheet.tsv> [--track Phone=IMEI] [--add Phone=IMEI] [--skip CODE] [--only Class] [--commit]"); process.exit(2); }
const tracking = readTracking(Object.fromEntries((flag("--track") ?? "").split(",").filter(Boolean).map((p) => p.split("="))));

const skip = new Set((flag("--skip") ?? "").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean));
const read0 = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split("\t"));
const head = read0[0];
const codeAt = head.findIndex((h) => h.trim().toLowerCase() === "code");
const all = [head, ...read0.slice(1).filter((r) => !skip.has((r[codeAt] ?? "").trim().toUpperCase()))];
if (read0.length - all.length !== skip.size) throw new Error(`--skip matched ${read0.length - all.length} rows for ${skip.size} codes`);
const classAt = head.findIndex((h) => ["class", "calss"].includes(h.trim().toLowerCase()));
if (classAt < 0) throw new Error("No Class column in the heading row");
const classes = [...new Set(all.slice(1).map((r) => (r[classAt] ?? "").trim()))].filter((c) => !flag("--only") || c === flag("--only"));

const companies = await sql`select id, name from company order by created_at`;
if (companies.length !== 1) throw new Error(`Expected one company, found ${companies.length}`);
const co = companies[0].id as string;
const host = new URL(process.env.DATABASE_URL!).hostname.split(".")[0];
console.log(`${companies[0].name} (${host}) — ${commit ? "IMPORTING" : "dry run"}, ${classes.length} classes, tracking ${JSON.stringify(tracking)}`);

// Added as new on purpose (a near miss would otherwise stop every row of the class).
const forced = Object.entries(Object.fromEntries((flag("--add") ?? "").split(",").filter(Boolean).map((p) => p.split("="))));
const forcedEntries = forced.map(([name, identity]) => ({ kind: "category" as const, name: name.trim(), identity: identity?.trim() || "NONE" }));
if (commit && forcedEntries.length) console.log(`added ${await addMasterData(co, forcedEntries)} categories: ${forced.map(([n]) => n).join(", ")}`);
// A dry run writes nothing, so the categories earlier classes would have made are carried forward here.
const pencilled: typeof forcedEntries = [];
const withForced = (m: MasterData): MasterData => commit ? m : { ...m, categories: [...m.categories,
  ...[...forcedEntries, ...pencilled].filter((e) => !m.categories.some((c) => !c.parent_id && c.name.toLowerCase() === e.name.toLowerCase()))
    .map((e, i) => ({ id: `new:add${i}`, code: e.name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12), name: e.name, parent_id: null, identity: e.identity as never }))] };

let created = 0, matched = 0, failed = 0;
for (const cls of classes) {
  const chunk = [head, ...all.slice(1).filter((r) => (r[classAt] ?? "").trim() === cls)];
  if (chunk.length - 1 > PASTE_MAX) { console.log(`✗ ${cls}: ${chunk.length - 1} rows, more than ${PASTE_MAX}`); failed++; continue; }
  const master = withForced((await getImportMasterData(co)) as unknown as MasterData);
  const read = readItemReport(chunk, master);
  const { plan, newGroups, entries } = await planWithNewGroups(co, read.rows, master, tracking);
  const groups = `${newGroups.filter((g) => g.kind === "category").length} new category, ${newGroups.filter((g) => g.kind === "subcategory").length} new sub, ${newGroups.filter((g) => g.kind === "option").length} new options`;
  const asked = plan.missing.filter((m) => m.similarTo).map((m) => `${m.kind} "${m.name}" ~ "${m.similarTo}"`);
  console.log(`${plan.errors.length ? "✗" : "•"} ${cls}: ${plan.summary.rows} rows → ${plan.rows.length} to import; ${groups}; ${plan.errors.length} problems, ${plan.warnings.length} warnings`);
  for (const e of plan.errors.slice(0, 8)) console.log(`     problem row ${e.row}: ${e.message}`);
  for (const a of asked.slice(0, 5)) console.log(`     asks: ${a}`);
  const kinds = new Map<string, number>();
  for (const w of plan.warnings) { const k = w.message.replace(/"[^"]*"/g, '"…"').replace(/\d+/g, "#"); kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  if (args.includes("--why")) for (const [k, n] of kinds) console.log(`     warning ×${n}: ${k}`);
  const opts = newGroups.filter((g) => g.kind === "option").map((g) => `${g.parent}: ${g.name}`);
  if (opts.length) console.log(`     new options: ${opts.join(", ")}`);
  if (plan.errors.length) { failed++; continue; }
  if (!commit) { pencilled.push(...newGroups.filter((g) => g.kind === "category").map((g) => ({ kind: "category" as const, name: g.name, identity: g.identity ?? "NONE" }))); continue; }
  if (entries.length) await addMasterData(co, entries);
  const again = planImport(read.rows, (await getImportMasterData(co)) as unknown as MasterData);
  if (again.errors.length) { console.log(`     ✗ re-check: row ${again.errors[0].row}: ${again.errors[0].message}`); failed++; continue; }
  if (!again.rows.length) continue;
  const done = await importItems({ companyId: co, filename: `${file.split(/[\\/]/).pop()} — ${cls}`, rowCount: again.summary.rows, rows: again.rows });
  created += done.itemsCreated; matched += done.itemsMatched;
  console.log(`     ${done.ref}: ${done.itemsCreated} created, ${done.itemsMatched} already there`);
}
console.log(commit ? `Done: ${created} created, ${matched} already there, ${failed} classes not imported.` : `Dry run: ${failed} classes with problems.`);
await sql.end();
