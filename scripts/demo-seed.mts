// Fills the DEMO database (Neon project "demo", company "demo") with made-up
// trade for showing the app: a catalogue, customers across Myanmar, suppliers,
// salesmen, September–December 2026 purchases, credit sales and payments,
// overdue balances, the follow-up space, and sign-ins for each role.
//
//   DEMO_PASSWORD=… npx tsx --env-file=../demo.env scripts/demo-seed.mts
//
// Everything here is invented. It refuses any company not named "demo" (or "demo — DEV", the demo dev branch) and the
// DEV, pilot and production endpoints, and refuses a second run once sales
// exist (master data steps are skipped when already there). The password is
// read from the environment so it never sits in this public repo.

const url = process.env.DATABASE_URL ?? "";
if (!url || /ep-winter-leaf|ep-billowing-boat|ep-flat-cloud/.test(url)) {
  console.error("Refused: this is for the demo database only."); process.exit(2);
}
const password = process.env.DEMO_PASSWORD ?? "";
if (password.length < 8) { console.error("Set DEMO_PASSWORD (8 or more characters)."); process.exit(2); }

const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const { parseCsv, planImport } = await import("../lib/import-items.ts");
const { getImportMasterData } = await import("../lib/queries.ts");
const { scryptSync, randomBytes } = await import("node:crypto");

const [co] = await sql`select id, name from company order by created_at limit 1`;
if (!/^demo( — DEV)?$/.test(String(co?.name))) { console.error(`Refused: the company here is "${co?.name}", not "demo" or "demo — DEV".`); process.exit(2); }
const [sold] = await sql`select 1 from document where company_id = ${co.id} and doc_type = 'SALES_INVOICE' limit 1`;
// Trade is posted once; the package, sign-ins and follow-up steps after it can be re-run.
if (sold) console.log("Trade already posted; finishing the package, sign-ins and follow-up only.");

// A fixed-seed random, so a reseed of an empty database gives the same demo.
let seed = 20261208;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
const one = async (q: Promise<any[]>) => (await q)[0];

/* ---------------- catalogue, through the product import ---------------- */
type P_ = [model: string, mcode: string, cat: string, brand: string, opts: Record<string, string>[], price: (o: Record<string, string>) => number];
const C = (s: string, ...cols: string[]) => cols.map((c) => ({ Storage: s, Colour: c }));
const MODELS: P_[] = [
  ["iPhone 17 Pro Max", "D17PM", "iPhone", "Apple", [...C("256 GB", "Cosmic Orange", "Deep Blue", "Silver"), ...C("512 GB", "Cosmic Orange", "Deep Blue")], (o) => (o.Storage === "256 GB" ? 6_250_000 : 7_350_000)],
  ["iPhone 17 Pro", "D17P", "iPhone", "Apple", [...C("256 GB", "Cosmic Orange", "Silver", "Deep Blue"), ...C("512 GB", "Silver")], (o) => (o.Storage === "256 GB" ? 5_450_000 : 6_500_000)],
  ["iPhone 17", "D17", "iPhone", "Apple", C("256 GB", "Black", "White", "Blue"), () => 3_850_000],
  ["iPhone 16", "D16", "iPhone", "Apple", C("128 GB", "Black", "Pink", "Green"), () => 3_150_000],
  ["Galaxy S25 Ultra", "DS25U", "Android Phones", "Samsung", [...C("256 GB", "Black", "Silver"), ...C("512 GB", "Black")], (o) => (o.Storage === "256 GB" ? 4_900_000 : 5_600_000)],
  ["Galaxy A56", "DA56", "Android Phones", "Samsung", C("128 GB", "Black", "Pink"), () => 1_350_000],
  ["Nothing Phone (3a)", "DN3A", "Android Phones", "Nothing", C("256 GB", "Black", "White"), () => 1_450_000],
  ["iPad Air 11", "DIPA", "iPad", "Apple", [{ Storage: "128 GB", Connectivity: "Wi-Fi" }, { Storage: "256 GB", Connectivity: "Wi-Fi" }, { Storage: "128 GB", Connectivity: "Wi-Fi + Cellular" }], (o) => (o.Storage === "256 GB" ? 3_300_000 : o.Connectivity === "Wi-Fi" ? 2_850_000 : 3_450_000)],
  ["iPad A16", "DIPAD", "iPad", "Apple", [{ Storage: "128 GB", Colour: "Blue" }, { Storage: "128 GB", Colour: "Pink" }], () => 1_750_000],
  ["MacBook Air 13 M4", "DMBA", "MacBook", "Apple", [{ Chip: "M4", Memory: "16 GB", Storage: "256 GB" }, { Chip: "M4", Memory: "16 GB", Storage: "512 GB" }], (o) => (o.Storage === "256 GB" ? 4_650_000 : 5_550_000)],
  ["MacBook Pro 14 M5", "DMBP", "MacBook", "Apple", [{ Chip: "M5", Memory: "16 GB", Storage: "512 GB" }], () => 7_450_000],
  ["Apple Watch Series 11", "DAW", "Apple Watch", "Apple", [{ Size: "42mm" }, { Size: "46mm" }], (o) => (o.Size === "42mm" ? 1_650_000 : 1_800_000)],
];
const SINGLES: [code: string, name: string, cat: string, brand: string, price: number][] = [
  ["DAPP3", "AirPods Pro 3", "Earbuds & Audio", "Apple", 1_050_000],
  ["DAP4", "AirPods 4", "Earbuds & Audio", "Apple", 620_000],
  ["DANK20", "Anker 20W USB-C Charger", "Accessories", "Anker", 38_000],
  ["DANKC", "Anker USB-C to USB-C Cable 1m", "Accessories", "Anker", 18_000],
  ["DMOM10", "MOMAX 10000mAh Power Bank", "Accessories", "MOMAX", 65_000],
  ["DMOPC", "Mophie Clear Case iPhone 17 Pro", "Accessories", "Mophie", 45_000],
  ["DNSTG", "NESTA Tempered Glass iPhone 17", "Accessories", "NESTA", 15_000],
  ["DJSFAN", "Jisulife Handheld Fan", "Portable Fans", "Jisulife", 42_000],
  ["DMYSIM", "Mytel SIM Card", "SIM Cards", "Mytel", 3_000],
];

