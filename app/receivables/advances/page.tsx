import { BranchScope } from "@/components/branch-scope";
import { seenLocations } from "@/lib/branch-scope";
import { getCompany, getAdvanceLedger, openBillsByPartner } from "@/lib/queries";
import { AdvancesView } from "@/components/advances-view";
import { HelpHint } from "@/components/help-hint";

export default async function CustomerAdvances({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const locs = await seenLocations();
  const [advances, bills] = await Promise.all([
    getAdvanceLedger(company.id, "CUSTOMER", locs),
    openBillsByPartner(company.id, "SALES_INVOICE", locs),
  ]);

  // What each still owes on open invoices, for "Use … on invoices".
  const owed: Record<string, number> = {};
  for (const [id, list] of bills) owed[id] = list.reduce((t, b) => t + b.outstanding, 0);
  const holders = new Set(advances.filter((a) => a.remaining > 0.0001).map((a) => a.partner_id)).size;

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">Sales · {holders} {holders === 1 ? "customer" : "customers"} with money on account</span>
          <h1>Customer advances</h1>
          <BranchScope />
          <HelpHint>
          Money customers have paid before any invoice existed — what is still
          held for them, and which bills the rest has gone to. It is a
          liability until it is applied, never a receivable.
        </HelpHint>
        </div>
      </div>
      <AdvancesView side="CUSTOMER" advances={advances} owed={owed} />
    </>
  );
}
