import { PartnerTabs } from "@/components/partner-tabs";
import { getCompany, getBranches } from "@/lib/queries";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { getPartnerLedger, partnerIdsOf } from "@/lib/partner-ledger";
import { PartnerLedgerView } from "@/components/partner-ledger-view";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Supplier ledger" };

/**
 * Each supplier's purchases and payments with a running balance, as the old
 * system printed them. A payment made ahead of the bill is a supplier advance:
 * it shows on the day it was paid and the balance goes below zero until the
 * bill arrives; applying it moves nothing here.
 */
export default async function SupplierLedgerPage({ searchParams }: { searchParams: Promise<{ branch?: string; partner?: string; supplier?: string; from?: string; to?: string; voided?: string }> }) {
  const sp = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;
  // Someone limited to a branch sees that branch only, whatever the link asks for.
  const branch = await scopedBranch(sp.branch);
  const branches = await seenBranches((await getBranches(company.id)) as unknown as { id: string; code: string; name: string }[]);
  const partner = sp.partner || sp.supplier || "";
  const [suppliers, ledger] = await Promise.all([
    sql`select id, code, name from business_partner where company_id = ${company.id} and is_supplier order by code`,
    getPartnerLedger(company.id, "SUPPLIER", { branchId: branch, partnerIds: partnerIdsOf(partner), from: sp.from || null, to: sp.to || null, showVoided: sp.voided === "1" }),
  ]);
  return (
    <>
      {/* Title and the tabs on one row (2026-12-04), the filter strip under them. */}
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">Purchases</span>
          <h1>Supplier ledger</h1>
          <HelpHint>
            Purchases and payments per supplier, with the running balance. A payment made before the bill is a supplier
            advance (Purchase Advance): it shows on the day it was paid, and the balance stays below zero until the bill it
            is applied to arrives.
          </HelpHint>
        </div>
        <PartnerTabs side="SUPPLIER" active="ledger" />
      </div>
      <PartnerLedgerView side="SUPPLIER" branches={branches} ledger={ledger} partners={suppliers as never} sp={{ ...sp, partner, branch: branch ?? "" }} base="/payables/ledger" />
    </>
  );
}
