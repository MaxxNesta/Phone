// Adds fixed-asset subcategories with their own accounts, the way the one-step
// "new subcategory" in Settings does it (lib/fa-actions.ts newCategoryAccounts +
// saveFaCategory): asset, accumulated and expense accounts filed and numbered
// like the last subcategory of the class (1630 · 1730 · 6430 → 1631 · 1731 · 6431).
// A name already there is left alone, so it can run twice.
//
//   DATABASE_URL=... npx tsx scripts/add-fa-subcategories.mts "<company name>" [--dry]
import postgres from "postgres";

const NAMES = ["Shop Fittings (counters & shelves)", "Electrical Equipment", "Service Tools", "Signboard"];
const [company, flag] = process.argv.slice(2);
if (!company) throw new Error('Name the company, e.g. "Artharwaddy Mobile".');
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });

try {
  const [co] = await sql`select id from company where name = ${company}`;
  if (!co) throw new Error(`No company "${company}" in this database.`);
  for (const name of NAMES) {
    if ((await sql`select 1 from fa_category where company_id = ${co.id} and lower(name) = lower(${name})`).length) {
      console.log(`  have   ${name}`); continue;
    }
    await sql.begin(async (tx) => {
      const [ref] = await tx`
        select a.parent_id as a_parent, a.code as a_code, x.parent_id as x_parent, x.code as x_code, e.parent_id as e_parent, e.code as e_code
          from fa_category c join account a on a.id = c.asset_account_id join account x on x.id = c.accum_account_id
          join account e on e.id = c.expense_account_id
         where c.company_id = ${co.id} and a.code ~ '^[0-9]+$' and x.code ~ '^[0-9]+$' and e.code ~ '^[0-9]+$'
         order by (c.asset_class = 'TANGIBLE') desc, a.code desc limit 1`;
      if (!ref) throw new Error("No subcategory to copy the numbering from.");
      const free = async (parent: string, want: number | null) => {
        if (want && !(await tx`select 1 from account where company_id = ${co.id} and code = ${String(want)}`).length) return String(want);
        const [m] = await tx`select (max(code::bigint) + 1)::text as code from account
                              where company_id = ${co.id} and parent_id = ${parent} and code ~ '^[0-9]+$'`;
        return m.code as string;
      };
      const make = async (parent: string, code: string, nm: string, type: string) =>
        (await tx`insert into account (company_id, parent_id, code, name, account_type)
                  values (${co.id}, ${parent}, ${code}, ${nm}, ${type}) returning id`)[0].id as string;
      const assetCode = await free(ref.a_parent, null);
      const like = (refCode: string) => Number(assetCode) + Number(refCode) - Number(ref.a_code);
      const accumCode = await free(ref.x_parent, like(ref.x_code)), expenseCode = await free(ref.e_parent, like(ref.e_code));
      const asset = await make(ref.a_parent, assetCode, name, "ASSET");
      const accum = await make(ref.x_parent, accumCode, `Accumulated Dep; ${name}`, "ASSET");
      const expense = await make(ref.e_parent, expenseCode, `Depreciation For ${name}`, "EXPENSE");
      // As saveFaCategory: cost and accumulated are investing, the expense a non-cash add-back.
      await tx`update account set
                 cash_flow_class = case when id = ${expense} then 'OPERATING' else 'INVESTING' end,
                 indirect_role = case when id = ${expense} then 'NON_CASH' else 'FIXED_ASSET' end,
                 cash_flow_confirmed = true
               where company_id = ${co.id} and id = any(${[asset, accum, expense]})`;
      await tx`insert into fa_category (company_id, code, name, asset_class, asset_account_id, accum_account_id, expense_account_id, default_life_months, is_active)
               values (${co.id}, ${assetCode}, ${name}, 'TANGIBLE', ${asset}, ${accum}, ${expense}, null, true)`;
      console.log(`  ${flag === "--dry" ? "would add" : "added"}  ${assetCode} · ${accumCode} · ${expenseCode}  ${name}`);
      if (flag === "--dry") throw Object.assign(new Error("dry"), { dry: true });
    }).catch((e) => { if (!e.dry) throw e; });
  }
} finally {
  await sql.end();
}
