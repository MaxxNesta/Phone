import { shortDate, todayLocal } from "@/lib/format";
import Link from "next/link";
import { ArrowUpRight, Building2, CheckCircle2, FileText, FileX, Landmark, Package, Undo2 } from "lucide-react";
import { getFinanceData, getFormData, createOpeningBatch, undoOpening } from "@/lib/actions";
import { getCompany, getOpeningBatch, getVariantAttributes } from "@/lib/queries";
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
/** How to correct a posted opening: one card per kind of mistake; only the matching one applies. */
const FIXES = [
  { icon: FileText, wrong: "A customer owes less than entered", fix: "Issue a credit note for the difference.",
    href: "/sales/credit-notes/new", cta: "New credit note" },
  { icon: FileText, wrong: "A supplier is owed less than entered", fix: "Issue a debit note for the difference.",
    href: "/purchases/debit-notes/new", cta: "New debit note" },
  { icon: FileX, wrong: "A customer or supplier balance should not exist", fix: "Void that opening invoice on its own page, while nothing is paid against it.",
    href: "#opening-documents", cta: "See the documents" },
  { icon: Package, wrong: "Stock quantity or cost", fix: "Post a stock adjustment for the difference.",
    href: "/inventory/adjustments/new", cta: "New stock adjustment" },
  { icon: Landmark, wrong: "Cash, bank, capital or a loan", fix: "Post a journal voucher for the difference against Opening Balance Equity.",
    href: "/finance/journal", cta: "Journal vouchers" },
  { icon: Building2, wrong: "Fixed asset cost or depreciation", fix: "Post a journal voucher for the difference, then link it to the asset.",
    href: "/fixed-assets/reconcile", cta: "Journal reconciliation" },
];

