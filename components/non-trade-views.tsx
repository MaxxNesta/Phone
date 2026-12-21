import Link from "next/link";
import { sql } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { getBranches, branchFilterOn } from "@/lib/queries";
import { nonTradeAccounts } from "@/lib/posting";
import { getPartnerLedger, partnerIdsOf } from "@/lib/partner-ledger";
import { PartnerTabs } from "@/components/partner-tabs";
import { PartnerLedgerView } from "@/components/partner-ledger-view";
import { HelpHint } from "@/components/help-hint";

/**
 * Other receivables and payables (0290): the Other tab of Receivables and of
 * Payables. The list is the customer and supplier ledger's own view (a row a
 * person, opening to their documents with the running balance), read on Other
 * Receivables and Other Payables together. Money in and out is the Cash & bank
 * vouchers' own job: a line on either account there names the person.
 */
type Side = "receivables" | "payables";
type Sp = { branch?: string; partner?: string; from?: string; to?: string; voided?: string };

export async function NonTradeLedger({ side, sp }: { side: Side; sp: Sp }) {
  const user = await requirePermission("accounting.view");
  const recv = side === "receivables";
  // Someone limited to a branch sees that branch only, whatever the link asks for.
  const branch = await scopedBranch(sp.branch);
  const branches = await seenBranches((await getBranches(user.companyId)) as unknown as { id: string; code: string; name: string }[]);
  const partner = sp.partner ?? "";
  const acc = (await nonTradeAccounts(sql, user.companyId))[recv ? "receivable" : "payable"];
  const [people, ledger, [lump]] = await Promise.all([
    sql`select id, code, name from business_partner where company_id = ${user.companyId} and is_non_trade order by code`,
    getPartnerLedger(user.companyId, recv ? "OTHER_RECEIVABLE" : "OTHER_PAYABLE",
      { branchId: branch, partnerIds: partnerIdsOf(partner), from: sp.from || null, to: sp.to || null, showVoided: sp.voided === "1" }),
    // A lump sum with no name (2026-12-22): this tab's account, lines naming nobody.
    acc ? sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
               where jl.company_id = ${user.companyId} and jl.account_id = ${acc} and jl.partner_id is null
                 ${sp.to ? sql`and je.entry_date <= ${sp.to}::date` : sql``} ${branchFilterOn(sql`jl`, branch)}` : [{ v: 0 }],
  ]);
  const lumpSum = (recv ? 1 : -1) * Number(lump?.v ?? 0);
  const base = `/${side}/other`;
  // Cash in and cash out are the Cash & bank vouchers themselves, opened with
  // the line on this account; a bank voucher or a journal takes the person the same way.
  const voucher = (dir: "payment" | "receipt") => `/finance/cash-${dir}?other=${recv ? "receivable" : "payable"}`;
  // First the one that makes this tab's balance: cash out to someone makes a receivable, cash in from someone a payable.
  // No cash (an insurance claim approved, an asset sold on credit, a bill they paid for us): a journal.
  const noCash = <Link className="pl-ghost" href={`/finance/journal?other=${recv ? "receivable" : "payable"}`}>No cash</Link>;
  const actions = can(user, "accounting.post") ? (recv
    ? <><Link className="pl-export" href={voucher("payment")}>Cash out</Link><Link className="pl-ghost" href={voucher("receipt")}>Cash in</Link>{noCash}</>
    : <><Link className="pl-export" href={voucher("receipt")}>Cash in</Link><Link className="pl-ghost" href={voucher("payment")}>Cash out</Link>{noCash}</>) : null;
  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <h1>{recv ? "Other receivables" : "Other payables"}</h1>
          <HelpHint>
            {recv
              ? "Money people owe the shop outside buying and selling: a staff loan, a deposit paid to a landlord, an approved insurance claim, an old asset sold on credit. Cash out to them, or a claim with no cash, makes it; cash in from them clears it."
              : "Money the shop owes people outside buying and selling: a loan from the owner or a friend, a bill someone paid for the shop. Cash in from them, or a bill with no cash, makes it; cash out to them clears it."}
            {" "}Cash out and Cash in open the ordinary Cash payment or Cash receipt with the line on this account; No cash opens a Journal voucher for a claim or bill with no money moving. Choose the person on the line, or No name for a lump sum. A bank voucher works the same way; an asset sold on credit is disposed of with its proceeds to Other Receivables and the buyer named.
            Open a person for every document with the running balance.
            Rent itself is an expense, not a receivable: pay it from Cash &amp; bank. Courier, carriage and landed-cost charges stay in Payable (Other), under Payables.
          </HelpHint>
        </div>
        <PartnerTabs side={recv ? "CUSTOMER" : "SUPPLIER"} active="other" />
      </div>
      {Math.abs(lumpSum) > 0.005 && !partner && (
        <p className="nt-lump">
          <span>No name (lump sum)</span>
          <strong>{lumpSum.toLocaleString("en-US", { maximumFractionDigits: 0 })} K</strong>
          <span className="page-sub">{recv ? "owed to us" : "we owe"} on {recv ? "Other Receivables" : "Other Payables"} with no person named, besides the people below.</span>
          <Link href={`/finance/general-ledger?account=${acc}${sp.to ? `&to=${sp.to}` : ""}`}>Open in the General Ledger</Link>
        </p>
      )}
      <PartnerLedgerView side={recv ? "OTHER_RECEIVABLE" : "OTHER_PAYABLE"} branches={branches} ledger={ledger}
        partners={people as never} sp={{ ...sp, partner, branch: branch ?? "" }} base={base} actions={actions}
        empty={people.length
          ? `Nothing recorded yet. ${recv ? "Cash out to someone" : "Cash in from someone"} to start.`
          : <>No one yet. <Link href="/partners/new?role=non-trade" style={{ color: "var(--link)" }}>Add a person</Link> with Non-trade ticked first.</>} />
    </>
  );
}