const OPTS = ["Storage", "Colour", "Connectivity", "Chip", "Memory", "Size"];
const vcode = (o: Record<string, string>) => OPTS.map((k) => o[k]).filter(Boolean)
  .map((v) => (v === "Wi-Fi + Cellular" ? "CELL" : v.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase())).join("-");
const [hasItems] = await sql`select 1 from item where company_id = ${co.id} and code like 'D%' limit 1`;
if (!hasItems) {
  const OPT = ["Storage", "Colour", "Connectivity", "Chip", "Memory", "Size"];
  const head = ["No", "Stock ID", "Stock Name", "Category", "Brand", "Unit", "Selling price", "Model", "Model Code", ...OPT];
  const lines: string[][] = [head];
  let no = 0;
  for (const [model, mcode, cat, brand, opts, price] of MODELS) {
    for (const o of opts) {
      const label = OPT.map((k) => o[k]).filter(Boolean).join(" ");
      const code = `${mcode}-${vcode(o)}`;
      lines.push([String(++no), code, `${model} ${label}`, cat, brand, "PCS", String(price(o)), model, mcode, ...OPT.map((k) => o[k] ?? "")]);
    }
  }
  for (const [code, name, cat, brand, price] of SINGLES) lines.push([String(++no), code, name, cat, brand, "PCS", String(price), "", "", ...OPT.map(() => "")]);
  const csv = lines.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");
  const plan = planImport(parseCsv(csv), (await getImportMasterData(co.id)) as any);
  if (plan.errors.length || plan.missing.length) {
    console.error("Catalogue import refused:", plan.errors.slice(0, 8), plan.missing.slice(0, 8)); process.exit(1);
  }
  const r = await P.importItems({ companyId: co.id, filename: "demo-catalogue.csv", rowCount: plan.summary.rows, rows: plan.rows });
  console.log(`Catalogue: ${r.itemsCreated} items (${r.ref}).`);
}
const priceOf = new Map<string, number>();
for (const [, mcode, , , opts, price] of MODELS) for (const o of opts) {
  const code = `${mcode}-${vcode(o)}`;
  priceOf.set(code, price(o));
}
for (const [code, , , , price] of SINGLES) priceOf.set(code, price);
const sellable = await sql`select id, code, name, identity from item where company_id = ${co.id} and is_active and code = any(${[...priceOf.keys()]})`;
if (sellable.length < 20) { console.error(`Only ${sellable.length} catalogue items found; stopping.`); process.exit(1); }