export default async function OpeningSetupPage() {
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const posted = await getOpeningBatch(company.id);

  if (posted) {
    const { batch, documents } = posted as any;
    // A voided opening document stays listed, marked, and out of the totals.
    const standing = (documents as any[]).filter((d) => d.status !== "REVERSED");
    const voided = documents.length - standing.length;
    const total = standing.reduce((s, d) => s + Number(d.gross_total), 0);
    return (
      <>
        <ClearOpeningDraft />
        <div className="page-head">
          <h1>Opening balances</h1>
          <HelpHint>
            Balances as at the day before {batch.cutover_date}, the first day in this system.
          </HelpHint>
        </div>

        <div className="ob-hero">
          <div className="ob-hero-main">
            <span className="pill posted"><CheckCircle2 size={13} aria-hidden="true" /> Posted</span>
            <h2>Opening balances are in</h2>
            <p>Figures as at {shortDate(batch.as_at)}. Trading in this system starts {shortDate(batch.cutover_date)}.</p>
          </div>
          <dl className="ob-stats">
            <div><dt>Documents</dt><dd>{standing.length}{voided > 0 && <small className="ob-stat-note"> + {voided} voided</small>}</dd></div>
            <div><dt>Total</dt><dd>{money(total)}</dd></div>
            <div><dt>Start date</dt><dd>{shortDate(batch.cutover_date)}</dd></div>
          </dl>
        </div>

        <section className="ob-fix" aria-labelledby="ob-fix-title">
          <div className="ob-fix-head">
            <h2 id="ob-fix-title">Something wrong?</h2>
            <p>
              Posted opening balances are never edited. Find the one case that matches and do only
              that; everything else stays as it is. Date every correction on or after {shortDate(batch.cutover_date)}.
            </p>
          </div>
          <div className="ob-fix-grid">
            <div className="ob-fix-card lead">
              <span className="ob-fix-icon"><Undo2 size={17} aria-hidden="true" /></span>
              <h3>Several figures are wrong</h3>
              <p>Undo the whole opening while nothing is recorded against it. The entries come back filled in to correct and post again.</p>
              <DeleteButton action={undoOpening} className="btn ghost danger" label="Undo opening"
                pendingLabel="Undoing…" confirmLabel="Undo opening" failTitle="The opening cannot be undone yet"
                title={`Undo the opening as at ${batch.cutover_date}?`}
                detail={
                  <ul className="confirm-list" style={{ textAlign: "left" }}>
                    <li>All {standing.length} standing documents are voided together and kept in the history.</li>
                    <li>The opening screen returns with the entries filled in, to correct and post again.</li>
                    <li>Refused while anything is built on it: a paid invoice, a used deposit, opening stock sold or moved, or depreciation posted since.</li>
                  </ul>
                }>
                <input name="reason" required maxLength={300} placeholder="Why (required)" aria-label="Why the opening is undone"
                  style={{ flexBasis: "100%" }} />
              </DeleteButton>
                </div>
            {FIXES.map(({ icon: Icon, wrong, fix, href, cta }) => (
              <Link key={wrong} href={href} className="ob-fix-card">
                <span className="ob-fix-icon"><Icon size={17} aria-hidden="true" /></span>
                <h3>{wrong}</h3>
                <p>{fix}</p>
                <span className="ob-fix-go">{cta} <ArrowUpRight size={14} aria-hidden="true" /></span>
              </Link>
            ))}
          </div>
        </section>

        <section id="opening-documents">
          <div className="card">
            <div className="card-head">
              <h2>What it wrote</h2>
              <span className="page-sub">{documents.length} documents{voided > 0 ? `, ${voided} voided` : ""}</span>
            </div>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Document</th><th>Type</th><th>Partner</th>
                    <th>Their reference</th><th>Status</th><th className="r">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(documents as any[]).map((d) => (
                    <tr key={d.id} className={d.status === "REVERSED" ? "ob-voided" : undefined}>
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
                      <td>
                        {d.status === "REVERSED"
                          ? <span className="pill reversed" style={{ gap: "0.3em" }}>Voided{d.reversal_no ? <> by <Link href={`/documents/${d.reversal_id}`}>{d.reversal_no}</Link></> : null}</span>
                          : <span className="pill posted">Posted</span>}
                      </td>
                      <td className="r">{d.status === "REVERSED" ? <s aria-label={`${money(d.gross_total)}, voided`}>{money(d.gross_total)}</s> : money(d.gross_total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td colSpan={5}>Total{voided > 0 ? " standing (voided not counted)" : ""}</td><td className="r">{money(total)}</td></tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>

        <div className="actions" style={{ marginTop: "1rem" }}>
          <Link href="/ledger" className="btn ghost">Check the trial balance</Link>
          <Link href="/items/stock" className="btn ghost">Check opening stock</Link>
        </div>
      </>
    );
  }

  const faOn = hasModule(company as never, "fixed_assets");
  const [finance, form, held, fa, categories, early, undone, agents, attributes, years, roles] = await Promise.all([getFinanceData(), getFormData(),
    // Deposits go in per customer or supplier (steps 3 and 4), so the
    // advances accounts are not offered as a nameless line in step 5.
    sql`select account_id from system_account
         where company_id = ${company.id} and role in ('CUSTOMER_ADVANCE', 'SUPPLIER_ADVANCE', 'HUNDI_ADVANCE', 'HUNDI_PAYABLE')`,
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
         order by reversed_at desc nulls last limit 1`,
    sql`select id, code, name, phone from business_partner where company_id = ${company.id} and is_hundi and is_active order by name`,
    // Storage, Colour… so a pasted name finds its product by shape, spelling aside.
    getVariantAttributes(company.id),
    // What the posting needs set up, so each step can say so before Post.
    sql`select to_char(start_date, 'YYYY-MM-DD') as start, to_char(end_date, 'YYYY-MM-DD') as "end" from fiscal_year where company_id = ${company.id}`,
    sql`select role from system_account where company_id = ${company.id} and account_id is not null`]);
  const variants = {
    attributes: attributes.map((a: { id: string; identities: string[] | null }) => ({ id: a.id, identities: a.identities })),
    options: attributes.flatMap((a: { options: { id: string; attribute_id: string; name: string; physical_value: string | null }[] }) => a.options),
  };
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
        agents={agents as never}
        variants={variants}
        fiscalYears={years as never}
        accountRoles={roles.map((r) => r.role as string)}
      />
    </>
  );
}
