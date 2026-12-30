// Reports by branch count everything under the branch, its bins too, and a
// transfer between the shop's own warehouses is neither new stock nor a sale.
//
// It COMMITS (the reports read through their own connection), so it runs only
// against a local copy: bash scripts/local-test-db.sh, then
//
//   DATABASE_URL=postgresql://...@localhost:.../copy npx tsx scripts/test-branch-reports.mts
const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("Refusing: this check commits; point DATABASE_URL at a local copy."); process.exit(1); }

const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const T = await import("../lib/transfers.ts");
const { getInventoryCogsReconciliation } = await import("../lib/queries.ts");
const { agingReport } = await import("../lib/aging.ts");
const { executiveData } = await import("../lib/executive.ts");

let failed = 0;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); if (!ok) failed++; };
type Row = { id: string };
const one = async (q: Promise<unknown>) => ((await q) as Row[])[0];

const co = (await one(sql`select id from company order by created_at limit 1`)).id, tag = Date.now() % 100000;
const place = (code: string, parent: string | null) => one(sql`insert into location ${sql({ company_id: co, code: code + tag, name: code + tag, parent_id: parent, is_stock_location: !!parent })} returning id`);
const north = await place("RN", null), south = await place("RS", null), from = await place("RNW", north.id), to = await place("RSW", south.id);
const grp = await one(sql`select id from item_group where company_id = ${co} limit 1`), uom = await one(sql`select id from uom where company_id = ${co} limit 1`);
const item = await one(sql`insert into item ${sql({ company_id: co, item_group_id: grp.id, code: "RPT" + tag, serial: "RPT" + tag, name: "Report goods", base_uom_id: uom.id, is_stocked: true })} returning id`);
const party = await one(sql`insert into business_partner ${sql({ company_id: co, code: "RP" + tag, name: "Report party", is_supplier: true, is_customer: true })} returning id`);
const [{ day }] = await sql`select fn_shop_today()::text as day`;

const figures = async (branch?: string) => {
  const r = (await getInventoryCogsReconciliation(co, day, day, branch))!;
  const moved = r.movement.filter((m) => m.source_type === "STOCK_TRANSFER");
  const sum = (k: "into_stock" | "out_of_stock") => Math.round(moved.reduce((n, m) => n + Number(m[k]), 0));
  return { stock: Math.round(Number(r.bal.closing)), fifo: Math.round(Number(r.fifo.value)), into: sum("into_stock"), out: sum("out_of_stock") };
};
const sold = async () => (await agingReport(co, null, {})).rows.filter((r) => r.id === item.id).reduce((n, r) => n + r.sold90, 0);
const branches = async () => (await agingReport(co, null, {})).rows.filter((r) => r.id === item.id).map((r) => `${r.branch} ${r.units}`).sort().join(", ");

const before = await figures();
await sql.begin(async (tx) => {
  await P.postGoodsReceipt({ companyId: co, partnerId: party.id, locationId: from.id, docDate: day, lines: [{ itemId: item.id, qty: 100, unitCost: 100 }] }, tx);
  await P.postSalesInvoice({ companyId: co, partnerId: party.id, locationId: from.id, docDate: day, dueDate: day, paymentType: "CREDIT", issueStock: true, lines: [{ itemId: item.id, qty: 7, unitPrice: 200 }] }, tx);
});
const t = await sql.begin((tx) => T.sendTransfer(tx, { mine: null, companyId: co, fromLocationId: from.id, toLocationId: to.id, docDate: day, lines: [{ itemId: item.id, qty: 40 }] }));

console.log("\n  40 of 93 are on the way");
let all = await figures(), n = await figures(north.id), s = await figures(south.id);
check("the sender's branch still holds all 93, those on the way too", n.stock === 9300 && n.fifo === 9300, n);
check("the receiver holds nothing yet", s.stock === 0 && s.fifo === 0, s);
check("the shop as a whole moved nothing in or out", all.into === before.into && all.out === before.out, [before, all]);
check("7 sold, under one branch", (await sold()) === 7 && (await branches()) === `RN${tag} 93`, [await sold(), await branches()]);

const way = (await T.transferOnWay(t.id))!;
await sql.begin((tx) => T.receiveTransfer(tx, { companyId: co, transferId: t.id, docDate: day, lines: [{ lineId: way.open[0].lineId, qty: 40 }] }));
console.log("\n  counted in at the other branch");
all = await figures(); n = await figures(north.id); s = await figures(south.id);
check("53 at the sender, 40 at the receiver", n.stock === 5300 && s.stock === 4000 && n.fifo === 5300 && s.fifo === 4000, [n, s]);
check("4,000 left one branch and came into the other, once", n.out === 4000 && n.into === 0 && s.into === 4000 && s.out === 0, [n, s]);
check("still nothing in or out for the shop as a whole", all.into === before.into && all.out === before.out, [before, all]);
check("the arrival did not change what was sold", (await sold()) === 7, await sold());
check("the branches the shelf report names are branches", (await branches()) === `RN${tag} 53, RS${tag} 40`, await branches());

const known = new Set(((await sql`select id from location where company_id = ${co} and parent_id is null`) as unknown as Row[]).map((r) => r.id));
let sum = 0;
for (const b of known) sum += (await figures(b)).stock;
const [{ none }] = await sql`select coalesce(sum(jl.base_amount), 0)::float as none from journal_line jl where jl.company_id = ${co} and jl.location_id is null
  and jl.account_id in (select fn_resolve_account(${co}, 'INVENTORY', null, null, null) union select account_id from system_account where company_id = ${co} and role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES'))`;
check("every branch together is the company", Math.abs(sum + Number(none) - all.stock) <= known.size, [sum, none, all.stock]);
const nowhere = await figures("none");
check("\"No branch\" opens, and holds what no branch does", Math.abs(nowhere.stock - Number(none)) <= 1, [nowhere, none]);
await executiveData(co, `${day.slice(0, 7)}-01`, day);

console.log(failed ? `\n  ${failed} FAILED` : "\n  All passed");
await sql.end();
process.exit(failed ? 1 : 0);
