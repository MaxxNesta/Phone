import Link from "next/link";
import { todayLocal } from "@/lib/format";
import { sql } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { onlyMyLocations, scopedBranch, seenBranches, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { channelsAt } from "@/lib/payment-channels";
import { getPartnerLedger, partnerIdsOf } from "@/lib/partner-ledger";
import { nonTradePeople, recordableAccounts } from "@/lib/non-trade";
import { nonTradeAction } from "@/lib/non-trade-actions";
import { PartnerTabs } from "@/components/partner-tabs";
import { PartnerLedgerView } from "@/components/partner-ledger-view";
import { HelpHint } from "@/components/help-hint";
import { NonTradeForm, type NonTradeKind } from "@/components/non-trade-form";

/**
 * Other receivables and payables (0290): the Other tab of Receivables and of
 * Payables. The list is the customer and supplier ledger's own view (a row a
 * person, opening to their documents with the running balance), read on Other
 * Receivables and Other Payables together; the entry form is the Receive
 * payment form's layout.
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
  const [people, ledger] = await Promise.all([
    sql`select id, code, name from business_partner where company_id = ${user.companyId} and is_non_trade order by code`,
    getPartnerLedger(user.companyId, recv ? "OTHER_RECEIVABLE" : "OTHER_PAYABLE",
      { branchId: branch, partnerIds: partnerIdsOf(partner), from: sp.from || null, to: sp.to || null, showVoided: sp.voided === "1" }),
  ]);
  const base = `/${side}/other`;
  const entry = (kind: NonTradeKind) => `${base}/new?kind=${kind}`;
  // Each tab starts with what makes its balance: lending makes a receivable, borrowing a payable.
  const actions = can(user, "accounting.post") ? (recv
    ? <><Link className="pl-export" href={entry("pay")}>Lend money</Link><Link className="pl-ghost" href={entry("receive")}>Receive back</Link></>
    : <><Link className="pl-export" href={entry("receive")}>Borrow money</Link><Link className="pl-ghost" href={entry("pay")}>Pay back</Link></>) : null;
  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <h1>{recv ? "Other receivables" : "Other payables"}</h1>
          <HelpHint>
            {recv
              ? "Money people owe the shop outside buying and selling: a staff loan, a deposit paid to a landlord, a charge someone has to repay. Lending makes it; money received back clears it."
              : "Money the shop owes people outside buying and selling: a loan from the owner or a friend, a bill someone paid for the shop. Borrowing makes it; paying back clears it."}
            {" "}One balance a person across both tabs, on Other Receivables and Other Payables; open a person for every document with the running balance.
            Rent itself is an expense, not a receivable: pay it from Cash &amp; bank. Courier, carriage and landed-cost charges stay in Payable (Other), under Payables.
          </HelpHint>
        </div>
        <PartnerTabs side={recv ? "CUSTOMER" : "SUPPLIER"} active="other" />
      </div>
      <PartnerLedgerView side={recv ? "OTHER_RECEIVABLE" : "OTHER_PAYABLE"} branches={branches} ledger={ledger}
        partners={people as never} sp={{ ...sp, partner, branch: branch ?? "" }} base={base} actions={actions}
        empty={people.length
          ? `Nothing recorded yet. ${recv ? "Lend money" : "Borrow money"} to start.`
          : <>No one yet. <Link href="/partners/new?role=non-trade" style={{ color: "var(--link)" }}>Add a person</Link> with Non-trade ticked first.</>} />
    </>
  );
}

const KINDS: NonTradeKind[] = ["pay", "receive", "they-owe", "we-owe"];

/** The entry page: the person, how the money moved (or the other account), the amount. */
export async function NonTradeEntry({ side, kind, person }: { side: Side; kind: string; person?: string }) {
  const user = await requirePermission("accounting.post");
  const recv = side === "receivables";
  const k = KINDS.includes(kind as NonTradeKind) ? kind as NonTradeKind : recv ? "pay" : "receive";
  const branches = await onlyMyLocations((await getBranches(user.companyId)) as unknown as { id: string; code: string; name: string }[]);
  const [people, channels, accounts] = await Promise.all([
    seenLocations().then((seen) => nonTradePeople(user.companyId, seen)),
    channelsAt(user.companyId, branches.length === 1 ? branches[0].id : null),
    recordableAccounts(user.companyId),
  ]);
  return (
    <NonTradeForm action={nonTradeAction} side={side} kind={k} today={todayLocal()} initialPersonId={person}
      people={people.map((p) => ({ id: p.id, code: p.code, name: p.name, net: p.receivable - p.payable }))}
      channels={channels} accounts={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
      branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))} />
  );
}
