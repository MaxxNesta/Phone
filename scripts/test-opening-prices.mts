// The stock opening's sheet sets the branch's own selling prices (owner, 2026-12-25).
// Local test DB only; everything runs in one transaction that is rolled back.
//   npx tsx --env-file=.env.test scripts/test-opening-prices.mts
import postgres from "postgres";
import { openingPriceChanges, openingPriceTargets, saveOpeningPrices } from "../lib/opening-prices.ts";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1):55433\//.test(url)) { console.error("Refused: local test DB only"); process.exit(2); }
const sql = postgres(url, { max: 1 });
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => { if (!ok) failed++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${JSON.stringify(detail)}`}`); };

class Rollback extends Error {}
try {
  await sql.begin(async (tx) => {
    const [{ id: co }] = await tx`select id from company order by created_at limit 1`;
    const [a] = await tx`insert into location (company_id, code, name, is_stock_location) values (${co}, 'ZPA', 'Price A', false) returning id`;
    const [b] = await tx`insert into location (company_id, code, name, is_stock_location) values (${co}, 'ZPB', 'Price B', false) returning id`;
    const items = await tx`select id, base_uom_id from item i where company_id = ${co} and is_stocked and is_active
      and not exists (select 1 from item_price p where p.item_id = i.id) and not exists (select 1 from item c where c.parent_item_id = i.id) limit 3`;
    if (items.length < 3) throw new Error("needs three products with no price");
    const [x, y, z] = items.map((i) => i.id as string);
    const [{ id: retail }] = await tx`select fn_default_price_level(${co}) as id`;
    for (const i of items.slice(0, 2)) await tx`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
      values (${co}, ${i.id}, ${retail}, ${i.base_uom_id}, 'MMK', 1010000, '2020-01-01')`;
    const charged = async (branch: string, item: string) => {
      const [r] = await tx`select coalesce(
        (select price from item_price where item_id = ${item} and price_level_id = fn_branch_price_level(${branch}) and valid_from <= fn_shop_today() order by valid_from desc limit 1),
        (select price from item_price where item_id = ${item} and price_level_id = ${retail} and valid_from <= fn_shop_today() order by valid_from desc limit 1)) as p`;
      return r.p == null ? null : Number(r.p);
    };
    const sheet = [{ itemId: x, price: 729900 }, { itemId: y, price: 1010000 }, { itemId: z, price: 5000 }, { itemId: x, price: 1 }];

    const at = (await openingPriceTargets(tx, co, a.id))!;
    check("a branch with no prices is offered its own first", at.to.join() === "OWN,SALE,NONE", at);
    const { changes: diff, saves } = await openingPriceChanges(tx, co, a.id, sheet);
    check("its own would take the whole sheet, the company's only what differs", saves.OWN === 3 && saves.SALE === 2, saves);
    check("only what differs; a product with no price first; the first row of a product counts", JSON.stringify(diff.map((d) => [d.itemId, d.now, d.price])) === JSON.stringify([[z, null, 5000], [x, 1010000, 729900]]), diff);

    check("nowhere saves nothing", await saveOpeningPrices(tx, co, a.id, "NONE", sheet, "2020-06-01") === 0 && await charged(a.id, x) === 1010000);
    check("the whole sheet is saved as the branch's own", await saveOpeningPrices(tx, co, a.id, "OWN", sheet, "2020-06-01") === 3);
    check("branch A sells at its sheet's price", await charged(a.id, x) === 729900 && await charged(a.id, y) === 1010000 && await charged(a.id, z) === 5000);
    check("branch B is untouched", await charged(b.id, x) === 1010000 && await charged(b.id, z) === null);
    const [lv] = await tx`select p.*, (select count(*)::int from item_price i where i.price_level_id = p.id) as n,
      (select min(valid_from)::text from item_price i where i.price_level_id = p.id) as since from price_level p where p.branch_id = ${a.id}`;
    check("its own prices hold the three, from the start date", lv.of_level_id === retail && lv.name.startsWith("Price A, ") && lv.n === 3 && lv.since === "2020-06-01", lv);
    check("never the company's default list", (await tx`select fn_default_price_level(${co}) as id`)[0].id === retail);

    check("posting the same sheet again changes nothing", await saveOpeningPrices(tx, co, a.id, "OWN", sheet, "2020-06-01") === 0);
    check("a new price keeps the old one's dates", await saveOpeningPrices(tx, co, a.id, "OWN", [{ itemId: x, price: 700000 }], "2020-06-01") === 1
      && await charged(a.id, x) === 700000 && (await tx`select 1 from item_price where item_id = ${x} and price_level_id = ${lv.id}`).length === 2);
    check("with its own list, the company price is not offered", (await openingPriceTargets(tx, co, a.id))!.to.join() === "OWN,NONE");
    check("and refused if sent", await tx.savepoint((s) => saveOpeningPrices(s, co, a.id, "SALE", [{ itemId: x, price: 9 }], "2020-06-01")).then(() => false, () => true));

    check("company sale price: B changes, A keeps its own", await saveOpeningPrices(tx, co, b.id, "SALE", [{ itemId: x, price: 990000 }], "2020-06-01") === 1
      && await charged(b.id, x) === 990000 && await charged(a.id, x) === 700000);
    // Every price level the sheet has a column for (0306), each to the branch's own.
    const [{ id: whole }] = await tx`insert into price_level (company_id, code, name, sort_order) values (${co}, 'ZPW', 'Price W', 97) returning id`;
    const at2 = async (branch: string, item: string) => { const [r] = await tx`select fn_price_at(${item}, (select base_uom_id from item where id = ${item}), fn_price_chain(${co}, ${branch}, ${whole})) as p`; return r.p == null ? null : Number(r.p); };
    const both = (sale: number, w: number) => [{ itemId: x, price: sale }, { itemId: x, price: w, levelId: whole as string }];
    check("branch B fills its sale and wholesale prices", await saveOpeningPrices(tx, co, b.id, "OWN", both(980000, 950000), "2020-06-01") === 2 && await charged(b.id, x) === 980000 && await at2(b.id, x) === 950000);
    check("branch A fills its own, B's stay", await saveOpeningPrices(tx, co, a.id, "OWN", both(700000, 660000), "2020-06-01") === 1 && await at2(a.id, x) === 660000 && await at2(b.id, x) === 950000);
    check("the review names the level", (await openingPriceChanges(tx, co, a.id, both(700000, 650000))).changes.map((c) => `${c.level} ${c.now} ${c.price}`).join() === "Price W 660000 650000");
    const [{ id: home }] = await tx`select fn_price_home(${co}) as id`;
    check("the branch the company's prices are kept at is offered those only", (await openingPriceTargets(tx, co, home))!.to.join() === "SALE,NONE");
    check("the home branch's opening after them moves neither", await saveOpeningPrices(tx, co, home, "SALE", [...both(600000, 500000), { itemId: y, price: 1 }], "2020-06-01") === 3
      && await charged(a.id, x) === 700000 && await at2(b.id, x) === 950000 && await charged(a.id, y) === 1010000 && await at2(home, x) === 500000);
    await tx`update price_level set not_at = array[${a.id}]::uuid[] where id = ${whole}`;
    check("a level the branch does not use is left out", (await saveOpeningPrices(tx, co, a.id, "OWN", both(700000, 1), "2020-06-01")) === 0);
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) { failed++; console.error(e); } }
await sql.end();
console.log(failed ? `${failed} FAILED` : "opening prices ok");
process.exit(failed ? 1 : 0);
