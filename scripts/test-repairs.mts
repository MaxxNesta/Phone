// Repairs (0304): a phone taken in, finished, paid and handed back.
//
//   A  taking in: the customer found by phone, one ticket for two presses
//   B  what counts as income: paid and not picked up, not paid, paid before it is finished, taken home to pay later
//   C  parts: kept for the repair, refused to others, sold at the price agreed, cost taken out once
//   D  deposits: given back when too much or not repaired, not offered to other invoices while the phone is here
//   E  voided, corrected, undone
//   F  pressed twice, and two people at once
//   G  what each branch sees, and the figures on the list
//   H  Service Income in Profit and Loss, and the sales report by service
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-repairs.mts

import { randomUUID } from "node:crypto";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const { sql } = await import("../lib/db");
await takeTestLock(sql, "test-repairs.mts");
const P = await import("../lib/posting");
const R = await import("../lib/repairs");
const Q = await import("../lib/queries");
const { repairMoney, repairState } = await import("../lib/repair-rules");
const { reservedProblem } = await import("../lib/reserved-guard");
const { channelsAt } = await import("../lib/payment-channels");
const { partnerByPhone } = await import("../lib/new-customer");
const { planVoid } = await import("../lib/void");
const { todayLocal } = await import("../lib/format");

let bad = 0;
const check = (label: string, ok: unknown, got?: unknown) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const refused = async (f: () => Promise<unknown>) => { try { await f(); return "went through"; } catch (e) { return String((e as Error).message ?? e); } };
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);

  const day = todayLocal(), tag = String(Date.now() % 100000);
  const later = new Date(Date.parse(`${day}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const [who] = await sql`select id from app_user where company_id = ${co.id} limit 1`;
  const u = { companyId: co.id as string, id: (who?.id ?? null) as string };
  const [wh] = await sql`select id, parent_id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active and parent_id is not null order by code limit 1`;
  const [grp] = await sql`select id from item_group where company_id = ${co.id} and not purchase_only and code <> 'SVC' limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const item = async (name: string, more = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: name + tag, serial: name + tag, name, base_uom_id: uom.id, is_stocked: true, ...more })} returning id`)[0].id as string;
  const screen = await item("SCREEN"), battery = await item("BATTERY"), handset = await item("HANDSET", { tracks_serial: true, identity: "IMEI" });
  const [supp] = await sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, ${"RJS" + tag}, 'Parts supplier', true) returning id`;
  await P.postGoodsReceipt({ companyId: co.id, locationId: wh.id, docDate: day, partnerId: supp.id, lines: [{ itemId: screen, qty: 5, unitCost: 60000 }, { itemId: battery, qty: 2, unitCost: 8000 }] } as never);
  const pay = (await channelsAt(co.id, wh.id)).filter((c) => c.accountId && !c.requiresReference);
  const cash = pay.find((c) => c.kind === "CASH")!, bank = pay.find((c) => c.kind !== "CASH")!;
  const by = (amount: number, c = cash) => ({ channelId: c.id, amount });
  const tr = (k: string) => k;

  const sum = async (where: ReturnType<typeof sql>) => Number((await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl join account a on a.id = jl.account_id where jl.company_id = ${co.id} and ${where}`)[0].v);
  const role = (r: string) => sum(sql`a.id = fn_system_account(${co.id}, ${r})`);
  const income = async () => -(await sum(sql`a.code like '4%'`));
  const deposits = async () => -(await role("CUSTOMER_ADVANCE"));
  const owedToUs = () => sum(sql`a.subledger = 'CUSTOMER'`);
  const books = async () => ({ income: await income(), deposits: await deposits(), owed: await owedToUs() });
  const moved = async (f: () => Promise<unknown>) => { const a = await books(); await f(); const b = await books(); return { income: b.income - a.income, deposits: b.deposits - a.deposits, owed: b.owed - a.owed }; };
  const is = (m: { income: number; deposits: number; owed: number }, i: number, d: number, o: number) => near(m.income, i) && near(m.deposits, d) && near(m.owed, o);
  const ties = async (what: string) => {
    const off = await sql`select * from v_check_unbalanced_entries limit 3`, mix = await sql`select * from v_check_inventory_reconciliation where company_id = ${co.id} and abs(difference) > 0.02`;
    const open = Number((await sql`select coalesce(sum(outstanding), 0)::float as v from v_open_item where company_id = ${co.id} and doc_type = 'SALES_INVOICE'`)[0].v);
    const adv = Number((await sql`select coalesce(sum(available), 0)::float as v from v_partner_advance where company_id = ${co.id} and doc_type = 'CUSTOMER_RECEIPT'`)[0].v);
    const b = await books();
    check(`${what}: every entry balances, and customers, deposits and stock agree with the ledger`, !off.length && !mix.length && near(open, b.owed) && near(adv, b.deposits), { off, mix, open, adv, b });
  };

  const phone = { device: "OPPO A78", colour: "Black", imei: "", damage: ["SCREEN"], problem: "Fell down", leftWith: ["SIM"], warranty: "NO" as const, note: "" };
  let n = 0;
  const intake = (more = {}) => ({ ...phone, id: randomUUID(), locationId: wh.id as string, partnerId: null, customer: { name: `Repair customer ${++n}`, phone: `09 77${tag.padStart(5, "0")}${n}` }, tenders: [], ...more });
  const take = async (more = {}) => { const i = intake(more); return sql.begin((tx) => R.takeIn(tx, u, i as never, tr)); };
  const price = (id: string, fee: number, parts: { itemId: string; qty: number; price: number }[] = []) => sql.begin((tx) => R.saveCharge(tx, co.id, id, { fee, parts }));
  const settle = (id: string, s: object) => sql.begin((tx) => R.settleRepair(tx, u, { ticketId: id, tenders: [], ...s } as never, tr));
  const undo = (id: string) => sql.begin((tx) => R.undoStep(tx, co.id, id));
  const see = async (id: string) => (await R.getRepair(co.id, id, null))!;

  console.log("\n  A  taking in");
  const first = intake({ customer: { name: "Ma Hnin", phone: "09 555 0" + tag } });
  const a1 = await sql.begin((tx) => R.takeIn(tx, u, first as never, tr)), a2 = await sql.begin((tx) => R.takeIn(tx, u, first as never, tr));
  check("pressed twice is one ticket", a1.id === a2.id && a1.no === a2.no && /^RJ-\d{4}$/.test(a1.no), { a1, a2 });
  const found = await partnerByPhone(sql, co.id, "+95 9 5550" + tag);
  check("the customer is found by the phone number, however it is written", found?.name === "Ma Hnin", found);
  check("the same number is not saved as a second customer", /already belongs to Ma Hnin/.test(await refused(() => take({ customer: { name: "Somebody", phone: "095550" + tag } }))));
  const a3 = await take({ customer: null, partnerId: found!.id });
  check("the next ticket takes the next number", Number(a3.no.slice(3)) === Number(a1.no.slice(3)) + 1, { a1, a3 });
  check("no phone name is refused, and nothing is saved", /which phone/.test(await refused(() => take({ device: "" }))) && !(await sql`select 1 from business_partner where name = ${`Repair customer ${n}`}`).length);
  check("no customer is refused", /phone number/.test(await refused(() => take({ customer: null }))));
  check("a new ticket is being repaired, with nothing to pay", (({ state, left, back }) => state === "REPAIRING" && left === 0 && back === 0)(await see(a1.id)));

  console.log("\n  B  what counts as income");
  let t = (await take()).id; await price(t, 25000);
  let m = await moved(() => settle(t, { finish: true, tenders: [by(25000)] }));
  check("repaired and paid, still here: income today", is(m, 25000, 0, 0), m);
  check("  and it waits as ready, paid", (await see(t)).state === "READY_PAID" && (await see(t)).invoice, await see(t));
  m = await moved(() => settle(t, { take: true })); check("  picking it up changes no money", is(m, 0, 0, 0) && (await see(t)).state === "DONE", m);

  t = (await take()).id; await price(t, 25000);
  m = await moved(() => settle(t, { finish: true })); check("repaired and not paid: no income, nothing owed", is(m, 0, 0, 0) && (await see(t)).state === "READY_UNPAID" && !(await see(t)).invoice, m);
  m = await moved(() => settle(t, { tenders: [by(10000)] })); check("  part of the price waits as a deposit", is(m, 0, 10000, 0) && (await see(t)).left === 15000, m);
  m = await moved(() => settle(t, { tenders: [by(15000)] })); check("  the rest paid: all of it is income", is(m, 25000, -10000, 0) && (await see(t)).state === "READY_PAID" && (await see(t)).held === 0, { m, s: await see(t) });

  m = await moved(async () => { t = (await take({ tenders: [by(20000), by(5000, bank)] })).id; });
  check("paid before it is finished: a deposit, by two payment methods", is(m, 0, 25000, 0) && (await see(t)).held === 25000, m);
  await price(t, 25000);
  m = await moved(() => settle(t, { finish: true })); check("  finished: income that day, the deposit used up", is(m, 25000, -25000, 0) && (await see(t)).state === "READY_PAID", m);

  t = (await take({ tenders: [by(5000)] })).id; await price(t, 25000);
  check("taken home without paying needs a day", /Choose the day/.test(await refused(() => settle(t, { finish: true, take: true }))) && (await see(t)).state === "REPAIRING");
  m = await moved(() => settle(t, { finish: true, take: true, tenders: [by(8000)], dueDate: later }));
  check("taken home to pay later: income, and the rest is owed", is(m, 25000, -5000, 12000) && (await see(t)).left === 12000 && (await see(t)).state === "DONE", { m, s: await see(t) });
  const [inv] = await sql`select payment_type, to_char(due_date, 'YYYY-MM-DD') as due, memo, reference, posted_by_id from document where id = ${(await see(t)).invoice!.id}`;
  check("  on credit until the day promised, named after the repair", inv.payment_type === "CREDIT" && inv.due === later && /^Repair RJ-/.test(inv.memo) && inv.posted_by_id === u.id, inv);
  check("more than is left is refused", /12,000 left to pay/.test(await refused(() => settle(t, { tenders: [by(13000)] }))));
  m = await moved(() => settle(t, { tenders: [by(12000, bank)] })); check("  paid later on the ticket", is(m, 0, 0, -12000) && (await see(t)).left === 0, m);
  check("handing over an unfinished phone is refused", /finished first/.test(await refused(async () => settle((await take()).id, { take: true }))));
  t = (await take()).id; m = await moved(() => settle(t, { finish: true, take: true }));
  check("nothing charged: no invoice, and it can go home", is(m, 0, 0, 0) && (await see(t)).state === "DONE" && !(await see(t)).invoice, m);
  await ties("after all of these");

  console.log("\n  C  parts");
  const [buyer] = await sql`insert into business_partner (company_id, code, name, is_customer) values (${co.id}, ${"RJB" + tag}, 'Counter buyer', true) returning id`;
  await sql`insert into volume_discount (company_id, code, name, basis, min_value, discount_pct, valid_from) values (${co.id}, ${"RJV" + tag}, 'Everything 10%', 'AMOUNT', 1, 10, '2026-01-01')`.catch(() => null);
  const c1 = await take(), c2 = await take();
  await price(c1.id, 25000, [{ itemId: screen, qty: 4, price: 85000 }]);
  const sell = (qty: number) => sql.begin((tx) => reservedProblem(tx, co.id, wh.id, [{ itemId: screen, qty }]));
  check("the parts are kept for it: 1 of 5 screens is free", (await sell(1)) === null && new RegExp(`1 free here.*${c1.no}`).test((await sell(2)) ?? ""), await sell(2));
  check("another repair cannot take them either", new RegExp(c1.no).test(await refused(() => price(c2.id, 0, [{ itemId: screen, qty: 2, price: 85000 }]))));
  check("its own list can still go down and up", (await refused(async () => { await price(c1.id, 25000, [{ itemId: screen, qty: 1, price: 85000 }]); await price(c1.id, 25000, [{ itemId: screen, qty: 5, price: 85000 }]); })) === "went through");
  check("more than is on the shelf is refused", /Not enough SCREEN: 6 PCS needed, 5 on hand/.test(await refused(() => price(c1.id, 25000, [{ itemId: screen, qty: 6, price: 85000 }]))));
  check("a phone with an IMEI is not a part", /IMEI/.test(await refused(() => price(c1.id, 0, [{ itemId: handset, qty: 1, price: 1 }]))));
  await price(c1.id, 25000, [{ itemId: screen, qty: 1, price: 85000 }]);
  check("the ticket shows how many it could have", (await see(c1.id)).parts[0].free === 5, (await see(c1.id)).parts);
  m = await moved(() => settle(c1.id, { finish: true, take: true, tenders: [by(60000), by(50000, bank)] }));
  check("sold at the price agreed, whatever discounts there are", is(m, 110000, 0, 0), m);
  const c = await see(c1.id);
  const [out] = await sql`select coalesce(sum(qty), 0)::float as q, coalesce(sum(total_cost), 0)::float as v from stock_movement where document_id = ${c.invoice!.id}`;
  check("one screen left the shelf at its cost, and nothing is kept any more", out.q === -1 && out.v === -60000 && (await sell(4)) === null && !(await sql`select 1 from v_repair_part_held where ticket_id = ${c1.id}`).length, out);
  const [fee] = await sql`select a.code from document_line dl join item i on i.id = dl.item_id join journal_line jl on jl.journal_entry_id = ${sql`(select journal_entry_id from document where id = ${c.invoice!.id})`} join account a on a.id = jl.account_id
     where dl.document_id = ${c.invoice!.id} and i.code = 'REPAIR-FEE' and jl.base_amount = -25000`;
  check("the repair fee goes to its own income line, beside Sales", fee?.code === "4150", fee);
  check("the price is closed once there is an invoice", /Correct it there/.test(await refused(() => price(c1.id, 1))));
  await price(c2.id, 0, [{ itemId: battery, qty: 1, price: 0 }]);
  check("parts for nothing are asked about", /Put a price on them/.test(await refused(() => settle(c2.id, { finish: true }))));
  await price(c2.id, 5000, [{ itemId: battery, qty: 1, price: 0 }]);
  m = await moved(() => settle(c2.id, { finish: true, tenders: [by(5000)] })); check("a part inside the fee is fine", is(m, 5000, 0, 0), m);
  await ties("after the parts");

  console.log("\n  D  deposits");
  const d1 = (await take({ tenders: [by(50000)] })).id, who1 = (await see(d1)).customer.id;
  const offered = async () => (await Q.getAdvanceTotals(co.id, "CUSTOMER_RECEIPT"))[who1] ?? 0;
  check("not offered to another invoice while the phone is here", (await offered()) === 0, await offered());
  check("no money goes back before it is finished", /before giving money back/.test(await refused(() => settle(d1, { back: by(1000) }))));
  await price(d1, 30000);
  m = await moved(() => settle(d1, { finish: true })); check("50,000 left for 30,000: 20,000 to give back", is(m, 30000, -30000, 0) && (await see(d1)).back === 20000, { m, s: await see(d1) });
  check("not more than that", /Only 20,000/.test(await refused(() => settle(d1, { back: by(20001) }))));
  m = await moved(() => settle(d1, { back: by(5000) })); check("  some of it", is(m, 0, -5000, 0) && (await see(d1)).back === 15000, m);
  m = await moved(() => settle(d1, { take: true, back: by(15000) })); check("  the rest as it is picked up", is(m, 0, -15000, 0) && (await see(d1)).back === 0 && (await offered()) === 0, m);
  const [rc] = await sql`select id from document where repair_id = ${d1} and doc_type = 'CUSTOMER_RECEIPT'`;
  const led = await Q.getAdvanceLedger(co.id, "CUSTOMER");
  const row = led.find((r) => r.id === rc.id)!;
  check("the Advances page shows where that 50,000 went", row.remaining === 0 && row.applied === 50000 && row.applications.map((x) => x.amount).sort().join() === "15000,30000,5000", row);

  const d2 = (await take({ tenders: [by(10000), by(7000, bank)] })).id; await price(d2, 40000, [{ itemId: screen, qty: 1, price: 85000 }]);
  m = await moved(() => settle(d2, { finish: true, notRepaired: true })); check("not repaired: nothing charged, all of it to give back", is(m, 0, 0, 0) && (await see(d2)).back === 17000 && (await see(d2)).total === 0, { m, s: await see(d2) });
  check("  and its parts are free again", !(await sql`select 1 from v_repair_part_held where ticket_id = ${d2}`).length);
  m = await moved(() => settle(d2, { take: true, back: by(17000) })); check("  given back from both receipts", is(m, 0, -17000, 0), m);
  const d3 = (await take({ tenders: [by(9000)] })).id, who3 = (await see(d3)).customer.id; await settle(d3, { finish: true, notRepaired: true, take: true });
  check("money left behind stays on their account for the next invoice", (await Q.getAdvanceTotals(co.id, "CUSTOMER_RECEIPT"))[who3] === 9000);
  await ties("after the deposits");

  console.log("\n  E  voided, corrected, undone");
  const e1 = (await take({ tenders: [by(20000)] })).id; await price(e1, 25000, [{ itemId: screen, qty: 1, price: 85000 }]);
  await settle(e1, { finish: true, tenders: [by(90000)] });
  let bill = (await see(e1)).invoice!;
  check("a finished step with an invoice cannot be undone", /Void it first/.test(await refused(() => undo(e1))));
  const lines = (await sql`select item_id as "itemId", base_qty::float as qty, gross_amount::float as amount from document_line where document_id = ${bill.id} order by line_no`) as unknown as { itemId: string; qty: number; amount: number }[];
  const e1who = (await see(e1)).customer.id;
  m = await moved(() => P.amendInvoice({ companyId: co.id, documentId: bill.id, reason: "agreed less", invoice: { companyId: co.id, partnerId: e1who, locationId: wh.id, docDate: day, dueDate: day, paymentType: "CREDIT", priceIncludesTax: true, agreedPrices: true,
    lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.qty === 1 && l.amount === 25000 ? 22000 : l.amount / l.qty })) } } as never));
  let s = await see(e1);
  check("corrected: the repair follows the new version, and the deposit stays on it", s.invoice!.id !== bill.id && s.invoice!.no === bill.no && s.total === 107000 && s.left === 0 && s.back === 3000 && is(m, -3000, 3000, 0), { m, s });
  bill = s.invoice!;
  const plan = await planVoid(bill.id);
  check("one void takes it all back", plan.canVoid, plan.blockers);
  m = await moved(() => P.voidDocument({ documentId: bill.id, reason: "test", goodsBack: true } as never));
  s = await see(e1);
  check("voided: the deposit is theirs again, the rest is undone, the screen is kept for it", is(m, -107000, 17000, 0) && s.state === "READY_UNPAID" && s.held === 20000 && s.left === 90000 && !s.invoice && (await sql`select qty::float as q from v_repair_part_held where ticket_id = ${e1}`)[0]?.q === 1, { m, s });
  await undo(e1); check("then the step can be undone", (await see(e1)).state === "REPAIRING");
  check("and there is nothing more to undo", /no step to undo/.test(await refused(() => undo(e1))));
  await price(e1, 15000, [{ itemId: screen, qty: 1, price: 85000 }]); await settle(e1, { finish: true, take: true, tenders: [by(80000)] });
  check("finished again at the new price", (await see(e1)).total === 100000 && (await see(e1)).state === "DONE");
  await undo(e1); check("picked up by mistake: paid, so it is just put back", (await see(e1)).state === "READY_PAID" && (await see(e1)).invoice);
  await ties("after the corrections");

  console.log("\n  F  pressed twice");
  t = (await take()).id; await price(t, 30000); const key = randomUUID();
  const press = () => R.once(co.id, key, (tx) => R.settleRepair(tx, u, { ticketId: t, finish: true, tenders: [by(30000)] }, tr));
  m = await moved(async () => { const r = await Promise.all([press(), press(), press()]); check("three at once: one is done, two are told so", r.filter(Boolean).length === 1, r); });
  check("  one invoice, one payment", is(m, 30000, 0, 0), m);
  t = (await take()).id; await price(t, 30000);
  const two = await Promise.all([1, 2].map(() => refused(() => settle(t, { finish: true, tenders: [by(30000)] }))));
  check("two people taking the same money: the second is told nothing is left", two.filter((x) => x === "went through").length === 1 && two.some((x) => /Nothing is left/.test(x)), two);
  const nos = (await Promise.all([1, 2, 3].map(() => take()))).map((x) => x.no); check("three taken in at once have three numbers", new Set(nos).size === 3, nos);

  console.log("\n  G  what is seen");
  const list = await R.repairList(co.id, null);
  check("the list and the ticket say the same", (await Promise.all(list.map(async (r) => { const x = await see(r.id); return x.state === r.state && near(x.left, r.left) && near(x.back, r.back) && near(x.total, r.charge); }))).every(Boolean), list);
  check("another branch sees none of it", (await R.repairList(co.id, [randomUUID()])).length === 0 && (await R.getRepair(co.id, t, [randomUUID()])) === null && (await R.getRepair(co.id, t, [wh.id])) !== null);
  const ev = (await see(e1)).events.map((e) => e.kind).join(" ");
  check("the steps read in order", ev === "TAKEN_IN DEPOSIT FINISHED INVOICE PAYMENT", ev);
  check("nothing is given back before it is finished, and less than a pya is nothing", repairMoney({ charge: 100, held: 150, owed: null, finished: false, notRepaired: false }).back === 0 && repairState({ finished: true, collected: false, left: 0.001 }) === "READY_PAID");

  console.log("\n  H  services in the reports");
  const booked = async () => { const [r] = await sql`select coalesce(-sum(jl.base_amount) filter (where a.name = 'Service Income (Repairs)'), 0)::float as fee, coalesce(-sum(jl.base_amount) filter (where a.account_type = 'REVENUE'), 0)::float as income,
      coalesce(sum(jl.base_amount) filter (where a.account_type = 'COGS'), 0)::float as cost from journal_line jl join account a on a.id = jl.account_id
     where jl.journal_entry_id in (select d.journal_entry_id from document d left join document s on s.id = coalesce(d.source_document_id, d.reverses_document_id) where coalesce(d.repair_id, s.repair_id) is not null)`; return r as unknown as { fee: number; income: number; cost: number }; };
  const services = async (from = "2000-01-01", to = later) => { const rows = await Q.getServiceSales(co.id, from, to); return { rows, times: rows.reduce((s, r) => s + r.times, 0), fee: rows.reduce((s, r) => s + r.fee, 0), all: rows.reduce((s, r) => s + r.fee + r.parts, 0), cost: rows.reduce((s, r) => s + r.cost, 0) }; };
  const same = async () => { const a = await booked(), b = await services(); return { ok: near(a.fee, b.fee) && near(a.income, b.all) && near(a.cost, b.cost), a, b }; };
  let tie = await same(); check("fees, parts and cost by service are what the books have", tie.ok && tie.b.fee > 0 && tie.b.all > tie.b.fee && tie.b.cost > 0, tie);
  const billed = (await sql`select count(*)::int as n from document where company_id = ${co.id} and doc_type = 'SALES_INVOICE' and repair_id is not null and status = 'POSTED' and reverses_document_id is null`)[0].n;
  check("each repair billed is counted once, however many parts it has", tie.b.times === billed, { times: tie.b.times, billed });
  const h1 = await take({ damage: ["BATTERY", "SCREEN"] }); await price(h1.id, 20000, [{ itemId: screen, qty: 1, price: 90000 }]); await settle(h1.id, { finish: true, take: true, tenders: [by(110000)] });
  const both = async () => (await services()).rows.find((r) => r.kinds.join() === "BATTERY,SCREEN");
  const one = await both(); check("two things wrong with one phone is one service, with its part", one?.times === 1 && one.fee === 20000 && one.parts === 90000 && one.cost === 60000, one);
  const bill2 = (await see(h1.id)).invoice!;
  const [partLine] = await sql`select id from document_line where document_id = ${bill2.id} and item_id = ${screen}`;
  await P.postSalesReturn({ companyId: co.id, locationId: wh.id, docDate: day, partnerId: (await see(h1.id)).customer.id, sourceDocumentId: bill2.id, lines: [{ itemId: screen, qty: 1, unitPrice: 90000, sourceLineId: partLine.id }] } as never);
  tie = await same(); const after = await both(); check("a part brought back comes off that repair, and still agrees with the books", tie.ok && after?.fee === 20000 && near(after.parts, 0) && near(after.cost, 0), { after, tie });
  check("another branch sells none of it", (await Q.getServiceSales(co.id, "2000-01-01", later, randomUUID())).length === 0);
  check("the shop has a By service report", await Q.sellsServices(co.id));
  await ties("at the end");
} catch (e) {
  bad++; console.error(e);
} finally {
  await releaseTestLock(sql); await sql.end();
}
console.log(bad ? `\n${bad} FAILED` : "\nall passed");
process.exit(bad ? 1 : 0);
