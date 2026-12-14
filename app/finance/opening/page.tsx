import { todayLocal } from "@/lib/format";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { getFinanceData, getFormData, createOpeningBatch, undoOpening } from "@/lib/actions";
import { getCompany, getOpeningBatch } from "@/lib/queries";
import { money, sql } from "@/lib/db";
import { OpeningSetup } from "@/components/opening-setup";
import { HelpHint } from "@/components/help-hint";
import { consignmentOn } from "@/lib/features";
import { ClearOpeningDraft } from "@/components/opening-draft-clear";
import { DeleteButton } from "@/components/confirm-delete";
import { hasModule } from "@/lib/plans";
import { openingAssets } from "@/lib/fa-opening";
import { allCategories } from "@/lib/tree";

/**
 * The cutover screen.
 *
 * Once a batch is posted this becomes a record of it rather than a form. A
 * company opens its books once, and a screen that still offers to do it
 * again is an invitation to double every balance on it.
 */
export default async function OpeningSetupPage() {
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const posted = await getOpeningBatch(company.id);

  if (posted) {
    const { batch, documents } = posted as any;
    const total = (documents as any[]).reduce((s, d) => s + Number(d.gross_total), 0);
    return (
      <>
        <ClearOpeningDraft />
        <div className="page-head">
          <h1>Opening balances</h1>
          <HelpHint>
            Balances as at the day before {batch.cutover_date}, the first day in this system.
          </HelpHint>
        </div>

        <div className="tb-verdict ok" style={{ marginBottom: "1rem" }}>
          <CheckCircle2 size={16} aria-hidden="true" />
          <div>
            <strong>Opening balances are in.</strong>
            <div className="hint">Posted once; never edited. To correct it, dated on or after the start date:</div>
            <ul className="hint" style={{ margin: "0.35rem 0 0", paddingLeft: "1.1rem" }}>
              <li><strong>Whole opening:</strong> Undo opening below, while nothing is built on it.</li>
              <li><strong>Customer or supplier invoice:</strong> void it on its page, or a credit or debit note.</li>
              <li><strong>Stock:</strong> a stock adjustment.</li>
              <li><strong>Cash, bank, capital and other lines:</strong> a journal voucher against Opening Balance Equity.</li>
              <li><strong>Fixed assets:</strong> a journal voucher, linked in Fixed Assets › Journal reconciliation.</li>
            </ul>
          </div>
        </div>

        <section>
          <div className="card">
            <div className="card-head">
              <h2>What it wrote</h2>
              <span className="page-sub">{documents.length} documents</span>
            </div>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Document</th><th>Type</th><th>Partner</th>
                    <th>Their reference</th><th className="r">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(documents as any[]).map((d) => (
                    <tr key={d.id}>
                      <td className="code">
                        <Link href={`/documents/${d.id}`} style={{ color: "var(--link)" }}>
                          {d.doc_no}
                        </Link>
                      </td>
                      <td>{d.doc_type === "OPENING_BALANCE" ? "Opening balance"
                          : d.doc_type === "SALES_INVOICE" ? "Opening receivable"
                          : d.doc_type === "CUSTOMER_RECEIPT" ? "Customer advance"
                          : d.doc_type === "SUPPLIER_PAYMENT" ? "Supplier advance"
                          : "Opening payable"}</td>
                      <td>{d.partner_name ?? ""}</td>
                      <td className="code">{d.reference ?? ""}</td>
                      <td className="r">{money(d.gross_total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td colSpan={4}>Total</td><td className="r">{money(total)}</td></tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>

        <div className="actions" style={{ marginTop: "1rem" }}>
          <Link href="/ledger" className="btn ghost">Check the trial balance</Link>
          <Link href="/items/stock" className="btn ghost">Check opening stock</Link>
          <DeleteButton action={undoOpening} className="btn ghost danger" label="Undo opening"
            pendingLabel="Undoing…" confirmLabel="Undo opening" failTitle="The opening cannot be undone yet"
            title={`Undo the opening as at ${batch.cutover_date}?`}
            detail={
              <ul className="confirm-list" style={{ textAlign: "left" }}>
                <li>All {documents.length} documents are voided together and kept in the history.</li>
                <li>The opening screen returns with the entries filled in, to correct and post again.</li>
                <li>Refused while anything is built on it: a paid invoice, a used deposit, opening stock sold or moved, or depreciation posted since.</li>
              </ul>
            }>
            <input name="reason" required maxLength={300} placeholder="Why (required)" aria-label="Why the opening is undone"
              style={{ flexBasis: "100%" }} />
          </DeleteButton>
        </div>
      </>
    );
  }

  const faOn = hasModule(company as never, "fixed_assets");
  const [finance, form, held, fa, categories, early, undone] = await Promise.all([getFinanceData(), getFormData(),
    // Deposits go in per customer or supplier (steps 3 and 4), so the
    // advances accounts are not offered as a nameless line in step 5.
    sql`select account_id from system_account
         where company_id = ${company.id} and role in ('CUSTOMER_ADVANCE', 'SUPPLIER_ADVANCE')`,
    // The asset register fills the fixed assets step; its accounts are then not typed.
    faOn ? openingAssets(company.id) : null, allCategories(company.id),
    // The posting refuses a start date after any posted document (they would
    // count twice); the earliest ones let the screen say so before Post.
    // An undone opening and its reversals net to nothing and do not count.
    sql`select id, doc_no, to_char(doc_date, 'YYYY-MM-DD') as date, coalesce(memo, '') as memo from document d
         where company_id = ${company.id} and status in ('POSTED', 'REVERSED') and opening_batch_id is null
           and not exists (select 1 from document o where o.id = d.reverses_document_id and o.opening_batch_id is not null)
         order by doc_date, doc_no limit 50`,
    // The entries of the last undone opening, for a browser that holds no draft.
    sql`select draft from opening_batch where company_id = ${company.id} and status = 'REVERSED' and draft is not null
         order by reversed_at desc nulls last limit 1`]);
  const today = todayLocal();

  return (
    <>
      <div className="page-head">
        <h1>Opening balances</h1>
        <HelpHint>
          Stock, customer and supplier balances, cash and other balances on the day
          before you start. Posted once, together, so stock and accounts agree from day one.
        </HelpHint>
      </div>

      <OpeningSetup
        action={createOpeningBatch}
        items={form.items as never}
        categories={categories}
        locations={form.locations as never}
        branches={finance.branches as never}
        customers={form.customers as never}
        suppliers={form.suppliers as never}
        accounts={(finance.accounts as unknown as { id: string }[])
          .filter((a) => !held.some((h) => h.account_id === a.id)) as never}
        today={today}
        consignmentHref={consignmentOn(company as never) ? "/inventory/consignment/receive" : null}
        fa={fa}
        early={early as never}
        restore={undone[0]?.draft ?? null}
      />
    </>
  );
}
