// Fiscal years open by themselves (0308).
//
//   npx tsx scripts/test-fiscal-years.mjs
//
// Everything happens on companies made inside one transaction, rolled back.
import postgres from "postgres";

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", onnotice: () => {}, max: 1 });
let failures = 0;
const check = (label, ok, detail = "") => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  ${detail}`}`); };
const undo = new Error("rollback");

await sql.begin(async (tx) => {
  const shop = async (start) => {
    const [c] = await tx`insert into company (code, name, base_currency) values (${"T" + Math.random().toString(36).slice(2, 8)}, 'Year test', 'MMK') returning id`;
    if (start) await tx`insert into fiscal_year (company_id, code, start_date, end_date)
      values (${c.id}, 'first', ${start}::date, (${start}::date + interval '1 year' - interval '1 day')::date)`;
    return c.id;
  };
  const years = async (co) => tx`
    select code, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e, status,
           (select count(*)::int from fiscal_period p where p.fiscal_year_id = y.id and p.status = 'OPEN') as months
      from fiscal_year y where company_id = ${co} order by start_date`;
  const covered = async (co, d) => (await tx`select fn_fiscal_year_for(${co}, ${d}::date) as y`)[0].y !== null;
  const [t] = await tx`select to_char(fn_shop_today(), 'YYYY-MM-DD') as today, extract(year from fn_shop_today())::int as y,
    to_char(fn_shop_today() + interval '3 months', 'YYYY-MM-DD') as ahead, to_char(fn_shop_today() + interval '16 months', 'YYYY-MM-DD') as far`;

  // A shop that started two years ago and never opened another year.
  const old = await shop(`${t.y - 2}-01-01`);
  check("today is refused before", !(await covered(old, t.today)));
  await tx`select fn_open_fiscal_years(${old})`;
  const a = await years(old);
  check("today can post", await covered(old, t.today));
  check("and the next three months", await covered(old, t.ahead));
  check("a date over a year ahead is still refused", !(await covered(old, t.far)));
  check("no gap between years", a.every((y, i) => i === 0 || +new Date(y.s) - +new Date(a[i - 1].e) === 86400000), JSON.stringify(a));
  check("twelve open months in each new year", a.slice(1).every((y) => y.months === 12 && y.status === "OPEN"), JSON.stringify(a));
  check("a calendar year is named by its year", a[1].code === String(t.y - 1), a[1].code);
  await tx`select fn_open_fiscal_years(${old})`;
  check("asked again, nothing more is made", (await years(old)).length === a.length);

  const april = await shop(`${t.y - 2}-04-01`);
  await tx`select fn_open_fiscal_years(${april})`;
  const b = await years(april);
  check("an April year stays April to March", b[1].s === `${t.y - 1}-04-01` && b[1].e === `${t.y}-03-31` && b[1].code === `${t.y - 1}-${String(t.y).slice(2)}`, JSON.stringify(b[1]));

  // Opening figures sit on the day before the start.
  const fresh = await shop(`${t.y}-01-01`);
  await tx`select fn_open_fiscal_years(${fresh}, ${`${t.y - 1}-12-31`}::date)`;
  check("the day before the first year opens that year", await covered(fresh, `${t.y - 1}-12-31`) && (await years(fresh))[0].months === 12);
  const n = (await years(fresh)).length;
  await tx`select fn_open_fiscal_years(${fresh}, ${`${t.y - 30}-01-01`}::date)`;
  await tx`select fn_open_fiscal_years(${fresh}, ${`${t.y + 50}-01-01`}::date)`;
  check("a mistyped year opens nothing", (await years(fresh)).length === n);

  const shut = await shop(`${t.y}-01-01`);
  await tx`update fiscal_year set status = 'CLOSED' where company_id = ${shut}`;
  await tx`select fn_open_fiscal_years(${shut}, ${`${t.y - 1}-06-01`}::date)`;
  check("nothing opens before a closed year", (await years(shut)).length === 1);

  const empty = await shop(null);
  await tx`select fn_open_fiscal_years(${empty})`;
  check("a company not set up yet is left alone", (await years(empty)).length === 0);
  throw undo;
}).catch((e) => { if (e !== undo) { failures++; console.log("  FAIL ", e.message); } });

await sql.end();
console.log(failures ? `\n  ${failures} failed` : "\n  all passed (rolled back)");
process.exit(failures ? 1 : 0);
