// Parts for Service (0309): the Phone shop sells parts to the Service branch, one entry, at the price any customer pays.
//
//   A  one sale: stock moves, the price is the shop's own, what is owed goes up, nothing is income
//   B  refusals: no price, held for somebody, more than there is, twice, an IMEI phone, a plain transfer instead
//   C  paying: part, the rest, never more, one bank account for both, two people at once
//   D  used in a repair: bought once, each shop's earnings add up, the company counts the part once
//   E  a wrong sale: taken back at the price it was sold for, and a payment voided
//   F  what the books, the report and another branch see
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-parts-for-service.mts

import { randomUUID } from "node:crypto";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const { sql } = await import("../lib/db");
await takeTestLock(sql, "test-parts-for-service.mts");
const P = await import("../lib/posting");
const R = await import("../lib/repairs");
const Q = await import("../lib/queries");
const S = await import("../lib/service-sales");
const { sendTransfer } = await import("../lib/transfers");
const { channelsAt } = await import("../lib/payment-channels");
const { todayLocal } = await import("../lib/format");

let bad = 0;
const check = (label: string, ok: unknown, got?: unknown) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const refused = async (f: () => Promise<unknown>) => { try { await f(); return "went through"; } catch (e) { return String((e as Error).message ?? e); } };
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

