// An old system's item report read into the importer's sheet, and what the AI
// is asked to fill.  npx tsx scripts/check-item-report.mts
import assert from "node:assert/strict";
import { readItemReport, aiFillTargets, planImport, openHeadings, guessTracking, type MasterData } from "../lib/import-items.ts";
import { splitTsv } from "../lib/import-purchase-invoices.ts";

const master: MasterData = {
  items: [], brands: [],
  categories: [{ id: "c1", code: "ACC", name: "Accessories", parent_id: null }, { id: "c2", code: "PH", name: "Phones", parent_id: null }],
  uoms: [{ id: "u1", code: "PCS", name: "Pieces" }],
};

// The owner's sample, as Excel copies it: a title above, headings, then a
// category and sub category heading over their items; prices with " K".
const paste = [
  "Stock list as at 17/12/2026",
  "Code\tAlCode\tShort\tDescription\tQty\tUnit\tPur Price\tSale Price\tSP1\tSP2\tSP3\tGP%",
  "Acessories",
  "3 IN 1 ကြိုးလွတ်",
  "G0001\t\t3 IN 1 ကြိုးလွတ်\tJ0973 IN 1 ကြိုးလွတ်\t\t\t9000 K\t18000 K\t\t\t\t50",
  "G0002\t\t3 IN 1 ကြိုးလွတ်\tRC199th3 IN 1 ကြိုးလွတ်\t\t\t12500 K\t25000 K\t\t\t\t50",
  "Charger",                                   // one heading alone, not a category here: the next sub category
  "G0010\t\t\tFast charger 20W\t\t\t5000\t9000\t\t\t\t44",
  "Phones",                                    // one heading alone that is a category here
  "P0001\t\t\tiPhone 17 Pro Max 256GB\t\t\t\t4850000\t\t\t\t",
].join("\r\n");

const { rows, notes } = readItemReport(splitTsv(paste).filter((r) => r.some((c) => c.trim())), master);
assert.deepEqual(rows[0], ["Stock ID", "Barcode", "Short Name", "Stock Name", "Qty", "Unit", "Pur Price", "Selling price", "SP1", "SP2", "SP3", "GP%", "Category", "Sub Category"]);
assert.equal(rows.length, 5);
const at = (h: string) => rows[0].indexOf(h);
assert.deepEqual(rows.slice(1).map((r) => [r[at("Stock ID")], r[at("Category")], r[at("Sub Category")]]), [
  ["G0001", "Acessories", "3 IN 1 ကြိုးလွတ်"],
  ["G0002", "Acessories", "3 IN 1 ကြိုးလွတ်"],
  ["G0010", "Acessories", "Charger"],
  ["P0001", "Phones", ""],
]);
assert.ok(notes.some((n) => /first 1 row is above/.test(n.message)));
assert.ok(notes.some((n) => n.readAs === "Stock Name" && n.column === "Description"));

// A heading repeating the category's name is the category again, not a sub category of itself (owner's file, 2026-12-17).
const again = readItemReport(splitTsv(["Code\tDescription\tUnit", "Acessories", "Cable", "G1\tA cable\tPCS", "Acessories", "G2\tA case\tPCS",
  "Acessories", "Acessories", "G3\tA strap\tPCS"].join("\n")), master).rows;
assert.deepEqual(again.slice(1).map((r) => r.slice(-2)), [["Acessories", "Cable"], ["Acessories", ""], ["Acessories", ""]]);

// Reading the result again changes nothing: the screen sends back what it previewed.
assert.deepEqual(readItemReport(rows, master).rows, rows);
// A plain sheet with a Category column is left alone.
const plain = [["Stock Name", "Category", "Unit"], ["Case", "Accessories", "PCS"]];
assert.deepEqual(readItemReport(plain, master).rows, plain);

// Prices printed with the currency after them are read as numbers.
const plan = planImport(rows, master);
assert.deepEqual(plan.rows.map((r) => r.salePrice), [4850000]);   // the rest wait on "Acessories" being registered
assert.ok(plan.missing.some((m) => m.kind === "category" && m.name === "Acessories" && m.similarTo === "Accessories"));
assert.ok(!plan.errors.some((e) => /not a number/.test(e.message)));
assert.ok(plan.warnings.some((w) => w.column === "Pur Price"));    // cost is not read from this sheet, and says so

