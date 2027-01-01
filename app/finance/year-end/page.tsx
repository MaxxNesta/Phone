import { getCompany, getYearEndPositions } from "@/lib/queries";
import { closeFiscalYear, reopenYear, openEarlierYear } from "@/lib/actions";
import { sql } from "@/lib/db";
import { requireUser, can } from "@/lib/auth";
import { YearEnd } from "@/components/year-end";
import { HelpHint } from "@/components/help-hint";

export default async function YearEndPage() {
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const years = (await getYearEndPositions(company.id)) as unknown as
    Parameters<typeof YearEnd>[0]["years"];
  // Later years open themselves (0308). An earlier one, for invoices older
  // than the first year, is an administrator's to open; never before a closed year.
  const admin = can(await requireUser(), "settings.manage");
  const [edge] = admin ? await sql`
    select to_char(start_date - interval '1 year', 'YYYY')
             || case when to_char(start_date, 'MM-DD') = '01-01' then '' else '-' || to_char(start_date, 'YY') end as before
      from fiscal_year where company_id = ${company.id} and status = 'OPEN'
       and start_date = (select min(start_date) from fiscal_year where company_id = ${company.id})
       and start_date > fn_shop_today() - interval '10 years'` : [];

  return (
    <>
      <div className="page-head">
        <h1>Year end</h1>
        <HelpHint>
          A revenue account records one year&rsquo;s selling. Carried into the
          next it would make April&rsquo;s income statement open with
          March&rsquo;s sales, so at the year end every profit and loss account
          is brought to nil against retained earnings — where the result stops
          being this year&rsquo;s and becomes the company&rsquo;s.
          <br /><br />
          Closing also shuts every period in the year, and that is the point:
          emptying the accounts while leaving the year open lets somebody book
          a March invoice in June, and retained earnings is then quietly wrong
          with nothing on the face of the books to say so.
          <br /><br />
          The close is an ordinary document with a journal entry. Reopening
          voids it rather than editing anything.
        </HelpHint>
      </div>

      {years.length === 0 ? (
        <div className="empty">No fiscal years are set up.</div>
      ) : (
        <YearEnd years={years} closeAction={closeFiscalYear} reopenAction={reopenYear} />
      )}

      {edge?.before && (
        <form action={openEarlierYear} className="actions">
          <button className="ie-btn">Open {edge.before}</button>
          <span className="page-sub">Only for entering invoices older than your first year. New years open by themselves.</span>
        </form>
      )}
    </>
  );
}
