// A branch's own prices, at every price level (0286, 0306).
//
//   npx tsx scripts/test-branch-price-list.mjs     (DEV or a local copy; removes what it adds)
//
//   1. fn_branch_price_level answers for a branch, its warehouse and a branch without a list
//   2. the POS search prices at the branch's list; elsewhere at the sale price
//   3. a product missing from the branch's list sells at the sale price there
//   4. the price guard: the branch price passes at that branch, is refused at another
//   5. a dealer pays the branch's dealer price, else the branch's sale price, else the company's dealer price
//   6. a level a branch has prices for cannot be deleted
//   7. who changes prices: a company-wide admin every list, a branch admin their branch's, nobody else
//   8. a level unticked at a branch counts as the sale price there; another branch's list is never in a chain
//   9. the forms' rule (lib/price-levels.ts) gives the database's answer, for every branch, level and unit
import postgres from "postgres";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", max: 1, onnotice: () => {} });
const [co] = await sql`select id, name from company order by created_at limit 1`;
if (!/DEV/i.test(co?.name ?? "")) { console.error(`Refusing: "${co?.name}" is not a DEV database.`); process.exit(1); }
const { posCustomerAction } = await import("../lib/pos-actions.ts");
const { posSearch } = await import("../lib/phone.ts");
const { priceFacts, priceProblem } = await import("../lib/price-guard.ts");
const { makeBranchLevel, branchLevel, priceHome } = await import("../lib/branch-prices.ts");
const { chainPrice, priceChain, levelsAt } = await import("../lib/price-levels.ts");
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

  [made.branch] = await sql`insert into location (company_id, code, name, is_stock_location)
      values (${co.id}, 'TBRPL', 'Test branch', false) returning id`;
  made.level = { id: await makeBranchLevel(sql, co.id, made.branch.id, retail) };
  check("0. made once, named after the branch and the level", made.level.id === await makeBranchLevel(sql, co.id, made.branch.id, retail)
    && /^Test branch, /.test((await sql`select name from price_level where id = ${made.level.id}`)[0].name));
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
  const pays = async (loc, it = a) => (await priceFacts(co.id, [it.id], made.cust.id, loc)).get(it.id)?.price;
  check("5. elsewhere a dealer pays the company's dealer price", (await pays(home.id)) === dealer);
  check("   at the branch, with no dealer price of its own: its sale price", (await pays(made.wh.id)) === half);
  made.own = { id: await makeBranchLevel(sql, co.id, made.branch.id, made.wholesale.id) };
  await sql`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
      select ${co.id}, i.id, ${made.own.id}, i.base_uom_id, 'MMK', ${half - 1000}, fn_shop_today() from item i where i.id = ${a.id}`;
  check("   at the branch: the branch's own dealer price", (await pays(made.wh.id)) === half - 1000);
  check("   and elsewhere still the company's", (await pays(home.id)) === dealer);
  check("   a product the branch has not priced: the sale price", (await pays(made.wh.id, b)) === b.price);
  const member = await posCustomerAction(made.cust.id, made.wh.id);
  check("   the POS reprices a dealer the same way", member?.prices?.[a.id] === half - 1000 && (await posCustomerAction(made.cust.id, home.id))?.prices?.[a.id] === dealer, JSON.stringify(member?.prices?.[a.id]));

  // 8–9 -------------------------------------------------------------------
  const levels = await sql`select id, code, name, branch_id, of_level_id, not_at from price_level where company_id = ${co.id}
      order by id = fn_default_price_level(${co.id}) desc, sort_order, code`;
  const places = await sql`select id, fn_location_branch(id) as branch from location where company_id = ${co.id} and is_stock_location`;
  const prices = await sql`select * from (select distinct on (item_id, price_level_id, uom_id) item_id, price_level_id, uom_id, price from item_price
      where company_id = ${co.id} and valid_from <= fn_shop_today() order by item_id, price_level_id, uom_id, valid_from desc) x where price is not null`;
  const agree = async (lv) => {
    let n = 0, wrong = 0, others = 0;
    for (const p of places) for (const l of [null, ...lv]) {
      const [{ c }] = await sql`select fn_price_chain(${co.id}, ${p.id}, ${l?.id ?? null}::uuid) as c`;
      const mine = priceChain(lv, p.branch, l?.id ?? null); n++;
      if ([...new Set(c)].join() !== mine.join()) wrong++;
      if (c.some((id) => { const x = lv.find((y) => y.id === id); return x?.branch_id && x.branch_id !== p.branch; })) others++;
    }
    return { n, wrong, others };
  };
  const same = await agree(levels);
  check("9. the forms and the database look in the same lists, in the same order", same.wrong === 0 && same.n > 6, JSON.stringify(same));
  check("   never in another branch's", same.others === 0);
  const sample = await sql`select i.id, i.base_uom_id, p.uom_id as pack, p.factor::float as factor from item i left join v_item_pack p on p.item_id = i.id
      where i.company_id = ${co.id} and exists (select 1 from item_price ip where ip.item_id = i.id) order by (i.id = ${a.id}) desc, p.uom_id is null, i.code limit 60`;
  let units = 0, off = 0;
  for (const p of places) for (const l of [null, ...levels.filter((x) => !x.branch_id)]) {
    const chain = priceChain(levels, p.branch, l?.id ?? null);
    const rows = await sql`select w.item, w.uom, fn_price_at(w.item, w.uom, ${chain}::uuid[])::float as price, fn_price_at(w.item, i.base_uom_id, ${chain}::uuid[])::float as piece
        from unnest(${sample.map((x) => x.id)}::uuid[], ${sample.map((x) => x.pack ?? x.base_uom_id)}::uuid[]) with ordinality w(item, uom, n) join item i on i.id = w.item order by w.n`;
    rows.forEach((r, n) => {
      const x = sample[n], f = x.pack ? x.factor : 1, want = r.price ?? (r.piece == null ? null : Number((r.piece * f).toFixed(2)));
      if (want == null) return;   // nothing in the chain: the form may still offer another company level's
      units++; if (chainPrice(prices, x, levels, chain, x.pack, f) !== want) off++;
    });
  }
  check("   and name the same price for every unit", units > 20 && off === 0, `${units} checked, ${off} differ`);
  await sql`update price_level set not_at = array[${made.branch.id}]::uuid[] where id = ${made.wholesale.id}`;
  check("8. unticked at the branch: a dealer pays its sale price there, the dealer price elsewhere", (await pays(made.wh.id)) === half && (await pays(home.id)) === dealer);
  const un = levels.map((l) => (l.id === made.wholesale.id ? { ...l, not_at: [made.branch.id] } : l));
  check("   and the invoice there does not offer it", !levelsAt(un, made.branch.id).some((l) => l.id === made.wholesale.id) && levelsAt(un, null).some((l) => l.id === made.wholesale.id) && (await agree(un)).wrong === 0);
  await sql`update price_level set not_at = '{}' where id = ${made.wholesale.id}`;

  // 6 ---------------------------------------------------------------------
  const blocked = await sql`delete from price_level where id = ${made.wholesale.id}`.then(() => false, (e) => e.code === "23503");
  check("6. a level a branch has prices for cannot be deleted", blocked);

  // 7 ---------------------------------------------------------------------
  const homeBranch = await priceHome(sql, co.id);
  check("7. the branch the company's prices are kept at is one without its own, and its list is the company's",
    homeBranch !== made.branch.id && (await branchLevel(sql, co.id, homeBranch, retail)) === retail);
  const who = (role, branchId) => ({ role, branchId, companyId: co.id });
  check("   company-wide admin: every list, and manages lists",
    (await priceListsFor(who("ADMIN", null))) === null && managesPriceLists(who("ADMIN", null)));
  check("   branch admin: their branch's own prices at every level, nothing else",
    !(await notMyPriceLists(who("ADMIN", made.branch.id), [made.level.id, made.own.id])) && (await notMyPriceLists(who("ADMIN", made.branch.id), [retail])));
  check("   branch admin where the company's prices are kept: those, no other branch's",
    !(await notMyPriceLists(who("ADMIN", homeBranch), [retail])) && (await notMyPriceLists(who("ADMIN", homeBranch), [made.level.id])));
  check("   a branch admin does not manage the lists themselves", !managesPriceLists(who("ADMIN", made.branch.id)));
  // Who is sent whose prices (lib/branch-scope.ts levelSeen): their own branch's and the company's.
  const { levelSeen } = await import("../lib/branch-scope.ts");
  const { sql: app } = await import("../lib/db.ts");
  const sees = async (seen) => new Set((await app`select pl.id from price_level pl where pl.company_id = ${co.id} and ${levelSeen(seen)}`).map((r) => r.id));
  const [all, theirs, other, none] = [await sees(null), await sees([made.branch.id]), await sees([homeBranch]), await sees([])];
  check("   their own branch's prices are sent, another branch's never, no branch set: the company's only",
    all.has(made.level.id) && theirs.has(made.level.id) && theirs.has(retail) && !other.has(made.level.id) && !none.has(made.level.id) && none.has(retail));
  check("   manager and inventory change no price",
    (await notMyPriceLists(who("MANAGER", null), [retail])) && (await notMyPriceLists(who("INVENTORY", homeBranch), [retail])));
} catch (e) {
  bad++; console.log("  ERROR", e.message);
} finally {
  const ids = [made.level?.id, made.own?.id, made.wholesale?.id].filter(Boolean);
  if (made.cust) await sql`delete from business_partner where id = ${made.cust.id}`;
  if (made.wh) await sql`delete from location where id = ${made.wh.id} or parent_id = ${made.wh.id}`;
  if (made.priced.length) await sql`delete from item_price where item_id = any(${made.priced})`;
  if (ids.length) { await sql`delete from item_price where price_level_id = any(${ids})`; await sql`delete from price_level where id = any(${ids}) and branch_id is not null`; await sql`delete from price_level where id = any(${ids})`; }
  if (made.branch) await sql`delete from location where id = ${made.branch.id}`;
  await sql.end();
  const { sql: appSql } = await import("../lib/db.ts");
  await appSql.end();
}
console.log(bad ? `\n  ${bad} FAILED` : "\n  all passed");
process.exit(bad ? 1 : 0);
