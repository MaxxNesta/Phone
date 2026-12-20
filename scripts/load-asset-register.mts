// Load a fixed asset register (tab-separated, heading row first) as Fixed assets → Import does:
// parseRegister reads it, the sheet's sub-category words are mapped once to the shop's own
// sub-categories, reviewAssetImport checks every row, saveAssetImport saves them (FA-0001 on).
//
//   DATABASE_URL=… npx tsx scripts/load-asset-register.mts <register.tsv> --map <map.tsv> --branch MAIN [--through 2026-11] [--commit]
//
// map.tsv: one line per sheet word, "word<TAB>sub-category name" (a word that already is a
// sub-category name needs no line). Without --commit nothing is written: rows, mapping, issues,
// totals and each asset's book value at the opening are listed. No journal is posted.
import { readFileSync } from "node:fs";
import { sql } from "../lib/db";
import { parseRegister, subKey, type Category } from "../lib/fa-import";
import { reviewAssetImport, saveAssetImport } from "../lib/fa-import-save";
import { schedule, toUnits, fromUnits, type Month } from "../lib/fa-engine";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const file = args[0], mapFile = flag("--map"), branchCode = flag("--branch"), commit = args.includes("--commit");
if (!file || !branchCode) { console.error("usage: load-asset-register.mts <register.tsv> --map <map.tsv> --branch CODE [--commit]"); process.exit(2); }

const rows = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split("\t"));
const p = parseRegister(rows);
if (!p) throw new Error("No heading row with a cost and an asset name");
if (p.wrongHeaders.length) throw new Error(`Columns missing: ${p.wrongHeaders.join(", ")}`);

const companies = await sql`select id, name from company order by created_at`;
if (companies.length !== 1) throw new Error(`Expected one company, found ${companies.length}`);
const co = companies[0].id as string;
const [branch] = await sql`select id, name from location where company_id = ${co} and parent_id is null and code = ${branchCode}`;
if (!branch) throw new Error(`No branch ${branchCode}`);
const cats = (await sql`select id, name from fa_category where company_id = ${co} and is_active`) as unknown as Category[];
const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c]));

// The sheet's words → the shop's sub-categories, once for the whole sheet (as the page asks).
const subMap: Record<string, string> = {};
for (const line of (mapFile ? readFileSync(mapFile, "utf8").split(/\r?\n/) : []).filter((l) => l.trim())) {
  const [word, name] = line.split("\t").map((x) => x.trim());
  const c = catByName.get((name ?? "").toLowerCase());
  if (!c) throw new Error(`Map line "${line}": "${name}" is not one of the shop's sub-categories`);
  subMap[subKey(word)] = c.id;
}

const { rows: reviewed, take, skipped } = await reviewAssetImport(co, { drafts: p.drafts, subMap, branchId: branch.id as string, year: p.year });
const host = new URL(process.env.DATABASE_URL!).hostname.split(".")[0];
console.log(`${companies[0].name} (${host}) — ${commit ? "IMPORTING" : "dry run"} — ${reviewed.length} rows, life read in ${p.lifeUnit}, branch ${branch.name}`);
const byCat = new Map<string, { n: number; cost: number }>();
for (const r of take) { const k = r.category!.name; const v = byCat.get(k) ?? { n: 0, cost: 0 }; byCat.set(k, { n: v.n + 1, cost: v.cost + r.cost! }); }
for (const [k, v] of [...byCat].sort()) console.log(`  ${String(v.n).padStart(3)}  ${v.cost.toLocaleString("en-US").padStart(14)}  ${k}`);
console.log(`  ${String(take.length).padStart(3)}  ${take.reduce((s, r) => s + r.cost!, 0).toLocaleString("en-US").padStart(14)}  to import`);
for (const r of reviewed) {
  const note = r.issues.map((i) => `${i.level}: ${i.text}`).join(" | ");
  if (note || args.includes("--all")) console.log(`  row ${r.no}: ${r.name} — ${r.acquired} · ${r.life} months · ${r.category?.name ?? "?"} · qty ${r.qty ?? 1}${note ? " — " + note : ""}`);
}
// Book value at the opening: cost less every scheduled month through --through, as the opening adds them up (lib/opening-assets.ts).
const through = flag("--through") as Month | undefined;
if (through) {
  let cost = 0, acc = 0, done = 0;
  for (const r of take) {
    const rows = schedule({ cost: toUnits(r.cost!.toFixed(4)), residual: toUnits(r.residual.toFixed(4)), lifeMonths: r.life!, inService: r.inService ?? r.acquired!,
      convention: "SAME_MONTH", startMonth: r.start, opening: null });
    const a = rows.filter((x) => x.month <= through).reduce((t, x) => t + Number(fromUnits(x.amount)), 0);
    cost += r.cost!; acc += a; if (Math.abs(a - r.cost!) < 1) done++;
  }
  console.log(`At the end of ${through}: cost ${cost.toLocaleString("en-US")}, accumulated depreciation ${Math.round(acc).toLocaleString("en-US")}, book value ${Math.round(cost - acc).toLocaleString("en-US")}; ${done} assets fully depreciated`);
}
for (const s of skipped) console.log(`  NOT IMPORTED row ${s.line}: ${s.name} — ${s.reason}`);

if (commit) {
  if (skipped.length) throw new Error("Rows need attention; nothing saved. Fix them and run again.");
  const done = await saveAssetImport(co, null, take);
  console.log(`Saved ${done.length} assets: ${done[0]?.code} … ${done.at(-1)?.code}`);
}
await sql.end();
