import { CustomerScope } from "@/components/customer-scope";
import { PartnerTabs } from "@/components/partner-tabs";
import { getCompany, getBranches } from "@/lib/queries";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { getPartnerLedger, partnerIdsOf } from "@/lib/partner-ledger";
import { PartnerLedgerView } from "@/components/partner-ledger-view";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Customer ledger" };

/**
 * Each customer's sales and payments with a running balance, under their
 * township, as the old Customer Ledger printed them. Money taken before the
 * invoice is a customer advance (Sale Advance): it shows on the day it was
 * received, and applying it to the invoice moves nothing here.
 */
export default async function CustomerLedgerPage({ searchParams }: { searchParams: Promise<{ branch?: string; partner?: string; township?: string; from?: string; to?: string; voided?: string }> }) {
  const sp = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;
  // Someone limited to a branch sees that branch only, whatever the link asks for.
  const branch = await scopedBranch(sp.branch);
  const branches = await seenBranches((await getBranches(company.id)) as unknown as { id: string; code: string; name: string }[]);
  const [customers, towns, ledger] = await Promise.all([
    sql`select id, code, name from business_partner where company_id = ${company.id} and is_customer
          ${sp.township ? (sp.township === "-" ? sql`and coalesce(city, township) is null` : sql`and coalesce(city, township) = ${sp.township}`) : sql``}
        order by code`,
    sql`select distinct coalesce(city, township) as township from business_partner where company_id = ${company.id} and is_customer and coalesce(city, township) is not null order by 1`,
    getPartnerLedger(company.id, "CUSTOMER", { branchId: branch, partnerIds: partnerIdsOf(sp.partner), township: sp.township || null, from: sp.from || null, to: sp.to || null, showVoided: sp.voided === "1" }),
  ]);
  return (
    <>
      {/* Title and the tabs on one row (2026-12-04), the filter strip under them. */}
      <div className="pl-top">
        <div className="page-head">
          <h1>Customer ledger</h1>
          <HelpHint>
            Sales and payments per customer, grouped by township, with the running balance and each township&apos;s total.
            Money taken before the invoice is a customer advance (Sale Advance): it shows on the day it was received.
          </HelpHint>
        </div>
        <PartnerTabs side="CUSTOMER" active="ledger" />
      </div>
      {/* Opened for one customer (their Statement link): say so, with a way back and a way out. */}
      {(() => {
        const ids = partnerIdsOf(sp.partner);
        const one = ids && ids.length === 1 ? (customers as unknown as { id: string; name: string }[]).find((c) => c.id === ids[0]) : null;
        return one ? <CustomerScope id={one.id} name={one.name} what="Statement for" clearHref="/receivables/ledger" /> : null;
      })()}
      <PartnerLedgerView side="CUSTOMER" branches={branches} ledger={ledger} partners={customers as never}
        townships={towns.map((t) => t.township as string)} sp={{ ...sp, branch: branch ?? "" }} base="/receivables/ledger" />
    </>
  );
}