// The AI is asked about each name once, only where something is blank, with what the row says.
const targets = aiFillTargets([...rows, rows[1]]);
assert.equal(targets.length, 4);
assert.deepEqual(targets[0], { name: "J0973 IN 1 ကြိုးလွတ်", known: { "Category": "Acessories", "Sub Category": "3 IN 1 ကြိုးလွတ်", "Brand": "" } });
assert.deepEqual(aiFillTargets([["Stock Name", "Category", "Sub Category", "Brand"], ["X", "A", "B", "C"]]), []);

// The Short column is kept beside the name.
assert.deepEqual(planImport(rows, master).rows.map((r) => r.shortName), [null]);   // P0001 has no Short
const cams = readItemReport(splitTsv([
  "Code\tAlCode\tShort\tDescription\tQty\tUnit\tPur Price\t\tSale Price\t\tSP1\tSP2\tSP3\tGP%",
  "Phones", "Camera/Watch",
  "DI001\t\tCamera\tOSMO-360\t1\t\t1831000\tK\t2080000\tK\t0\t0\t0\t12",
  "TP001\t\tai tripod\tQ575 TK(AI Tripod)\t1\t\t89400\tK\t165000\tK\t0\t0\t0\t46",
].join("\n")), master).rows;
const cp = planImport(cams, { ...master, categories: [...master.categories, { id: "c3", code: "CW", name: "Camera/Watch", parent_id: "c2" }] });
assert.deepEqual(cp.errors, []);
assert.deepEqual(cp.rows.map((r) => [r.code, r.name, r.shortName, r.subCategoryName, r.salePrice]), [
  ["DI001", "OSMO-360", "Camera", "Camera/Watch", 2080000],
  ["TP001", "Q575 TK(AI Tripod)", "ai tripod", "Camera/Watch", 165000],
]);