try {
  const [co] = await sql`select id, name, features from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);
  const day = todayLocal(), tag = String(Date.now() % 100000), tomorrow = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const [who] = await sql`select id from app_user where company_id = ${co.id} limit 1`;
  const u = { companyId: co.id as string, id: (who?.id ?? null) as string };
  const [wh] = await sql`select id, parent_id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active and parent_id is not null order by code limit 1`;
  const place = async (name: string, parent: string | null) => (await sql`insert into location ${sql({ company_id: co.id, code: name + tag, name, parent_id: parent, is_stock_location: !!parent } as never)} returning id`)[0].id as string;
  const svc = await place("Service", null), bench = await place("Service store", svc), other = await place("Other shop", null);
  const [grp] = await sql`select id from item_group where company_id = ${co.id} and not purchase_only and code <> 'SVC' limit 1`, [uom] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const item = async (name: string, more = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: name + tag, serial: name + tag, name, base_uom_id: uom.id, is_stocked: true, ...more })} returning id`)[0].id as string;
  const [retail] = await sql`select fn_default_price_level(${co.id}) as id`;
  const priced = async (id: string, price: number) => { await sql`delete from item_price where item_id = ${id}`; await sql`insert into item_price ${sql({ company_id: co.id, item_id: id, uom_id: uom.id, price_level_id: retail.id, price, currency: "MMK", valid_from: day } as never)}`; };
  const lcd = await item("LCD"), battery = await item("BATTERY"), loose = await item("NOPRICE"), handset = await item("HANDSET", { tracks_serial: true, identity: "IMEI" });
  await priced(lcd, 40000); await priced(battery, 12000); await priced(handset, 500000);
  const [supp] = await sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, ${"PSS" + tag}, 'Parts supplier', true) returning id`;
  await P.postGoodsReceipt({ companyId: co.id, locationId: wh.id, docDate: day, partnerId: supp.id, lines: [{ itemId: lcd, qty: 10, unitCost: 30000 }, { itemId: battery, qty: 4, unitCost: 8000 }, { itemId: loose, qty: 2, unitCost: 1000 }] } as never);

  check("nothing is set up: no branch buys parts", (await S.servicePairs(co.id)).length === 0);
  await sql`update company set features = coalesce(features, '{}'::jsonb) || ${sql.json({ repairs: true, repairs_at: { [svc]: wh.id, [other]: null } })}::jsonb where id = ${co.id}`;
  const pairs = await S.servicePairs(co.id), p = pairs[0];
  check("set up: Service buys from the shop, a branch with its own shelf does not", pairs.length === 1 && p.serviceId === svc && p.toId === bench && p.fromId === wh.id && p.phoneId === (wh.parent_id ?? wh.id), pairs);

  const sell = (lines: { itemId: string; qty: number }[], on = day) => sql.begin((tx) => S.sellToService(tx, u, p, on, lines));
  const pay = (amount: number, c = cash, more = {}) => sql.begin((tx) => S.payForParts(tx, u, p, day, [{ channelId: c.id, amount, ...more }], (k) => k));
  const ways = (await channelsAt(co.id, bench)).filter((c) => c.accountId && !c.requiresReference), cash = ways.find((c) => c.kind === "CASH")!, bank = ways.find((c) => c.kind !== "CASH")!;
  const shelf = async (id = lcd) => { const [r] = await sql`select fn_qty_on_hand(${co.id}, ${id}, ${wh.id})::float as a, fn_qty_on_hand(${co.id}, ${id}, ${bench})::float as b`; return `${r.a}/${r.b}`; };
  const owes = () => S.serviceOwes(co.id, p);
  const sum = async (where: ReturnType<typeof sql>) => Number((await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl join account a on a.id = jl.account_id join location l on l.id = jl.location_id where jl.company_id = ${co.id} and ${where}`)[0].v);
  const profit = () => sum(sql`a.account_type in ('REVENUE', 'EXPENSE', 'COGS')`).then((n) => -n), at = (b: string) => sql`coalesce(l.parent_id, l.id) = ${b}`;
  const moneyAt = (b: string) => sum(sql`${at(b)} and (a.is_cash_account or a.is_bank_account)`), goodsAt = (b: string) => sum(sql`${at(b)} and a.id = fn_stock_account(${co.id}, ${lcd}, ${wh.id})`);

  console.log("\n  A  one sale");
  const before = { profit: await profit(), goods: await goodsAt(p.phoneId) };
  const one = await sell([{ itemId: lcd, qty: 3 }, { itemId: battery, qty: 1 }]);
  const [doc] = await sql`select doc_type, branch_total::float as total, net_total::float as cost, partner_id, transit_location_id as bin from document where id = ${one.id}`;
  check("on Service's shelf at once, with nothing to count in and no purchase", (await shelf()) === "7/3" && !doc.bin && !(await sql`select 1 from document where company_id = ${co.id} and doc_type = 'PURCHASE_INVOICE'`).length, { s: await shelf(), doc });
  check("sold at the price any customer pays: 3 × 40,000 + 12,000", doc.total === 132000 && doc.cost === 98000 && (await owes()) === 132000, { doc, o: await owes() });
  check("the books keep it at cost: no income, and the stock changed branch", near(await profit(), before.profit) && near(before.goods - (await goodsAt(p.phoneId)), 98000) && near(await goodsAt(svc), 98000), { g: await goodsAt(svc) });
  await priced(lcd, 45000);
  check("a new price does not touch what was sold", (await owes()) === 132000);
  await sell([{ itemId: lcd, qty: 1 }]); await priced(lcd, 40000);
  check("  and the next sale is at the new one", (await owes()) === 177000, await owes());

  console.log("\n  B  refusals");
  check("no price: refused, saying what to do", /no sale price for NOPRICE/.test(await refused(() => sell([{ itemId: loose, qty: 1 }]))) && (await shelf(loose)) === "2/0");
  check("more than there is", /Not enough LCD: 7 PCS needed, 6 on hand/.test(await refused(() => sell([{ itemId: lcd, qty: 7 }]))), await refused(() => sell([{ itemId: lcd, qty: 7 }])));
  check("an IMEI phone is no part", /IMEI/.test(await refused(() => sell([{ itemId: handset, qty: 1 }]))));
  check("one part on two lines, none at all, and a day to come", /twice/.test(await refused(() => sell([{ itemId: lcd, qty: 1 }, { itemId: lcd, qty: 1 }]))) && /at least one/.test(await refused(() => sell([]))) && /after today/.test(await refused(() => sell([{ itemId: lcd, qty: 1 }], tomorrow))) && /quantity/.test(await refused(() => sell([{ itemId: lcd, qty: -1 }]))));
  const way = (itemId: string) => sql.begin((tx) => sendTransfer(tx, { mine: null, companyId: co.id, fromLocationId: wh.id, toLocationId: bench, docDate: day, lines: [{ itemId, qty: 1 }] }));
  check("a plain transfer to Service would owe nothing, so it is pointed here", /Parts for Service/.test(await refused(() => way(lcd))), await refused(() => way(lcd)));
  const offered = await S.partsToSell(co.id, p);
  check("offered: what is free, with its price, and no phone", offered.find((x) => x.id === lcd)?.free === 6 && offered.find((x) => x.id === lcd)?.price === 40000 && offered.find((x) => x.id === loose)?.price === null && !offered.some((x) => x.id === handset), offered);
  const key = randomUUID(), twice = await Promise.all([1, 2].map(() => R.once(co.id, key, (tx) => S.sellToService(tx, u, p, day, [{ itemId: battery, qty: 1 }]))));
  check("pressed twice: sold once", twice.filter(Boolean).length === 1 && (await owes()) === 189000 && (await shelf(battery)) === "2/2", { o: await owes(), b: await shelf(battery) });

  console.log("\n  C  paying");
  const m0 = [await moneyAt(svc), await moneyAt(p.phoneId)];
  await pay(100000);
  check("part paid: the money leaves Service and is the shop's", (await owes()) === 89000 && near(await moneyAt(svc), m0[0] - 100000) && near(await moneyAt(p.phoneId), m0[1] + 100000), { o: await owes() });
  check("never more than is owed", /owes 89,000/.test(await refused(() => pay(89001))) && /how much/.test(await refused(() => pay(0))));
  if (bank) { await pay(9000, bank); check("through one bank account both use: it still counts, and the bank is unchanged", (await owes()) === 80000 && near(await moneyAt(svc), m0[0] - 109000), await owes()); } else await pay(9000);
  const race = await Promise.allSettled([pay(80000), pay(80000)]);
  check("two people pay the same 80,000: once", race.filter((r) => r.status === "fulfilled").length === 1 && (await owes()) === 0, { race, o: await owes() });
  check("  and nothing is left to pay", /owes .* nothing/.test(await refused(() => pay(1))));

  console.log("\n  D  used in a repair");
  const repair = async (parts: { itemId: string; qty: number; price: number }[], fee = 15000) => {
    const t = await sql.begin((tx) => R.takeIn(tx, u, { id: randomUUID(), locationId: bench, partnerId: null, customer: { name: "Repair " + randomUUID().slice(0, 6), phone: "09 88" + Math.floor(Math.random() * 1e8) }, tenders: [], device: "OPPO", colour: "", imei: "", damage: ["SCREEN"], problem: "", leftWith: [], warranty: "NO", note: "", technician: "" } as never, (k) => k));
    await sql.begin((tx) => R.saveCharge(tx, co.id, t.id, { fee, parts }));
    return { id: t.id, bill: () => sql.begin((tx) => R.settleRepair(tx, u, { ticketId: t.id, finish: true, take: true, tenders: [{ channelId: cash.id, amount: fee + parts.reduce((n, x) => n + x.qty * x.price, 0) }] } as never, (k) => k)) };
  };
  const report = async (b?: string) => (await Q.getServiceSales(co.id, day, day, b)).shared[0];
  const r0 = await report(); check("sold, and nothing repaired yet", r0.sold === 189000 && r0.cost === 30000 * 4 + 8000 * 2 && r0.owes === 0 && r0.used === 0, r0);
  const shelfJob = await repair([{ itemId: battery, qty: 1, price: 20000 }]);
  await shelfJob.bill();
  let r = await report();
  check("from its own shelf: not bought again, and it cost Service what it paid", r.sold === 189000 && (await owes()) === 0 && r.used === 12000 && r.usedCost === 8000, r);
  check("  Service earned its fee and the 8,000 extra", near(r.fee + r.parts - r.used - (r.allCost - r.usedCost), 23000), r);
  const p0 = await profit(), shelf0 = await shelf();
  const job = await repair([{ itemId: lcd, qty: 5, price: 55000 }]); const waits = await owes();
  await job.bill(); r = await report();
  check("its shelf has 4, so 5 are bought from the shop as the repair is billed", shelf0 === "6/4" && waits === 0 && (await owes()) === 200000 && (await shelf()) === "1/4", { shelf0, waits, o: await owes(), s: await shelf() });
  const phoneEarned = r.sold - r.cost, serviceEarned = r.fee + r.parts - r.used - (r.allCost - r.usedCost), stock = { a: 4 * 30000 + 8000, paid: 3 * 40000 + 45000 + 12000 };
  check("the two shops' earnings are the company's profit, and what is in parts Service has not used", near(phoneEarned + serviceEarned, (await profit()) - before.profit + (stock.paid - stock.a)), { phoneEarned, serviceEarned, profit: (await profit()) - before.profit });
  check("the company counted the customer's money once", near((await profit()) - p0, 15000 + 5 * 25000), (await profit()) - p0);
  const own = await item("OWNBUY"); await priced(own, 9000);
  await P.postGoodsReceipt({ companyId: co.id, locationId: bench, docDate: day, partnerId: supp.id, lines: [{ itemId: own, qty: 1, unitCost: 5000 }] } as never);
  const was = await report(); await (await repair([{ itemId: own, qty: 1, price: 9000 }], 0)).bill(); r = await report();
  check("a part Service bought from a supplier itself owes the shop nothing", r.used === was.used && r.unpriced === 0 && near(r.allCost - was.allCost, 5000) && (await owes()) === 200000, { was, r });

  console.log("\n  E  a wrong sale");
  await priced(lcd, 41000); const late = await sell([{ itemId: lcd, qty: 1 }]); await priced(lcd, 50000);
  const back = (id: string, lines: { lineId: string; qty: number }[], on = day) => sql.begin((tx) => S.takePartsBack(tx, u, p, id, on, lines));
  const g0 = [await goodsAt(p.phoneId), await goodsAt(svc)], rep = await report(), [l] = await S.saleLeft(co.id, p, late.id);
  check("sold one more: 5 at Service", (await shelf()) === "0/5" && (await owes()) === 241000 && l.left === 1 && l.price === 41000, { s: await shelf(), l });
  check("voiding it would leave the part where it is, so it is refused and points to Take back", /Take them back on Parts for Service/.test(await refused(() => P.voidDocument({ documentId: late.id, reason: "wrong part" } as never))));
  check("more than was sold, before it was sold, another sale's line", /1 PCS of .* can come back/.test(await refused(() => back(late.id, [{ lineId: l.lineId, qty: 2 }]))) && /cannot be before/.test(await refused(() => back(late.id, [{ lineId: l.lineId, qty: 1 }], "2000-01-01"))) && /not on/.test(await refused(() => back(late.id, [{ lineId: randomUUID(), qty: 1 }]))));
  const both = await Promise.allSettled([1, 2].map(() => back(late.id, [{ lineId: l.lineId, qty: 1 }])));
  check("taken back, by two people at once: once, at the price it was sold for", both.filter((x) => x.status === "fulfilled").length === 1 && (await owes()) === 200000 && (await shelf()) === "1/4" && near((await goodsAt(p.phoneId)) - g0[0], 30000) && near(g0[1] - (await goodsAt(svc)), 30000), { both, o: await owes(), s: await shelf() });
  const rep2 = await report(); check("  and off what the shop sold and earned", rep.sold - rep2.sold === 41000 && near(rep.cost - rep2.cost, 30000), { rep, rep2 });
  const [first] = await S.saleLeft(co.id, p, one.id); await back(one.id, [{ lineId: first.lineId, qty: 2 }]);
  check("two of three from the first sale: the third can still come back", (await S.saleLeft(co.id, p, one.id)).find((x) => x.lineId === first.lineId)?.left === 1 && (await owes()) === 120000, await S.saleLeft(co.id, p, one.id));
  await priced(lcd, 40000); await sell([{ itemId: lcd, qty: 2 }]);
  const spare = (await S.saleLeft(co.id, p, one.id)).find((x) => x.itemId === battery)!; await sell([{ itemId: battery, qty: 1 }]);
  const held = await repair([{ itemId: battery, qty: 2, price: 20000 }]);
  check("kept for a repair at Service: it cannot come back", /At Service: .*/.test(await refused(() => back(one.id, [{ lineId: spare.lineId, qty: 1 }]))), await shelf(battery));
  await sql.begin((tx) => R.settleRepair(tx, u, { ticketId: held.id, finish: true, notRepaired: true, take: true, tenders: [] } as never, (k) => k));
  const fresh = (await sql`select d.id from document d join document_line l on l.document_id = d.id where d.company_id = ${co.id} and d.branch_total = 12000 and l.item_id = ${battery} order by d.created_at desc limit 1`)[0].id as string;
  await back(fresh, [{ lineId: (await S.saleLeft(co.id, p, fresh))[0].lineId, qty: 1 }]);
  await pay(50000); const [paid] = await sql`select id from document where company_id = ${co.id} and doc_type = 'CASH_TRANSFER' and branch_total = 50000 and status = 'POSTED'`;
  await P.voidDocument({ documentId: paid.id, reason: "typed twice" } as never);
  check("a voided payment is owed again", (await owes()) === 200000, await owes());

  console.log("\n  F  what each side sees");
  const book = await S.serviceBook(co.id, p), live = book.reduce((n, x) => n + (x.paid ? -x.amount : x.amount), 0);
  check("the list adds up to what is owed, and names the repair", live === 200000 && book.some((x) => /^RJ-/.test(x.reference ?? "")) && book.some((x) => x.what === "3 LCD, 1 BATTERY" && x.left) && book.some((x) => x.amount === -41000) && book.find((x) => x.id === late.id)?.left === false, book);
  const phoneSide = await report(p.phoneId), serviceSide = await report(svc);
  check("the shop's own report shows what it sold, without Service's side", phoneSide.sold === serviceSide.sold && !phoneSide.seen && serviceSide.seen, { phoneSide, serviceSide });
  check("another branch sees none of it", !(await report(other)));
  const off = await sql`select * from v_check_unbalanced_entries limit 3`, mix = await sql`select * from v_check_inventory_reconciliation where company_id = ${co.id} and abs(difference) > 0.02`;
  check("every entry balances, and the stock agrees with the ledger", !off.length && !mix.length, { off, mix });
} catch (e) {
  bad++; console.error(e);
} finally {
  await releaseTestLock(sql); await sql.end();
}
console.log(bad ? `\n${bad} FAILED` : "\nall passed");
process.exit(bad ? 1 : 0);
