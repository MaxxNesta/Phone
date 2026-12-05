import { PartnerTabs } from "@/components/partner-tabs";
import { getCompany, getBranches } from "@/lib/queries";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { getOutstandingSummary, partnerIdsOf } from "@/lib/partner-ledger";
import { OutstandingSummaryView } from "@/components/outstanding-summary-view";
import { HelpHint } from "@/components/help-hint";

const short = (n: number) => (Math.abs(n) >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.round(n).toLocaleString("en-US"));

export const metadata = { title: "Supplier outstanding summary" };

/** The supplier side of the Outstanding Summary (2026-11-25): a line a supplier, from the supplier ledger. */
export default async function SupplierSummaryPage({ searchParams }: { searchParams: Promise<{ branch?: string; partner?: string; from?: string; to?: string; voided?: string }> }) {
  const sp = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;
  const branch = await scopedBranch(sp.branch);
  const branches = await seenBranches((await getBranches(company.id)) as unknown as { id: string; code: string; name: string }[]);
  const [suppliers, rows] = await Promise.all([
    sql`select id, code, name from business_partner where company_id = ${company.id} and is_supplier order by code`,
    getOutstandingSummary(company.id, "SUPPLIER", { branchId: branch, partnerIds: partnerIdsOf(sp.partner), from: sp.from || null, to: sp.to || null, showVoided: sp.voided === "1" }),
  ]);
  return (
    <>
      {/* Title and the tabs on one row, as on the ledgers (2026-12-05). */}
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">Purchases · {rows.length.toLocaleString("en-US")} suppliers · {short(rows.reduce((t, r) => t + r.balance, 0))} outstanding</span>
          <h1>Supplier outstanding summary</h1>
          <HelpHint>
            One line a supplier: opening, purchases, returns, discounts and payments in the period, then what is paid
            ahead (prepaid, part of the balance) and the balance. The same figures as the supplier ledger.
          </HelpHint>
        </div>
        <PartnerTabs side="SUPPLIER" active="summary" />
      </div>
      <OutstandingSummaryView side="SUPPLIER" rows={rows} branches={branches} partners={suppliers as never} sp={{ ...sp, branch: branch ?? "" }} base="/payables/summary" />
    </>
  );
}