/* ---------------- partners, salesmen ---------------- */
const SUPPLIERS = ["Golden Lotus Trading (SG)", "Shwe Pyi Distribution", "Bangkok Mobile Wholesale", "Yadanar Accessories", "Silver Moon Electronics (HK)", "Aung Myint Mo Import"];
const SHOP = ["Mobile", "Phone Centre", "Digital", "Smart Shop", "Telecom", "Gadget House", "Mobile World", "Phone Zone"];
const WORD = ["Shwe Yee", "Aung Thit", "Myat Noe", "Thiri", "Zaw Gyi", "Kyal Sin", "Nay Pyi", "Ya Da Na", "Moe Kaung", "Pyae Sone", "Hla Wai", "Min Thu", "Ever Green", "Golden Hill", "Star Light", "Royal", "Sein Lae", "Mya Yadanar", "Win Win", "Lucky", "Zin Mar", "Sky Blue", "New Era", "Phoe Wa", "Thant Zin", "Ngwe Taung", "May Kha", "Kaung Myat", "Bright", "Yoma"];
const [hasCust] = await sql`select 1 from business_partner where company_id = ${co.id} and code like 'C%' limit 1`;
if (!hasCust) {
  for (const [i, n] of SUPPLIERS.entries()) await sql`insert into business_partner (company_id, code, name, is_supplier, is_customer, payment_terms_days, currency)
    values (${co.id}, ${`S${String(i + 1).padStart(3, "0")}`}, ${n}, true, false, ${pick([0, 15, 30])}, 'MMK')`;
  // Townships weighted to Yangon and Mandalay, with some up-country, so the sales map has a shape.
  const places = await sql`select code, name, region, city from mm_place where kind = 'TOWNSHIP' and region = any(${["Yangon", "Mandalay", "Shan", "Ayeyarwady", "Bago", "Sagaing", "Mon", "Magway"]}) order by code`;
  const by = (r: string) => places.filter((p: any) => p.region === r);
  const regionFor = () => { const x = rnd(); return x < 0.45 ? "Yangon" : x < 0.7 ? "Mandalay" : pick(["Shan", "Ayeyarwady", "Bago", "Sagaing", "Mon", "Magway"]); };
  for (let i = 0; i < 48; i++) {
    const p: any = pick(by(regionFor()));
    const name = `${WORD[i % WORD.length]} ${SHOP[(i * 7) % SHOP.length]}${i >= WORD.length ? ` (${p.name})` : ""}`;
    await sql`insert into business_partner (company_id, code, name, is_customer, is_supplier, payment_terms_days, phone, place_code, township, city, region)
      values (${co.id}, ${`C${String(i + 1).padStart(4, "0")}`}, ${name}, true, false, ${pick([30, 30, 30, 15, 45])},
              ${`09${int(4, 9)}${String(int(0, 99_999_999)).padStart(8, "0")}`}, ${p.code}, ${p.name}, ${p.city}, ${p.region})`;
  }
  const [main] = await sql`select id from location where company_id = ${co.id} and code = 'MAIN'`;
  for (const [i, n] of ["Ko Thura", "Ma Su Su", "Ko Min Khant", "Ma Ei Phyu"].entries())
    await sql`insert into salesman (company_id, code, name, location_id, commission_pct) values (${co.id}, ${`SM${i + 1}`}, ${n}, ${main?.id ?? null}, 1)`;
  console.log(`Partners: ${SUPPLIERS.length} suppliers, 48 customers, 4 salesmen.`);
}
const suppliers = await sql`select id, name from business_partner where company_id = ${co.id} and is_supplier and code like 'S%' order by code`;
const customers = await sql`select id, name, payment_terms_days as terms from business_partner where company_id = ${co.id} and is_customer and code like 'C%' order by code`;
const salesmen = await sql`select id from salesman where company_id = ${co.id} order by code`;
const loc = await one(sql`select id from location where company_id = ${co.id} and code = 'MAIN-WH'`);
const cash = await one(sql`select id from account where company_id = ${co.id} and code = '1110'`);
const kbz = await one(sql`select id from account where company_id = ${co.id} and code = '1121'`);
if (!loc || !cash || !kbz) { console.error("MAIN-WH or the 1110/1121 accounts are missing."); process.exit(1); }

