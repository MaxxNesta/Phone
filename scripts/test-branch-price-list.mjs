// A branch's own price list (0286).
//
//   npx tsx scripts/test-branch-price-list.mjs     (DEV or a local copy; removes what it adds)
//
//   1. fn_branch_price_level answers for a branch, its warehouse and a branch without a list
//   2. the POS search prices at the branch's list; elsewhere at the sale price
//   3. a product missing from the branch's list sells at the sale price there
//   4. the price guard: the branch price passes at that branch, is refused at another
//   5. a customer's own level still comes first at the branch
//   6. a price list in use by a branch cannot be deleted
//   7. who changes prices: a company-wide admin every list, a branch admin their branch's, nobody else
import postgres from "postgres";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", max: 1, onnotice: () => {} });
const [co] = await sql`select id, name from company order by created_at limit 1`;
if (!/DEV/i.test(co?.name ?? "")) { console.error(`Refusing: "${co?.name}" is not a DEV database.`); process.exit(1); }
const { posSearch } = await import("../lib/phone.ts");
const { priceFacts, priceProblem } = await import("../lib/price-guard.ts");
const { priceListsFor, notMyPriceLists, managesPriceLists } = await import("../lib/price-rights.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const made = { level: null, wholesale: null, branch: null, wh: null, cust: null, priced: [] };

try {
  const [home] = await sql`select id from location where company_id = ${co.id} and is_stock_location and parent_id is not null
      and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const retail = (await sql`select fn_default_price_level(${co.id}) as id`)[0].id;
  // Two products with no sale price yet: given one here, taken away at the end.
  const [a, b] = (await sql`
    select i.id, i.code from item i
     where i.company_id = ${co.id} and i.is_active
       and not exists (select 1 from item_price ip where ip.item_id = i.id)
       and not exists (select 1 from item c where c.parent_item_id = i.id)
       and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only)
     order by i.code limit 2`).map((r, n) => ({ ...r, price: [800_000, 50_000][n] }));
  for (const it of [a, b].filter(Boolean)) {
    await sql`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
        select ${co.id}, i.id, ${retail}, i.base_uom_id, 'MMK', ${it.price}, fn_shop_today() from item i where i.id = ${it.id}`;
    made.priced.push(it.id);
  }
  if (!a || !b) throw new Error("needs two priced products");

  [made.level] = await sql`insert into price_level (company_id, code, name, sort_order)
      values (${co.id}, 'TBRPL', 'Test branch list', 90) returning id`;
  [made.branch] = await sql`insert into location (company_id, code, name, is_stock_location, price_level_id)
      values (${co.id}, 'TBRPL', 'Test branch', false, ${made.level.id}) returning id`;
  [made.wh] = await sql`insert into location (company_id, parent_id, code, name, is_stock_location)
      values (${co.id}, ${made.branch.id}, 'TBRPL-WH', 'Test branch stock', true) returning id`;
  const half = Math.round(a.price / 2);
  await sql`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
      select ${co.id}, i.id, ${made.level.id}, i.base_uom_id, 'MMK', ${half}, fn_shop_today() from item i where i.id = ${a.id}`;
  console.log(`\n  ${a.code} at ${a.price} (sale) / ${half} (branch list); ${b.code} only at the sale price\n`);

  // 1 ---------------------------------------------------------------------
  const lvl = async (id) => (await sql`select fn_branch_price_level(${id}::uuid) as l`)[0].l;
  check("1. the branch and its warehouse name the list", (await lvl(made.branch.id)) === made.level.id && (await lvl(made.wh.id)) === made.level.id);
  check("   another branch's warehouse has none", (await lvl(home.id)) === null);

  // 2–3 -------------------------------------------------------------------
  const price = async (loc, it) => (await posSearch(co.id, loc, it.code)).items.find((x) => x.id === it.id)?.price;
  check("2. POS at the branch: the branch price", (await price(made.wh.id, a)) === half, `${await price(made.wh.id, a)}`);
  check("   POS elsewhere: the sale price", (await price(home.id, a)) === a.price, `${await price(home.id, a)}`);
  check("3. not on the branch list: the sale price there", (await price(made.wh.id, b)) === b.price, `${await price(made.wh.id, b)}`);

  // 4 ---------------------------------------------------------------------
  const cashier = { role: "CASHIER" };
  const line = [{ itemId: a.id, unitPrice: half }];
  const at = (loc, partner = null) => (ids) => priceFacts(co.id, ids, partner, loc);
  check("4. guard: branch price at the branch passes", (await priceProblem(cashier, co.id, line, null, at(made.wh.id))) === null);
  check("   guard: the same price at another branch needs a manager",
    (await priceProblem(cashier, co.id, line, null, at(home.id)))?.key === "priceNeedsManager");
  check("   guard: no branch given keeps the sale price",
    (await priceFacts(co.id, [a.id], null)).get(a.id)?.price === a.price);

  // 5 ---------------------------------------------------------------------
  [made.wholesale] = await sql`insert into price_level (company_id, code, name, sort_order)
      values (${co.id}, 'TBRPW', 'Test dealer', 91) returning id`;
  const dealer = Math.round(a.price * 0.8);
  await sql`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
      select ${co.id}, i.id, ${made.wholesale.id}, i.base_uom_id, 'MMK', ${dealer}, fn_shop_today() from item i where i.id = ${a.id}`;
  [made.cust] = await sql`insert into business_partner (company_id, code, name, is_customer, price_level_id)
      values (${co.id}, 'TBRPC', 'Test dealer customer', true, ${made.wholesale.id}) returning id`;
  check("5. a customer's own level wins at the branch",
    (await priceFacts(co.id, [a.id], made.cust.id, made.wh.id)).get(a.id)?.price === dealer);

  // 6 ---------------------------------------------------------------------
  const blocked = await sql`delete from price_level where id = ${made.level.id}`.then(() => false, (e) => e.code === "23503");
  check("6. a list a branch uses cannot be deleted", blocked);

  // 7 ---------------------------------------------------------------------
  const homeBranch = (await sql`select fn_location_branch(${home.id}::uuid) as b`)[0].b;
  const who = (role, branchId) => ({ role, branchId, companyId: co.id });
  check("7. company-wide admin: every list, and manages lists",
    (await priceListsFor(who("ADMIN", null))) === null && managesPriceLists(who("ADMIN", null)));
  check("   branch admin with its own list: only that list",
    !(await notMyPriceLists(who("ADMIN", made.branch.id), [made.level.id])) && (await notMyPriceLists(who("ADMIN", made.branch.id), [retail])));
  check("   branch admin without a list: the sale price only",
    !(await notMyPriceLists(who("ADMIN", homeBranch), [retail])) && (await notMyPriceLists(who("ADMIN", homeBranch), [made.level.id])));
  check("   a branch admin does not manage the lists themselves", !managesPriceLists(who("ADMIN", made.branch.id)));
  check("   manager and inventory change no price",
    (await notMyPriceLists(who("MANAGER", null), [retail])) && (await notMyPriceLists(who("INVENTORY", homeBranch), [retail])));
} catch (e) {
  bad++; console.log("  ERROR", e.message);
} finally {
  const ids = [made.level?.id, made.wholesale?.id].filter(Boolean);
  if (made.cust) await sql`delete from business_partner where id = ${made.cust.id}`;
  if (made.wh) await sql`delete from location where id = ${made.wh.id} or parent_id = ${made.wh.id}`;
  if (made.branch) await sql`delete from location where id = ${made.branch.id}`;
  if (made.priced.length) await sql`delete from item_price where item_id = any(${made.priced})`;
  if (ids.length) { await sql`delete from item_price where price_level_id = any(${ids})`; await sql`delete from price_level where id = any(${ids})`; }
  await sql.end();
  const { sql: appSql } = await import("../lib/db.ts");
  await appSql.end();
}
console.log(bad ? `\n  ${bad} FAILED` : "\n  all passed");
process.exit(bad ? 1 : 0);
