// How an import decides IMEI or counted, and what it does with hidden products.
//   npx tsx --env-file=.env.test scripts/test-import-tracking.mts
// Local test database only. Writes stamped categories and products and leaves them.
const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1):55433\//.test(url)) { console.error("Refused: local test DB only"); process.exit(2); }
const { sql } = await import("../lib/db");
const { guessCategoryTracking, guessTracking } = await import("../lib/import-items");
const { planWithNewGroups, addMasterData } = await import("../lib/item-import-groups");
const { setCategoryTracking } = await import("../lib/category-tracking");
const { getImportMasterData } = await import("../lib/queries");
const { importItems, postPurchaseWithReceipt, voidDocument } = await import("../lib/posting") as any;

let failed = 0;
const check = (what: string, ok: boolean, got: unknown = "") => { if (!ok) failed++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const s = Date.now().toString().slice(-6);
const head = ["Barcode", "Stock Name", "Category", "Sub Category", "Unit", "Selling price"];

// The guess itself.
const sheet = (cat: string, rows: [string, string][]) => [head, ...rows.map(([n, p], i) => [`${i}`, n, cat, "", "", p])];
check("a phone category is IMEI, a cheap phone too", guessCategoryTracking("Phone", sheet("Phone", [["Nokia 105", "65,000"]])) === "IMEI");
check("a brand name over 300,000 with memory sizes is IMEI", guessCategoryTracking("Infinix", sheet("Infinix", [["Note60(8+256)", "1,499,900"], ["17Promax(512gb)", "8850000"]])) === "IMEI");
check("under 300,000 the name alone does not make it a phone", guessCategoryTracking("1", sheet("1", [["Card (8+256)", "45,000"]])) === "NONE");
check("dear but no memory size is left as counted", guessCategoryTracking("Electronic", sheet("Electronic", [["Power station", "1,900,000"]])) === "NONE");
check("a phone cover category is counted", guessCategoryTracking("COVER (I Phone)", sheet("COVER (I Phone)", [["Case 16 Pro", "350,000"]])) === "NONE");
check("a few phones among accessories do not turn the category", guessCategoryTracking("Box", sheet("Box", [["A(8+256)", "900,000"], ["Cable", "9,000"], ["Plug", "9,000"]])) === "NONE");

for (const n of ["Phonecover", "Phonecase", "Phone case", "Headphone", "Earphone", "Microphone", "Phone holder", "Phone strap", "Phone film", "Mobile Accessories", "Phone charger", "ဖုန်းကာဗာ"])
  check(`"${n}" is counted`, guessTracking(n) === "NONE", guessTracking(n));
for (const n of ["Phone", "Mobile", "Smart Phone", "Phone Standard", "ဖုန်း"]) check(`"${n}" is IMEI`, guessTracking(n) === "IMEI", guessTracking(n));

try {
  const [co] = await sql`select id from company order by created_at limit 1`;
  const cat = `Phone ${s}`;
  const master = async () => (await getImportMasterData(co.id)) as any;
  const rows = [head,
    [`T${s}1`, "Note60(8+256)", cat, "Infinix", "", "1,499,900"],
    [`T${s}2`, "Note50Pro(12+256)", cat, "Infinix", "", "1,199,900"],
    [`T${s}3`, "Smart20(4+64)Blue", cat, "Infinix", "", "579,900"],
    [`T${s}4`, "Smart20 cover", cat, "Infinix", "", "9,000"]];
  // Made by hand in Settings, before it could be asked: counted. The three came in that way.
  await addMasterData(co.id, [{ kind: "category", name: cat, identity: "NONE" }, { kind: "subcategory", name: "Infinix", parent: cat }]);
  const old = await planWithNewGroups(co.id, rows, await master(), { [cat]: "NONE" });
  if (old.entries.length) await addMasterData(co.id, old.entries);
  const counted = await planWithNewGroups(co.id, rows, await master(), { [cat]: "NONE" });
  check("counted when quantity is chosen", counted.plan.errors.length === 0 && counted.plan.rows.every((r) => r.identity === "NONE"), counted.plan.errors);
  await importItems({ companyId: co.id, filename: "t", rowCount: 4, rows: counted.plan.rows });
  const items = async () => (await sql`select id, barcode, identity, is_active, tracks_serial, parent_item_id from item where company_id = ${co.id} and barcode like ${`T${s}%`} order by barcode`) as any[];
  const [one, two] = await items();

  // Stock posted for one and undone; another keeps real stock.
  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [{ day }] = await sql`select fn_shop_today()::text as day`;
  const [supp] = await sql`select id from business_partner where company_id = ${co.id} and is_supplier and is_active order by code limit 1`;
  const stockIn = (itemId: string) => postPurchaseWithReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: day, dueDate: day, lines: [{ itemId, qty: 1, unitPrice: 1000 }] });
  const a = await stockIn(one.id); await voidDocument({ documentId: a.id, reason: "undone", goodsBack: true });
  await stockIn(two.id);
  await sql`update item set is_active = false where id = ${one.id} or id = (select parent_item_id from item where id = ${one.id})`;

  const kept = await planWithNewGroups(co.id, rows, await master(), {});
  check("a category that keeps counted stock is not switched by itself", kept.used[0]?.identity === "NONE" && kept.used[0]?.guess === "IMEI", kept.used);
  const again = await planWithNewGroups(co.id, rows, await master(), { [cat]: "IMEI" });
  check("the hidden product is recognised, not called new", again.plan.errors.length === 0 && again.plan.rows[0]?.hidden === true && !again.plan.rows[0].isNew && again.plan.summary.newItems === 0, { e: again.plan.errors, r: again.plan.rows[0] });
  for (const c of again.used) await sql.begin((tx) => setCategoryTracking(tx, co.id, c.id, c.identity as any));
  const models = async () => (await sql`select count(*)::int as n from item i where company_id = ${co.id} and item_group_id in (select id from item_group where company_id = ${co.id} and parent_id = (select id from item_group where company_id = ${co.id} and name = ${cat}))`)[0].n;
  const before = await models();
  await importItems({ companyId: co.id, filename: "t", rowCount: 4, rows: again.plan.rows });
  const now = await items();
  check("it is shown again, by IMEI, its undone stock not in the way", now[0].is_active && now[0].identity === "IMEI" && now[0].tracks_serial, now[0]);
  check("the one with stock keeps being counted", now[1].identity === "NONE", now[1]);
  check("the one with no stock follows the category", now[2].identity === "IMEI", now[2]);
  check("the cover in it stays counted", now[3].identity === "NONE", now[3]);
  check("no second copy and no empty model is made", now.length === 4 && await models() === before, [now.length, before, await models()]);
  const [{ price }] = await sql`select price::float as price from item_price where item_id = ${one.id} order by valid_from desc limit 1`;
  check("its price is the sheet's", price === 1499900, price);

  // A category still empty starts at IMEI by itself; a new one too, from its products.
  const cat2 = `Mobile ${s}`;
  await addMasterData(co.id, [{ kind: "category", name: cat2, identity: "NONE" }]);
  const r2 = [head, [`U${s}1`, "Hot 50(8+256)", cat2, "", "", "650,000"], [`U${s}2`, "Hot 50(8+256)", cat2, "", "", "650,000"], [`U${s}3`, "X6(8+256)", `Zeta ${s}`, "", "", "650,000"]];
  const p2 = await planWithNewGroups(co.id, r2, await master(), {});
  check("an empty phone category starts at IMEI", p2.used[0]?.identity === "IMEI" && p2.used[0].auto, p2.used);
  check("a new category of phones is IMEI from its prices and sizes", p2.newGroups.find((g) => g.kind === "category")?.identity === "IMEI", p2.newGroups);
  check("the same name twice stays two products, as the old list kept them", p2.plan.errors.length === 0 && p2.plan.rows.length === 3 && new Set(p2.plan.rows.map((r) => r.code)).size === 3, p2.plan.errors);
  const r3 = [...r2, [`U${s}4`, "Hot 50 phonecover", cat2, "", "", "8,000"], [`U${s}5`, "Hot 40i charger", cat2, "", "", "15,000"]];
  const p3 = await planWithNewGroups(co.id, r3, await master(), {});
  check("covers and chargers among the phones are counted, the phones by IMEI",
    p3.plan.rows.map((r) => r.identity).join() === "IMEI,IMEI,IMEI,NONE,NONE", p3.plan.rows.map((r) => [r.name, r.identity]));
  check("choosing quantity is respected", (await planWithNewGroups(co.id, r2, await master(), { [cat2]: "NONE" })).used[0]?.identity === "NONE");

  // Serial numbers switched off for the shop: nothing is chosen, nothing is changed.
  class Back extends Error {}
  await sql.begin(async (tx) => {
    await tx`update company set features = coalesce(features, '{}'::jsonb) || '{"serial_tracking": false}'::jsonb where id = ${co.id}`;
    const [g] = await tx`select id from item_group where company_id = ${co.id} and name = ${cat2}`;
    await setCategoryTracking(tx, co.id, g.id as string, "IMEI");
    const [{ identity }] = await tx`select identity from item_group where id = ${g.id}`;
    check("with serial numbers off a category stays counted", identity === "NONE", identity);
    throw new Back();
  }).catch((e) => { if (!(e instanceof Back)) throw e; });
} catch (e) { console.error(e); failed++; }
await sql.end();
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
