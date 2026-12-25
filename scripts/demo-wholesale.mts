// Fills the "Wholesale demo" company (Neon project "demo", branch "wholesale")
// with a small, made-up distributor: groceries by the carton, shops on credit,
// salespeople, routes, and October–December 2026 orders, deliveries, invoices
// and payments, some left unfinished on purpose so every list has something.
//
//   DATABASE_URL=… npx tsx scripts/demo-wholesale.mts
//
// Everything is invented. It refuses any other company, and a second run once
// goods have moved (orders typed by hand on the site are kept). One transaction: all of it lands, or none.

import postgres from "postgres";

const url = process.env.DATABASE_URL ?? "";
if (!url) { console.error("Set DATABASE_URL."); process.exit(2); }
const P = await import("../lib/posting.ts");
const sql = postgres(url, { ssl: /127\.0\.0\.1|localhost/.test(url) ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });

const TODAY = "2026-12-25";
const add = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Row = [code: string, name: string, group: string, perCarton: number, carton: number, piece: number, cost: number, dated: boolean];
// Wholesale price a carton, retail price a piece, cost a carton.
const ITEMS: Row[] = [
  ["DR001", "Drinking water 1 L", "DRK", 12, 9000, 900, 7200, false],
  ["DR002", "Orange juice 330 ml", "DRK", 24, 28800, 1500, 24000, true],
  ["DR003", "Cola can 330 ml", "DRK", 24, 26400, 1300, 22080, true],
  ["DR004", "Energy drink 250 ml", "DRK", 24, 31200, 1600, 26400, true],
  ["DR005", "Instant coffee mix 30 sachets", "DRK", 20, 130000, 7500, 112000, true],
  ["SN001", "Instant noodles chicken 60 g", "SNK", 30, 24000, 1000, 20400, true],
  ["SN002", "Potato chips 50 g", "SNK", 40, 36000, 1100, 30000, false],
  ["SN003", "Butter biscuits 200 g", "SNK", 24, 43200, 2200, 36000, true],
  ["SN004", "Sunflower seeds 100 g", "SNK", 50, 50000, 1300, 41000, false],
  ["HM001", "Dishwashing liquid 500 ml", "HOM", 12, 30000, 3000, 25200, false],
  ["HM002", "Tissue roll", "HOM", 48, 28800, 800, 24000, false],
  ["HM003", "Washing powder 1 kg", "HOM", 12, 50400, 5000, 42000, false],
  ["HM004", "Bar soap 90 g", "HOM", 72, 57600, 1000, 48960, false],
];
// Pieces in a box, for the products also sold by the box.
const BOX: Record<string, number> = { DR004: 6, DR005: 10, SN003: 12, HM004: 12 };
// The one thing a customer picks up, where that is not a piece.
const BASE: Record<string, "BTL" | "CAN"> = { DR001: "BTL", DR002: "BTL", DR003: "CAN", DR004: "CAN" };
const SUPPLIERS: [string, string, number, string[]][] = [
  ["S001", "Golden Spring Beverages", 30, ["DR001", "DR002", "DR003", "DR004", "DR005"]],
  ["S002", "Shwe Kabar Foods", 30, ["SN001", "SN002", "SN003", "SN004"]],
  ["S003", "Clean Home Products", 15, ["HM001", "HM002", "HM003", "HM004"]],
];
// code, name, days of credit, credit limit, township, route
const SHOPS: [string, string, number, number, string, "R1" | "R2"][] = [
  ["C001", "Lucky Mini Mart", 30, 3_000_000, "Chanayethazan", "R1"],
  ["C002", "Ma Hla Grocery", 15, 500_000, "Chanayethazan", "R1"],
  ["C003", "New Day Store", 30, 2_000_000, "Mahaaungmyay", "R1"],
  ["C004", "Morning Star Tea Shop", 7, 400_000, "Mahaaungmyay", "R1"],
  ["C005", "Family Mart Corner", 30, 2_500_000, "Aungmyaythazan", "R1"],
  ["C006", "Golden Rice Shop", 15, 1_000_000, "Chanmyathazi", "R2"],
  ["C007", "Two Sisters Store", 15, 1_000_000, "Chanmyathazi", "R2"],
  ["C008", "Highway Rest Stop", 30, 3_000_000, "Pyigyitagon", "R2"],
  ["C009", "Lake View Store", 15, 1_200_000, "Amarapura", "R2"],
  ["C010", "Hill Town Wholesale", 30, 5_000_000, "Pyinoolwin", "R2"],
];
const STAFF: [string, string][] = [["SM1", "Ko Aung (sales)"], ["SM2", "Ma Thida (sales)"]];

