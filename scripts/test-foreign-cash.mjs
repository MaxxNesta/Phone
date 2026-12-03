// Foreign cash held in its own currency (0249): kyat changed into yuan, and
// yuan bills paid from Yuan Cash at what the yuan cost.
//
//   npx tsx scripts/test-foreign-cash.mjs
//
// Destructive like every suite here: it empties transactions on whatever
// DATABASE_URL points at. Never run it against pilot or production.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
const P = await import("../lib/posting.ts");
const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });

await takeTestLock(sql, "test-foreign-cash.mjs");
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const n = (v) => Number(v ?? 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const refuses = async (label, fn, re) => {
  try { await fn(); check(label, false, "posted, expected a refusal"); }
  catch (e) { check(label, !re || re.test(e.message), e.message.slice(0, 120)); }
};

try {
  const [co] = await sql`select id from company order by created_at limit 1`;
  await resetTransactions(sql);
  const acct = async (code) => (await sql`select id, currency from account where company_id = ${co.id} and code = ${code}`)[0];
  const yuan = await acct("1112"), thb = await acct("1114"), uab = await acct("1120") ?? await acct("1110"), till = await acct("1110");
  check("Yuan Cash is kept in yuan; THB Cash in baht (0249)", yuan?.currency === "CNY" && thb?.currency === "THB");
  const [wh] = await sql`
    select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit
     order by code limit 1`;
  const party = async (code, name, cols) => {
    const [f] = await sql`select id from business_partner where company_id=${co.id} and code=${code}`;
    if (f) return f;
    return (await sql`insert into business_partner ${sql({ company_id: co.id, code, name, ...cols })} returning id`)[0];
  };
  const sz = await party("FXC-SZ", "Shenzhen Foreign Cash", { is_supplier: true, currency: "CNY" });
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const [it] = await sql`select id from item where company_id = ${co.id} and serial = 'FXC-CASE'`;
  const item = it ?? (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: "FXC-CASE",
    serial: "FXC-CASE", name: "Foreign cash test case", base_uom_id: uom.id, is_stocked: true })} returning id`)[0];
  const DAY = (await sql`select to_char(current_date,'YYYY-MM-DD') as d`)[0].d;
  const bal = async (id) => {
    const [b] = await sql`select coalesce(sum(base_amount),0)::float k,
                                 coalesce(sum(amount) filter (where currency <> 'MMK'),0)::float f
                            from journal_line where account_id = ${id}`;
    return { k: r2(b.k), f: r2(b.f) };
  };
  const code = async (c) => r2((await sql`select coalesce(sum(jl.base_amount),0)::float v from journal_line jl
    join account a on a.id = jl.account_id where a.company_id = ${co.id} and a.code = ${c}`)[0].v);
  const move = (o) => P.postCashTransfer({ companyId: co.id, docDate: DAY, fromLocationId: wh.id, toLocationId: wh.id, ...o });

  console.log("\n  kyat changed into yuan");
  await move({ fromAccountId: uab.id, toAccountId: yuan.id, amount: 1_180_000, fcAmount: 2000 });
  const bank0 = await bal(uab.id);
  await move({ fromAccountId: uab.id, toAccountId: yuan.id, amount: 15_300_000, fcAmount: 25_500, fee: 5000, reference: "UAB FX 4471" });
  let y = await bal(yuan.id);
  check("Yuan Cash holds ¥27,500 that cost 16,480,000 (average 599.27)", y.f === 27_500 && y.k === 16_480_000, JSON.stringify(y));
  check("the bank paid 15,300,000 and a fee of 5,000", r2(bank0.k - (await bal(uab.id)).k) === 15_305_000);
  check("the fee is a bank charge, not part of the yuan's cost", (await code("6309")) === 5000);
  check("an exchange is no gain or loss", (await code("6340")) === 0);
  await refuses("kyat cannot be posted straight into Yuan Cash",
    () => P.postCashVoucher({ companyId: co.id, docDate: DAY, locationId: wh.id,
      lines: [{ accountId: yuan.id, amount: 1000 }, { accountId: till.id, amount: -1000 }] }), /denominated in CNY/);
  await refuses("yuan are not changed straight into baht",
    () => move({ fromAccountId: yuan.id, toAccountId: thb.id, amount: 0, fcAmount: 100 }), /through kyat/);

  console.log("\n  a yuan bill paid from Yuan Cash");
  const bill = await P.postPurchaseWithReceipt({ companyId: co.id, partnerId: sz.id, locationId: wh.id,
    docDate: DAY, dueDate: DAY, currency: "CNY", exchangeRate: 610, lines: [{ itemId: item.id, qty: 100, unitPrice: 100 }] });
  const ap0 = await code("2110");
  await P.postSupplierPayment({ companyId: co.id, partnerId: sz.id, docDate: DAY, cashAccountId: yuan.id,
    currency: "CNY", exchangeRate: 620, locationId: wh.id, allocations: [{ invoiceId: bill.id, amount: 10_000 }] });
  y = await bal(yuan.id);
  check("¥10,000 left Yuan Cash at its cost: 5,992,727.27, not at 620", y.f === 17_500 && r2(16_480_000 - y.k) === 5_992_727.27, JSON.stringify(y));
  check("the bill was relieved at its own rate: 6,100,000", r2((await code("2110")) - ap0) === 6_100_000);
  check("exchange gain 107,272.73 (bill 6,100,000 against yuan costing 5,992,727.27)", (await code("6340")) === -107_272.73);
  const [open1] = await sql`select outstanding::float o from v_open_item where document_id = ${bill.id}`;
  check("the bill is settled", r2(open1?.o) === 0);

  console.log("\n  spending the last yuan");
  const bill2 = await P.postPurchaseWithReceipt({ companyId: co.id, partnerId: sz.id, locationId: wh.id,
    docDate: DAY, dueDate: DAY, currency: "CNY", exchangeRate: 605, lines: [{ itemId: item.id, qty: 175, unitPrice: 100 }] });
  await refuses("more yuan than Yuan Cash holds cannot be paid from it",
    () => P.postSupplierPayment({ companyId: co.id, partnerId: sz.id, docDate: DAY, cashAccountId: yuan.id,
      currency: "CNY", exchangeRate: 605, locationId: wh.id, allocations: [{ invoiceId: bill2.id, amount: 17_500 }], advance: 0 })
      .then(() => P.postSupplierPayment({ companyId: co.id, partnerId: sz.id, docDate: DAY, cashAccountId: yuan.id,
        currency: "CNY", exchangeRate: 605, locationId: wh.id, allocations: [], advance: 1 })), /holds only/);
  y = await bal(yuan.id);
  check("paying the last ¥17,500 leaves Yuan Cash at ¥0 and 0 K together", y.f === 0 && y.k === 0, JSON.stringify(y));

  console.log("\n  yuan sold back for kyat");
  await move({ fromAccountId: uab.id, toAccountId: yuan.id, amount: 600_000, fcAmount: 1000 });
  const g0 = await code("6340");
  await move({ fromAccountId: yuan.id, toAccountId: uab.id, amount: 650_000, fcAmount: 1000 });
  y = await bal(yuan.id);
  check("¥1,000 bought at 600 and sold at 650: gain 50,000", r2((await code("6340")) - g0) === -50_000 && y.f === 0 && y.k === 0);

  const [{ v: tb }] = await sql`select coalesce(sum(base_amount),0)::float v from journal_line where company_id = ${co.id}`;
  check("trial balance balances", r2(tb) === 0);
} catch (e) {
  failures++;
  console.error("  CRASH ", e);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(failures ? `\n  ${failures} FAILED` : "\n  all foreign cash checks passed");
process.exit(failures ? 1 : 0);
