import { todayLocal } from "@/lib/format";
import { onlyMyLocations, seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { getSettlementData, createSupplierPayment } from "@/lib/actions";
import { getCompany, getBranches } from "@/lib/queries";
import { SettlementForm } from "@/components/settlement-form";
import { channelsAt } from "@/lib/payment-channels";
import { hundiAgents } from "@/lib/hundi";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function PaySupplier({
  searchParams,
}: {
  searchParams: Promise<{ partner?: string; invoice?: string; all?: string; advance?: string }>;
}) {
  const { partner, invoice, all, advance } = await searchParams;
  const { partners, invoices, cashAccounts, advances, fx } = await getSettlementData("pay");
  const company = await getCompany();
  // A receipt or payment is written at the person's own branch.
  const branches = company ? await onlyMyLocations((await getBranches(company.id)) as unknown as { id: string }[]) : [];
  const today = todayLocal();
  const channels = company
    ? await channelsAt(company.id, branches.length === 1 ? (branches[0] as { id: string }).id : null)
    : [];

  if (partners.length === 0 || cashAccounts.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Payables", href: "/payables" },
          { label: "Pay a supplier" },
        ]} />
        <div className="page-head">
          <h1>Pay a supplier</h1>
        </div>
        <div className="alert">
          {partners.length === 0 && <div>No suppliers yet.</div>}
          {cashAccounts.length === 0 && (
            <div>No cash or bank account is marked as a till.</div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <SettlementForm
        kind="pay"
        action={createSupplierPayment}
        channels={channels}
        hundiAgents={(company ? await hundiAgents(company.id, await seenLocations()) : []).map((a) => ({ id: a.id, name: a.name, held: a.held, owed: a.owed }))}
        partners={partners as never}
        invoices={invoices as never}
        cashAccounts={cashAccounts as never}
        branches={branches as never}
        today={today}
        initialPartnerId={partner}
        initialInvoiceId={invoice}
        initialAll={all === "1"}
        initialUseAdvance={advance === "1"}
        advances={advances as never}
        help={<HelpHint>
          Choose a supplier to see their open bills, then apply what you are paying against each one.{" "}
          <Link href="/payables" style={{ color: "var(--link)" }}>See everything outstanding</Link>
        </HelpHint>}
        fx={fx}
      />
    </>
  );
}
