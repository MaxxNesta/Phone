import { todayLocal } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { createCreditNote } from "@/lib/actions";
import { NoteForm } from "@/components/note-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export default async function NewCreditNote({
  searchParams,
}: {
  searchParams: Promise<{ invoice?: string }>;
}) {
  const { invoice } = await searchParams;
  const t = await getTranslations("salesCreditNotesNew");
  const tc = await getTranslations("common");
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">{tc("noCompany")}</div>;

  /* A note always names an invoice, so this page is only reachable with one.
     Without it there is nothing to reduce and no balance to check against. */
  const [inv] = invoice
    ? await sql`
        select d.id, d.doc_no, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
               d.partner_id, p.name as partner_name, d.gross_total,
               coalesce((select outstanding from v_open_item where document_id = d.id), 0) as outstanding,
               -- What is left of the sale after earlier returns and notes: a
               -- note may reach past what is owed (paid invoices) up to here.
               d.gross_total - coalesce((select sum(rr.gross_total) from document rr
                  where fn_current_document(rr.source_document_id) = fn_current_document(d.id)
                    and rr.doc_type in ('SALES_RETURN', 'CREDIT_NOTE') and rr.status = 'POSTED'
                    and rr.reversed_by_document_id is null and rr.reverses_document_id is null), 0) as remaining
          from document d
          join business_partner p on p.id = d.partner_id
         where d.id = ${invoice} and d.company_id = ${co.id}
           and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'`
    : [];
  if (!inv) notFound();

  const taxCodes = await sql`
    select t.id, t.code, fn_tax_rate_on(t.id, fn_shop_today()) as rate
      from tax_code t
     where t.company_id = ${co.id} and t.is_active
       and fn_tax_rate_on(t.id, fn_shop_today()) is not null
     order by t.code`;

  return (
    <>
      <ErpCrumbs steps={[
        { label: t("salesInvoices"), href: "/sales/invoices" },
        { label: inv.doc_no as string, href: `/documents/${inv.id}` },
        { label: t("creditNote") },
      ]} />
      <div className="page-head">
        <h1>{t("creditNote")}</h1>
        <HelpHint>
          {t("help1")}
          <br /><br />
          {t("help2")}
          <br /><br />
          {t("help3")}
        </HelpHint>
      </div>

      <NoteForm
        kind="credit"
        invoice={inv as never}
        taxCodes={taxCodes as never}
        today={todayLocal()}
        action={createCreditNote}
      />
    </>
  );
}