// Model is never handed to the column matcher to guess.
assert.ok(!openHeadings(["Stock Name", "Whatever"])?.wanted.includes("Model"));
// The same name on two rows of one category (own codes) is two plain items, not one variant twice;
// a name that appears once is still read as model + option.
{
  const m: MasterData = {
    items: [], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "c", code: "G", name: "Accessories", parent_id: null, identity: null }],
    attributes: [{ id: "a", code: "STO", name: "Storage", sort_order: 1, identities: null }],
    options: [{ id: "o16", attribute_id: "a", code: "16", name: "16 GB", physical_value: "16GB" },
              { id: "o8", attribute_id: "a", code: "8", name: "8 GB", physical_value: "8GB" }],
  };
  const p = planImport([
    ["Stock ID", "Stock Name", "Category", "Unit"],
    ["G0076", "(SS OTG)Acessories 16 GB", "Accessories", "Piece"],
    ["G0096", "(SS OTG)Acessories 16 GB", "Accessories", "Piece"],
    ["G0069", "(SS OTG)Acessories 8 GB", "Accessories", "Piece"],
  ], m);
  assert.deepEqual(p.errors, []);
}
// "Looks like …" only for a real misspelling: short brand names are not each other.
{
  const m: MasterData = { items: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "c", code: "ACC", name: "Accessories", parent_id: null }],
    brands: ["DJI", "Apple", "MOMAX", "Mytel", "Samsung", "Coca-Cola"].map((n, i) => ({ id: "b" + i, code: "B" + i, name: n })) };
  const names = ["HP", "OPPO", "REMAX", "itel", "Samsng", "Coca Cola"];
  const p = planImport([["Stock ID", "Stock Name", "Category", "Brand", "Unit"],
    ...names.map((b, i) => ["X" + i, "n" + i, "Accessories", b, "Piece"]), ["X9", "n9", "Acessories", "", "Piece"]], m);
  const like = Object.fromEntries(p.missing.map((x) => [x.name, x.similarTo ?? ""]));
  assert.deepEqual(like, { Acessories: "Accessories", HP: "", OPPO: "", REMAX: "", itel: "", Samsng: "Samsung", "Coca Cola": "Coca-Cola" });
  assert.ok(p.errors.every((e) => e.register), "a name to register is marked as such");
}
// A phone written "X5c(4+64)" is model X5c with Memory 4 GB + Storage 64 GB, tracked as its top category
// says (IMEI); a size not set up yet is listed to register, not guessed.
{
  const m: MasterData = { items: [], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "p", code: "PH", name: "Phones", parent_id: null, identity: "IMEI" },
                 { id: "h", code: "PHHO", name: "Honor", parent_id: "p", identity: "NONE" }],
    attributes: [{ id: "sto", code: "STO", name: "Storage", sort_order: 1, identities: null },
                 { id: "mem", code: "MEM", name: "Memory", sort_order: 2, identities: null }],
    options: [{ id: "s64", attribute_id: "sto", code: "64", name: "64 GB", physical_value: "64gb" },
              { id: "s256", attribute_id: "sto", code: "256", name: "256 GB", physical_value: "256gb" },
              { id: "m4", attribute_id: "mem", code: "4", name: "4 GB", physical_value: "4gb" },
              { id: "m8", attribute_id: "mem", code: "8", name: "8 GB", physical_value: "8gb" }] };
  const p = planImport([["Stock ID", "Stock Name", "Category", "Sub Category", "Unit"],
    ["HO1", "X5c(4+64)", "Phones", "Honor", "Piece"], ["HO2", "Note14(8+256)Stable", "Phones", "Honor", "Piece"],
    ["HO3", "V50(12+256)", "Phones", "Honor", "Piece"]], m);
  assert.equal(p.rows.filter((x) => x.model).length, 2);
  assert.ok(p.rows.every((x) => x.identity === "IMEI"), "tracked as the top category says");
  assert.deepEqual(p.rows.map((x) => x.model?.name), ["X5c", "Note14 Stable"]);
  assert.deepEqual(p.missing.map((x) => `${x.kind}:${x.name}<${x.parent}`), ["option:12 GB<Memory"]);
  assert.ok(p.errors.every((e) => e.register));
}
// The same in a category nobody tracks (mytest 2026-12-19: Honor › Phone, NONE), and the other ways shops write sizes.
{
  const m: MasterData = { items: [], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "h", code: "HO", name: "Honor", parent_id: null, identity: "NONE" }],
    attributes: [{ id: "sto", code: "STO", name: "Storage", sort_order: 1, identities: null },
                 { id: "col", code: "COL", name: "Colour", sort_order: 2, identities: null },
                 { id: "mem", code: "MEM", name: "Memory", sort_order: 3, identities: null }],
    options: [{ id: "s64", attribute_id: "sto", code: "64", name: "64 GB", physical_value: "64gb" },
              { id: "s128", attribute_id: "sto", code: "128", name: "128 GB", physical_value: "128gb" },
              { id: "s256", attribute_id: "sto", code: "256", name: "256 GB", physical_value: "256gb" },
              { id: "s512", attribute_id: "sto", code: "512", name: "512 GB", physical_value: "512gb" },
              { id: "m4", attribute_id: "mem", code: "4", name: "4 GB", physical_value: "4gb" },
              { id: "m6", attribute_id: "mem", code: "6", name: "6 GB", physical_value: "6gb" },
              { id: "m8", attribute_id: "mem", code: "8", name: "8 GB", physical_value: "8gb" },
              { id: "green", attribute_id: "col", code: "GRN", name: "Green", physical_value: null }] };
  const names = ["X5c(4+64)", "X6C(6+128) Green", "A16 8/128", "Magic 8GB+256GB", "18Promax 1 Sim(512) ZAA", "Pad(11)", "Play 6GB",
    "Y9 4 and 64", "Nova 8GB 256GB", "Redmi 13 8 256", "X6C 6 128", "iPhone 16 256", "Spark 10 Pro"];
  const p = planImport([["Stock ID", "Stock Name", "Category", "Unit"], ...names.map((n, i) => ["H" + i, n, "Honor", "Piece"])], m);
  assert.deepEqual(p.errors, []);
  const opt = (id: string) => m.options!.find((o) => o.id === id)!.name;
  const read = p.rows.map((x) => x.model ? `${x.model.name} = ${x.model.optionIds.map(opt).sort().join(", ")}` : `plain ${x.name}`);
  assert.deepEqual(read, ["X5c = 4 GB, 64 GB", "X6C = 128 GB, 6 GB, Green", "A16 = 128 GB, 8 GB", "Magic = 256 GB, 8 GB",
    "18Promax 1 Sim ZAA = 512 GB", "plain Pad(11)", "Play = 6 GB",
    "Y9 = 4 GB, 64 GB", "Nova = 256 GB, 8 GB", "Redmi 13 = 256 GB, 8 GB", "X6C = 128 GB, 6 GB", "iPhone 16 = 256 GB", "plain Spark 10 Pro"]);
  assert.deepEqual(p.rows.map((x) => x.name), names, "names stay as typed");
  assert.ok(p.rows.filter((x) => x.model).every((x) => x.model!.nameIsCustom));
}
// "1 Sim" and "Dual Sim" are the seeded SIM options (Artharwaddy 2026-12-19): one 18 Pro Max ZAA model with
// storage and SIM, codes as typed; the region stays in the name (owner), so CH/A is its own model.
{
  const m: MasterData = { items: [], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "p", code: "PH", name: "Phone", parent_id: null, identity: "IMEI" }],
    attributes: [{ id: "sto", code: "STO", name: "Storage", sort_order: 1, identities: null },
                 { id: "sim", code: "SIM", name: "SIM", sort_order: 2, identities: null },
                 { id: "mem", code: "MEM", name: "Memory", sort_order: 3, identities: null }],
    options: [{ id: "s256", attribute_id: "sto", code: "256", name: "256 GB", physical_value: "256gb" },
              { id: "s512", attribute_id: "sto", code: "512", name: "512 GB", physical_value: "512gb" },
              { id: "pe", attribute_id: "sim", code: "PE", name: "1 physical + eSIM", physical_value: "1physicalesim" },
              { id: "pp", attribute_id: "sim", code: "PP", name: "2 physical", physical_value: "2physical" }] };
  const names = ["18Promax(512gb) CH/A", "18Promax 1 Sim(512gb) ZAA", "18 Promax Dual Sim(512gb)ZAA", "18 Promax 1Sim (256gb)ZAA"];
  const p = planImport([["Stock ID", "Stock Name", "Category", "Unit"], ...names.map((n, i) => [`AP00${i + 4}`, n, "Phone", "Piece"])], m);
  assert.deepEqual(p.errors, []);
  const opt = (id: string) => m.options!.find((o) => o.id === id)!.name;
  assert.deepEqual(p.rows.map((x) => `${x.code} ${x.model?.name} = ${x.model?.optionIds.map(opt).sort().join(", ")}`), [
    "AP004 18Promax CH/A = 512 GB", "AP005 18 Promax ZAA = 1 physical + eSIM, 512 GB",
    "AP006 18 Promax ZAA = 2 physical, 512 GB", "AP007 18 Promax ZAA = 1 physical + eSIM, 256 GB"]);
  assert.deepEqual(p.rows.map((x) => x.name), names, "names stay as typed");
}
// Pro and Pro+ are two phones (mytest 2026-12-19: both were left plain as one name twice); a real repeat still stays plain.
{
  const m: MasterData = { items: [], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }],
    categories: [{ id: "p", code: "PH", name: "Phone", parent_id: null, identity: "IMEI" }],
    attributes: [{ id: "sto", code: "STO", name: "Storage", sort_order: 1, identities: null },
                 { id: "mem", code: "MEM", name: "Memory", sort_order: 2, identities: null }],
    options: [{ id: "s128", attribute_id: "sto", code: "128", name: "128 GB", physical_value: "128gb" },
              { id: "s256", attribute_id: "sto", code: "256", name: "256 GB", physical_value: "256gb" },
              { id: "m4", attribute_id: "mem", code: "4", name: "4 GB", physical_value: "4gb" },
              { id: "m8", attribute_id: "mem", code: "8", name: "8 GB", physical_value: "8gb" },
              { id: "m12", attribute_id: "mem", code: "12", name: "12 GB", physical_value: "12gb" }] };
  const names = ["Hot60Pro(8+128)", "Hot60Pro+(8+128)", "Note14Pro(12+256)Stable", "Note14Pro+(12+256)Stable",
    "Spark40Pro(8+256)", "Spark40Pro+(8+256)", "A17(4+128)4G", "A17(4+128)4G"];
  const p = planImport([["Stock ID", "Stock Name", "Category", "Unit"], ...names.map((n, i) => [`X${i}`, n, "Phone", "Piece"])], m);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.rows.map((x) => x.model?.name ?? `plain ${x.name}`), ["Hot60Pro", "Hot60Pro+", "Note14Pro Stable", "Note14Pro+ Stable",
    "Spark40Pro", "Spark40Pro+", "plain A17(4+128)4G", "plain A17(4+128)4G"]);
}
// The report's formatting tells the headings apart: a lone "Smart Watch" in the category look is a category.
{
  const rows = [["Code", "Description", "Unit"], ["Mobile Phone"], ["TECNO"], ["TE1", "Spark", "Piece"], ["Smart Watch"], ["SW1", "Watch 5", "Piece"]];
  const looks: [string, string][] = [["Mobile Phone", "cat"], ["TECNO", "sub"], ["Smart Watch", "cat"]];
  const withLooks = readItemReport(rows, { categories: [] }, looks).rows.map((r) => r.slice(-2).join(" › "));
  assert.deepEqual(withLooks.slice(1), ["Mobile Phone › TECNO", "Smart Watch › "]);
  const without = readItemReport(rows, { categories: [] }).rows.map((r) => r.slice(-2).join(" › "));
  assert.deepEqual(without.slice(1), ["Mobile Phone › TECNO", "Mobile Phone › Smart Watch"]);
}
// A product the old list names by its code alone goes in under the code, with a note.
{
  const master = { categories: [{ id: "a", code: "ACC", name: "Accessories", parent_id: null, identity: "NONE" }], brands: [], uoms: [{ id: "u", code: "PCS", name: "Piece" }], items: [] };
  const plan = planImport([["Stock ID", "Stock Name", "Category", "Unit"], ["G0045", "", "Accessories", "Piece"]], master as never);
  assert.equal(plan.errors.length, 0, JSON.stringify(plan.errors));
  assert.equal(plan.rows[0]?.name, "G0045");
  assert.ok(plan.warnings.some((w) => /named G0045, its code/.test(w.message)));
}
// The old system's own columns: Class = our category, Category = our sub category.
{
  const r = readItemReport([["Code", "Short", "Description", "Class", "Category", "Unit", "Sale Price"],
    ["G0001", "3 IN 1", "J0973 3 IN 1", "Accessories", "3 IN 1 ကြိုးလွတ်", "Pcs", "18000"]], { categories: [] });
  const h = r.rows[0];
  assert.equal(r.rows[1][h.indexOf("Category")], "Accessories");
  assert.equal(r.rows[1][h.indexOf("Sub Category")], "3 IN 1 ကြိုးလွတ်");
  assert.equal(h.filter((x) => x === "Category").length, 1, "no second Category column");
  const typo = readItemReport([["Sr.", "Code", "Description", "Calss", "Category", "Balance", "Selling Price"], ["1", "CB1001", "TURO3(Mi)", "COVER(MI)", "COVER(mi)10000", "21", "10,000"]], { categories: [] });
  assert.equal(typo.rows[1][typo.rows[0].indexOf("Category")], "COVER(MI)");
  assert.equal(typo.rows[1][typo.rows[0].indexOf("Sub Category")], "COVER(mi)10000");
  const only = readItemReport([["Code", "Description", "Class", "Unit"], ["G1", "X", "Phone", "Pcs"]], { categories: [] });
  assert.equal(only.rows[1][only.rows[0].indexOf("Category")], "Phone");
}
// One category copied from the middle of a report has no heading row: read with the last paste's.
{
  const last = ["Code", "AlCode", "Short", "Description", "Unit"];
  const r = readItemReport([["Smart Watch"], ["SW1", "", "Watch", "Watch 5", "Piece"]], { categories: [] }, undefined, last);
  assert.deepEqual(r.rows[0].slice(0, 4), ["Stock ID", "Barcode", "Short Name", "Stock Name"]);
  assert.deepEqual(r.rows[1].slice(-2), ["Smart Watch", ""]);
  assert.equal(r.pastedHeader, undefined, "nothing new to remember");
  assert.deepEqual(readItemReport([last, ["SW1", "", "W", "Watch", "Piece"]], { categories: [] }).pastedHeader, last);
}
assert.deepEqual(["Phone", "Mobile Phone", "COVER (I Phone)", "Smart Watch", "Glass"].map(guessTracking), ["IMEI", "IMEI", "NONE", "SERIAL", "NONE"]);
console.log("item report: ok");