const TODAY = "2026-12-08";
const day = (d: Date) => d.toISOString().slice(0, 10);
const add = (s: string, n: number) => day(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
if (!sold) {
/* ---------------- trade, Sep–Dec 2026 ---------------- */
let imeiN = 0, serialN = 0;
const imei = () => { // 15 digits with a valid Luhn check, prefix 35 like real handsets.
  const body = `35${String(4_110_000 + ++imeiN).padStart(7, "0")}${String(int(0, 99_999)).padStart(5, "0")}`;
  for (let d = 0; d <= 9; d++) { const v = body + d; let s = 0;
    for (let i = 0; i < 15; i++) { let x = Number(v[14 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; }
    if (s % 10 === 0) return v; }
  throw new Error("unreachable");
};
const serial = () => `DM${String(++serialN).padStart(6, "0")}${"ABCDEFGHJK"[serialN % 10]}`;
const shelf = new Map<string, string[]>(); // item id → serials on hand, oldest first
const qtyOnHand = new Map<string, number>();


async function buy(date: string, lines: { it: any; qty: number }[]) {
  const sup: any = pick(suppliers);
  const ls = lines.map(({ it, qty }) => {
    const s = it.identity === "IMEI" ? Array.from({ length: qty }, imei) : it.identity === "SERIAL" ? Array.from({ length: qty }, serial) : undefined;
    if (s) shelf.set(it.id, [...(shelf.get(it.id) ?? []), ...s]);
    qtyOnHand.set(it.id, (qtyOnHand.get(it.id) ?? 0) + qty);
    return { itemId: it.id, qty, unitPrice: Math.round(priceOf.get(it.code)! * (0.86 + rnd() * 0.04) / 1000) * 1000, serials: s };
  });
  await P.postPurchaseWithReceipt({ companyId: co.id, partnerId: sup.id, locationId: loc.id, docDate: date, dueDate: add(date, 30), lines: ls } as any);
}
const openInv: { id: string; partner: string; date: string; due: string; total: number }[] = [];
async function sell(date: string, cust: any) {
  const n = int(1, 4);
  const lines: any[] = [];
  for (const it of [...sellable].sort(() => rnd() - 0.5)) {
    if (lines.length >= n) break;
    const have = qtyOnHand.get(it.id) ?? 0;
    if (have <= 0) continue;
    const isAcc = it.identity === "NONE";
    const qty = Math.min(have, isAcc ? int(5, 20) : int(1, 3));
    const s = it.identity === "NONE" ? undefined : shelf.get(it.id)!.splice(0, qty);
    qtyOnHand.set(it.id, have - qty);
    lines.push({ itemId: it.id, qty, unitPrice: Math.round(priceOf.get(it.code)! * (0.97 + rnd() * 0.05) / 1000) * 1000, serials: s });
  }
  if (!lines.length) return;
  const due = add(date, cust.terms ?? 30);
  const r: any = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: date, dueDate: due,
    paymentType: "CREDIT", salesmanId: pick(salesmen).id, lines } as any);
  const total = lines.reduce((a, l) => a + l.qty * l.unitPrice, 0);
  openInv.push({ id: r.id, partner: cust.id, date, due, total });
}

const big = sellable.filter((i: any) => i.identity !== "NONE"), small = sellable.filter((i: any) => i.identity === "NONE");
// Opening buy, then a restock every ten days; sales most working days.
let bought = 0, soldN = 0;
for (let d = "2026-09-01"; d <= TODAY; d = add(d, 1)) {
  const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
  if (d === "2026-09-01" || (Number(d.slice(8)) % 10 === 1)) {
    const lines = [...big.map((it: any) => ({ it, qty: d === "2026-09-01" ? int(6, 10) : int(2, 6) })), ...small.map((it: any) => ({ it, qty: int(40, 90) }))];
    for (let i = 0; i < lines.length; i += 8) { await buy(d, lines.slice(i, i + 8)); bought++; }
  }
  if (dow === 0) continue;
  for (let k = int(1, 4); k > 0; k--) { await sell(d, pick(customers)); soldN++; }
}
console.log(`Trade: ${bought} purchase bills, ${soldN} sales.`);

// Payments: most customers pay on time; some late; a handful leave invoices overdue.
const slow = new Set(customers.slice(0, 48).filter(() => rnd() < 0.22).map((c: any) => c.id));
let paid = 0;
for (const inv of openInv) {
  const late = slow.has(inv.partner);
  const payDay = add(inv.due, late ? int(5, 50) : int(-12, 3));
  if (payDay > TODAY) continue;
  const amount = late && rnd() < 0.4 ? Math.round(inv.total * 0.5 / 1000) * 1000 : inv.total;
  await P.postCustomerReceipt({ companyId: co.id, partnerId: inv.partner, docDate: payDay < inv.date ? inv.date : payDay,
    cashAccountId: rnd() < 0.6 ? kbz.id : cash.id, allocations: [{ invoiceId: inv.id, amount }] });
  paid++;
}
console.log(`Payments: ${paid}.`);

}

/* ---------------- package, follow-up, sign-ins ---------------- */
await sql`update company set plan = 'ENTERPRISE',
  modules = ${["sales", "purchases", "inventory", "landed_cost", "accounting", "fixed_assets", "hr", "equity", "logistics", "management", "product_photos", "crm", "ai_assistant"]}::text[]
  where id = ${co.id}`;
await sql`insert into crm_setting (company_id, statement_name, pay_to) values (${co.id}, 'Demo Mobile', 'KBZ 0000-0000-0000 · Demo Mobile')
          on conflict (company_id) do update set statement_name = excluded.statement_name, pay_to = excluded.pay_to`;

const hash = (pw: string) => { const salt = randomBytes(16); return `scrypt$${salt.toString("base64")}$${scryptSync(pw, salt, 64).toString("base64")}`; };
const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null order by code limit 1`;
const USERS: [string, string, string][] = [
  ["Demo Owner", "owner@demo.local", "ADMIN"], ["Demo Manager", "manager@demo.local", "MANAGER"],
  ["Demo Cashier", "cashier@demo.local", "CASHIER"], ["Demo Sales", "sales@demo.local", "SALESPERSON"],
  ["Demo Stock", "stock@demo.local", "INVENTORY"], ["Demo Buyer", "buyer@demo.local", "PURCHASER"],
  ["Demo Accounts", "accounts@demo.local", "ACCOUNTANT"],
];
for (const [name, email, role] of USERS) {
  const across = role === "ADMIN" || role === "MANAGER";
  await sql`insert into app_user (company_id, name, initials, email, password_hash, role, is_active, branch_id, sees_all_branches, seat, seat_plan)
    values (${co.id}, ${name}, ${name.split(" ").map((w) => w[0]).join("")}, ${email}, ${hash(password)}, ${role}, true,
            ${across ? null : branch?.id ?? null}, ${across}, 'package', null)
    on conflict (company_id, name) do update set email = excluded.email, password_hash = excluded.password_hash, role = excluded.role, is_active = true`;
}
// The demo's owner (0280), unless the database already has one.
await sql`update app_user set is_owner = true where company_id = ${co.id} and email = 'owner@demo.local'
  and not exists (select 1 from app_user o where o.company_id = ${co.id} and o.is_owner)`;
await sql`update company set package_seats = coalesce(package_seats, '{}'::jsonb) || jsonb_build_object(plan, ${USERS.length}::int) where id = ${co.id}`;

// Owners for the follow-up space, a few calls and promises on overdue shops.
const users = await sql`select id from app_user where company_id = ${co.id} and role in ('SALESPERSON','MANAGER','ADMIN')`;
for (const c of customers) await sql`update business_partner set owner_user_id = ${pick(users).id} where id = ${c.id}`;
const overdue = await sql`select distinct d.partner_id as id from document d where d.company_id = ${co.id} and d.doc_type = 'SALES_INVOICE'
  and d.status = 'POSTED' and d.due_date < ${TODAY}::date - 7 and not exists (select 1 from crm_promise p where p.partner_id = d.partner_id) limit 8`;
for (const { id } of overdue) {
  const [ct] = await sql`insert into crm_contact (company_id, partner_id, channel, outcome, note, user_id, happened_at)
    values (${co.id}, ${id}, ${pick(["CALL", "VIBER", "VISIT"])}, 'PROMISED', 'Said they will pay after the weekend.', ${pick(users).id}, ${`${add(TODAY, -int(1, 6))}T10:00:00+06:30`}) returning id`;
  await sql`insert into crm_promise (company_id, partner_id, amount, due_date, contact_id, created_by)
    values (${co.id}, ${id}, ${int(5, 30) * 100_000}, ${add(TODAY, int(-2, 6))}, ${ct.id}, ${pick(users).id})`;
}
console.log(`Sign-ins: ${USERS.map((u) => u[1]).join(", ")} (password from DEMO_PASSWORD).`);
await sql.end();
process.exit(0);
