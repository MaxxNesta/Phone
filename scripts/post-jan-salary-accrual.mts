// January 2026 salary accrual from the old books (Journal Transaction.xlsx,
// sa26010048 "Salary for Jan'26"): Salary 1,250,000 against Accrued Expense,
// owed at the month's end. The January loaders took only the supplier lines
// from that file; rent, fees and depreciation were posted on their own, this
// one was left out. DEV only; does nothing if it is already there.
// Run: npx tsx --env-file=.env scripts/post-jan-salary-accrual.mts [--dry]
import { sql } from "../lib/db";
import { postJournalVoucher } from "../lib/posting";

const dry = process.argv.includes("--dry");
const [co] = await sql`select id, name from company order by created_at limit 1`;
if (!/\bDEV\b/.test(co.name)) throw new Error(`${co.name} is not DEV.`);
const [done] = await sql`select doc_no from document where company_id = ${co.id} and doc_type = 'JOURNAL_VOUCHER' and reference = 'sa26010048' and status = 'POSTED'`;
if (done) { console.log(`Already posted as ${done.doc_no}.`); await sql.end(); process.exit(0); }

const acct = async (code: string) => {
  const [a] = await sql`select id, name from account where company_id = ${co.id} and code = ${code}`;
  if (!a) throw new Error(`Account ${code} is missing`);
  return a;
};
const [salary, accrued] = await Promise.all([acct("6110"), acct("2140")]);
const [main] = await sql`select id from location where company_id = ${co.id} and code = 'MAIN'`;
console.log(`Dr ${salary.name} 1,250,000 / Cr ${accrued.name} 1,250,000 on 2026-01-31 at MAIN${dry ? " (dry run)" : ""}`);
if (!dry) {
  const v = await postJournalVoucher({
    companyId: co.id, locationId: main.id, docDate: "2026-01-31", memo: "Salary for Jan'26", reference: "sa26010048",
    lines: [{ accountId: salary.id, amount: 1250000 }, { accountId: accrued.id, amount: -1250000 }],
  });
  console.log("Posted", v);
}
await sql.end();
