import { BranchScope } from "@/components/branch-scope";
import { seenLocations } from "@/lib/branch-scope";
import { getCompany, getAdvanceLedger, openBillsByPartner } from "@/lib/queries";
import { AdvancesView } from "@/components/advances-view";
import { HelpHint } from "@/components/help-hint";

export default async function SupplierAdvances({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const locs = await seenLocations();
  const [advances, bills] = await Promise.all([
    getAdvanceLedger(company.id, "SUPPLIER", locs),
    openBillsByPartner(company.id, "PURCHASE_INVOICE", locs),
  ]);

  // What each still owes on open bills, for "Use … on bills".
  const owed: Record<string, number> = {};
  for (const [id, list] of bills) owed[id] = list.reduce((t, b) => t + b.outstanding, 0);
  const holders = new Set(advances.filter((a) => a.remaining > 0.0001).map((a) => a.partner_id)).size;

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">Purchases · {holders} {holders === 1 ? "supplier" : "suppliers"} with money on account</span>
          <h1>Supplier advances</h1>
          <BranchScope />
          <HelpHint>
          Money paid to suppliers before they billed for anything — what they
          still owe us in goods, and which bills the rest has gone to. It is an
          asset until it is applied, never a payable.
        </HelpHint>
        </div>
      </div>
      <AdvancesView side="SUPPLIER" advances={advances} owed={owed} />
    </>
  );
}