let seed = 20261225;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

const [co] = await sql`select id, name from company order by created_at limit 1`;
if (co?.name !== "Wholesale demo") { console.error(`Refused: the company here is "${co?.name}".`); process.exit(2); }
if ((await sql`select 1 from document where company_id = ${co.id} and doc_type not in ('SALES_ORDER', 'PURCHASE_ORDER') limit 1`).length) { console.error("Refused: goods or money have moved here already."); process.exit(2); }

await sql.begin(async (tx) => {
  const idOf = async (q: Promise<any>) => { const [r] = await q; if (!r) throw new Error("Something the demo needs is missing."); return r.id as string; };
  const uom = async (code: string) => idOf(tx`select id from uom where company_id = ${co.id} and code = ${code}`);
  const [PCS, CTN] = [await uom("PCS"), await uom("CTN")];
  await tx`insert into uom (company_id, code, name, name_my, whole_numbers) values (${co.id}, 'BOX', 'Box', 'ဘူး', true) on conflict (company_id, code) do nothing`;
  const BX = await uom("BOX");
  await tx`insert into uom (company_id, code, name, name_my, whole_numbers) values (${co.id}, 'BTL', 'Bottle', 'ပုလင်း', true), (${co.id}, 'CAN', 'Can', 'သံဘူး', true) on conflict (company_id, code) do nothing`;
  const main = await idOf(tx`select id from location where company_id = ${co.id} and code = 'MAIN'`);
  const wh = await idOf(tx`select id from location where company_id = ${co.id} and code = 'MAIN-WH'`);
  const acct = (code: string) => idOf(tx`select id from account where company_id = ${co.id} and code = ${code}`);
  const [cash, bank, capital] = [await acct("1110"), await acct("1121"), await acct("3120")];
  const level = Object.fromEntries((await tx`select code, id from price_level where company_id = ${co.id}`).map((r) => [r.code, r.id]));

  /* ---- products, partners, people, routes ---- */
  const item: Record<string, { id: string; row: Row }> = {};
  for (const row of ITEMS) {
    const [code, name, group, per, carton, piece, , dated] = row;
    const [had] = await tx`select id from item where company_id = ${co.id} and code = ${code}`;
    let id = had?.id as string;
    const base = BASE[code] ? await uom(BASE[code]) : PCS;
    if (!id) {
      const g = await idOf(tx`select id from item_group where company_id = ${co.id} and code = ${group}`);
      id = await idOf(tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, tracks_batch, tracks_expiry, code_is_manual)
        values (${co.id}, ${g}, ${code}, ${name}, ${base}, ${code}, true, 'NONE', ${dated}, ${dated}, true) returning id`);
      await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${id}, ${CTN}, ${per})`;
      for (const [l, u, p] of [["WHOLE", CTN, carton], ["WHOLE", base, Math.round(carton / per)], ["RETAIL", base, piece], ["RETAIL", CTN, piece * per]] as const)
        await tx`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from) values (${co.id}, ${id}, ${level[l]}, ${u}, 'MMK', ${p}, '2026-10-01')`;
    }
    if (BOX[code] && !(await tx`select 1 from item_uom where item_id = ${id} and uom_id = ${BX}`).length) {
      const n = BOX[code];
      await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${id}, ${BX}, ${n})`;
      for (const [l, p] of [["WHOLE", (carton / per) * n], ["RETAIL", piece * n]] as const)
        await tx`insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from) values (${co.id}, ${id}, ${level[l]}, ${BX}, 'MMK', ${p}, '2026-10-01')`;
    }
    item[code] = { id, row };
  }
  // The first set-up priced its products from December; the demo sells from October.
  await tx`update item_price set valid_from = '2026-10-01' where company_id = ${co.id} and valid_from = '2026-12-01'`;
  await tx`update volume_discount set valid_from = '2026-10-01', min_value = 1000000 where company_id = ${co.id} and code = 'BULK'`;

  const sup: Record<string, string> = {}, shop: Record<string, string> = {}, sm: Record<string, string> = {};
  for (const [code, name, days] of SUPPLIERS)
    sup[code] = await idOf(tx`insert into business_partner (company_id, code, name, is_supplier, is_customer, payment_terms_days) values (${co.id}, ${code}, ${name}, true, false, ${days})
      on conflict (company_id, code) do update set name = excluded.name, payment_terms_days = excluded.payment_terms_days returning id`);
  for (const [i, [code, name, days, limit, town]] of SHOPS.entries()) {
    const [pl] = await tx`select code, name, city, region from mm_place where kind = 'TOWNSHIP' and name = ${town}`;
    shop[code] = await idOf(tx`insert into business_partner (company_id, code, name, is_customer, is_supplier, payment_terms_days, credit_limit, price_level_id, phone, place_code, township, city, region)
      values (${co.id}, ${code}, ${name}, true, false, ${days}, ${limit}, ${level.WHOLE}, ${`0900000${String(i + 1).padStart(4, "0")}`}, ${pl?.code ?? null}, ${pl?.name ?? town}, ${pl?.city ?? null}, ${pl?.region ?? null})
      on conflict (company_id, code) do update set name = excluded.name, payment_terms_days = excluded.payment_terms_days, credit_limit = excluded.credit_limit,
        phone = excluded.phone, place_code = excluded.place_code, township = excluded.township, city = excluded.city, region = excluded.region returning id`);
  }
  for (const [code, name] of STAFF)
    sm[code] = await idOf(tx`insert into salesman (company_id, code, name, location_id, commission_pct) values (${co.id}, ${code}, ${name}, ${main}, 1)
      on conflict (company_id, code) do update set name = excluded.name returning id`);
  const route: Record<string, { id: string; driver: string; vehicle: string }> = {};
  for (const [n, driverName, plate, name, who] of [["1", "Ko Min (driver)", "DEMO-1111", "City centre", "SM1"], ["2", "Ko Zaw (driver)", "DEMO-2222", "South and hills", "SM2"]] as const) {
    const driver = await idOf(tx`insert into driver (company_id, code, name) values (${co.id}, ${`DR${n}`}, ${driverName}) on conflict (company_id, code) do update set name = excluded.name returning id`);
    const vehicle = await idOf(tx`insert into vehicle (company_id, code, plate_no, name) values (${co.id}, ${`V${n}`}, ${plate}, 'Light truck') on conflict (company_id, code) do update set plate_no = excluded.plate_no returning id`);
    const id = await idOf(tx`insert into route (company_id, code, name, location_id, salesman_id, driver_id, vehicle_id) values (${co.id}, ${`R${n}`}, ${name}, ${main}, ${sm[who]}, ${driver}, ${vehicle})
      on conflict (company_id, code) do update set name = excluded.name, salesman_id = excluded.salesman_id returning id`);
    route[`R${n}`] = { id, driver, vehicle };
    for (const [seq, s] of SHOPS.filter((x) => x[5] === `R${n}`).entries())
      await tx`insert into route_stop (route_id, seq, partner_id) values (${id}, ${seq + 1}, ${shop[s[0]]}) on conflict (route_id, partner_id) do nothing`;
  }

  /* ---- money to start with, then stock ---- */
  const base = { companyId: co.id as string, locationId: wh };
  await P.postJournalVoucher({ companyId: co.id, docDate: "2026-10-01", memo: "Owner's capital", locationId: main,
    lines: [{ accountId: bank, amount: 60_000_000 }, { accountId: cash, amount: 5_000_000 }, { accountId: capital, amount: -65_000_000 }] } as never, tx);

  const lineIds = async (doc: string) => new Map((await tx`select item_id, id from document_line where document_id = ${doc}`).map((r) => [r.item_id as string, r.id as string]));
  const total = async (doc: string) => Number((await tx`select gross_total from document where id = ${doc}`)[0].gross_total);
  let lot = 0;
  const count: Record<string, number> = {};
  const tally = (k: string) => { count[k] = (count[k] ?? 0) + 1; };

  async function buy(date: string, s: (typeof SUPPLIERS)[number], qty: (code: string) => number, stage: "ordered" | "received" | "billed" | "paid") {
    const lines = s[3].map((c) => ({ code: c, itemId: item[c].id, qty: qty(c), uomId: CTN, cost: item[c].row[6] })).filter((l) => l.qty > 0);
    const po = await P.postPurchaseOrder({ ...base, partnerId: sup[s[0]], docDate: date, dueDate: add(date, 3), lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, uomId: CTN, unitPrice: l.cost })) }, tx);
    tally("purchase orders");
    if (stage === "ordered") return;
    const ol = await lineIds(po.id), arrived = add(date, 3);
    const gr = await P.postGoodsReceipt({ ...base, partnerId: sup[s[0]], docDate: arrived, sourceDocumentId: po.id,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, uomId: CTN, unitCost: l.cost, sourceLineId: ol.get(l.itemId),
        ...(item[l.code].row[7] ? { batchNo: `L${String(++lot).padStart(3, "0")}`, expiryDate: add(arrived, l.code.startsWith("SN") ? 110 : 270) } : {}) })) }, tx);
    tally("goods receipts");
    if (stage === "received") return;
    const rl = await lineIds(gr.id), due = add(arrived, s[2]);
    const bill = await P.postPurchaseInvoice({ ...base, partnerId: sup[s[0]], docDate: arrived, dueDate: due, goodsReceiptId: gr.id,
      lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, uomId: CTN, unitPrice: l.cost, sourceLineId: rl.get(l.itemId) })) } as never, tx);
    tally("supplier bills");
    if (stage === "paid") {
      await P.postSupplierPayment({ companyId: co.id, partnerId: sup[s[0]], docDate: due <= TODAY ? due : TODAY, cashAccountId: bank, allocations: [{ invoiceId: bill.id, amount: await total(bill.id) }] }, tx);
      tally("supplier payments");
    }
  }

  type Want = [code: string, qty: number, unit?: "BOX"][];
  const unit = (c: string, u?: "BOX") => (u ? { uomId: BX, unitPrice: (item[c].row[4] / item[c].row[3]) * BOX[c] } : { uomId: CTN, unitPrice: item[c].row[4] });
  type Stage = "ordered" | "part" | "delivered" | "invoiced" | "half" | "paid";
  async function sell(date: string, code: string, want: Want, stage: Stage) {
    const s = SHOPS.find((x) => x[0] === code)!;
    const so = await P.postSalesOrder({ ...base, partnerId: shop[code], docDate: date, dueDate: add(date, 2),
      lines: want.map(([c, q, u]) => ({ itemId: item[c].id, qty: q, ...unit(c, u) })) }, tx);
    tally("sales orders");
    if (stage === "ordered") return null;
    const ol = await lineIds(so.id), out = add(date, 1) > TODAY ? TODAY : add(date, 1);
    const load = stage === "part" ? want.map(([c, q, u], i) => [c, i === 0 ? Math.ceil(q / 2) : q, u] as Want[number]) : want;
    const dv = await P.postDelivery({ ...base, partnerId: shop[code], docDate: out, sourceDocumentId: so.id, driverId: route[s[5]].driver,
      lines: load.map(([c, q, u]) => ({ itemId: item[c].id, qty: q, uomId: unit(c, u).uomId, sourceLineId: ol.get(item[c].id) })) }, tx);
    tally("deliveries");
    if (stage === "part" || stage === "delivered") return dv.id;
    const dl = await lineIds(dv.id), due = add(out, s[2]);
    const inv = await P.postSalesInvoice({ ...base, partnerId: shop[code], docDate: out, dueDate: due, paymentType: "CREDIT", deliveryId: dv.id, salesmanId: sm[s[5] === "R1" ? "SM1" : "SM2"],
      lines: want.map(([c, q, u]) => ({ itemId: item[c].id, qty: q, ...unit(c, u), sourceLineId: dl.get(item[c].id) })) }, tx);
    tally("sales invoices");
    if (stage === "invoiced") return dv.id;
    const gross = await total(inv.id), paidOn = add(due, int(-5, 0));
    await P.postCustomerReceipt({ companyId: co.id, partnerId: shop[code], docDate: paidOn < out ? out : paidOn > TODAY ? TODAY : paidOn, cashAccountId: rnd() < 0.5 ? bank : cash,
      allocations: [{ invoiceId: inv.id, amount: stage === "half" ? Math.round(gross / 2000) * 1000 : gross }] }, tx);
    tally("customer payments");
    return dv.id;
  }

  const [drinks, foods, home] = SUPPLIERS;
  const first = (c: string) => (c === "DR001" ? 120 : c === "SN001" ? 80 : c === "DR005" ? 20 : 40);
  for (const s of SUPPLIERS) await buy("2026-10-01", s, first, "paid");
  // Two rounds of finished sales, restocking between them.
  const codes = ITEMS.map((r) => r[0]);
  const basket = (n: number): Want => { const got: Want = []; const at = int(0, codes.length - 1); for (let i = 0; i < n; i++) got.push([codes[(at + i * 4) % codes.length], int(2, 5)]); return got; };
  for (const [i, s] of SHOPS.entries()) await sell(add("2026-10-07", i * 2), s[0], basket(s[3] > 900_000 ? 3 : 1), "paid");
  for (const s of [drinks, foods]) await buy("2026-11-02", s, (c) => (c === "DR001" ? 80 : c === "DR005" ? 10 : 25), "paid");
  // Two shops that are late: one owes all of it, one paid half.
  await sell("2026-10-28", "C006", [["SN001", 6], ["HM002", 4]], "invoiced");
  await sell("2026-11-05", "C009", [["DR004", 5], ["SN003", 4]], "half");
  for (const [i, s] of SHOPS.slice(0, 5).entries()) await sell(add("2026-11-10", i * 2), s[0], basket(s[3] > 900_000 ? 3 : 1), s[2] === 30 ? "invoiced" : "paid");
  await buy("2026-12-07", foods, (c) => (c === "SN001" ? 60 : 20), "billed");
  await buy("2026-12-14", home, () => 15, "received");     // arrived, bill not here yet
  await buy("2026-12-23", drinks, (c) => (c === "DR001" ? 100 : 20), "ordered"); // still on its way
  // This week: something at every step.
  const y1 = await sell("2026-12-23", "C003", [["DR002", 4], ["SN002", 3]], "invoiced");
  const y2 = await sell("2026-12-23", "C001", [["DR001", 12], ["DR002", 5]], "delivered");   // to be invoiced
  const t1 = await sell("2026-12-24", "C008", [["DR001", 20], ["SN001", 10], ["HM003", 4]], "part");  // 10 cartons of water still owed
  const t2 = await sell("2026-12-24", "C010", [["DR005", 6, "BOX"], ["SN004", 6]], "delivered");
  await sell("2026-12-24", "C005", [["DR003", 6], ["SN003", 5, "BOX"]], "ordered");
  await sell("2026-12-25", "C007", [["SN001", 8], ["HM004", 2]], "ordered");
  await sell("2026-12-25", "C002", [["DR001", 10], ["HM001", 3]], "ordered");

  /* ---- yesterday's trip finished, today's on the road ---- */
  for (const [date, r, status, docs] of [["2026-12-24", "R1", "CLOSED", [y1, y2]], [TODAY, "R2", "DISPATCHED", [t1, t2]]] as const) {
    const [{ n }] = await tx`select fn_next_document_no(${co.id}, 'DELIVERY_TRIP', ${date}::date) as n`;
    const done = status === "CLOSED";
    const trip = await idOf(tx`insert into delivery_trip (company_id, trip_no, trip_date, location_id, vehicle_id, driver_id, route_id, status, departed_at, closed_at)
      values (${co.id}, ${n}, ${date}::date, ${main}, ${route[r].vehicle}, ${route[r].driver}, ${route[r].id}, ${status}, ${`${date}T08:30:00+06:30`}, ${done ? `${date}T15:00:00+06:30` : null}) returning id`);
    for (const [i, d] of docs.entries())
      await tx`insert into delivery_trip_stop (trip_id, seq, document_id, status, delivered_at) values (${trip}, ${i + 1}, ${d}, ${done ? "DELIVERED" : "PENDING"}, ${done ? `${date}T1${i}:15:00+06:30` : null})`;
    tally("delivery trips");
  }

  const [bal] = await tx`select coalesce(sum(base_amount), 0)::numeric as v from journal_line where company_id = ${co.id}`;
  if (Math.abs(Number(bal.v)) > 0.0001) throw new Error(`The books do not balance: ${bal.v}`);
  const low = await tx`select i.code from stock_movement m join item i on i.id = m.item_id where m.company_id = ${co.id} group by i.code having sum(m.qty) < 0`;
  if (low.length) throw new Error(`Below zero in stock: ${low.map((r) => r.code).join(", ")}`);
  console.log(count);
});
await sql.end();
process.exit(0);
