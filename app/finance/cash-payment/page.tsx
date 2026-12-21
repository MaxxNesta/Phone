import { todayLocal } from "@/lib/format";
import Link from "next/link";
import { getFinanceData, peekVoucherNo, createCashVoucher } from "@/lib/actions";
import { getCompany, otherVoucherStart, voucherToCopy } from "@/lib/queries";
import { VoucherForm } from "@/components/voucher-form";
import { VoucherHelp } from "@/components/voucher-help";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function CashPayment({ searchParams }: { searchParams: Promise<{ other?: string; person?: string; copy?: string; }> }) {
  const { accounts, accountTree, cashAccounts, branches, people, personAccounts, nonTrade } = await getFinanceData();
  const company = await getCompany();
  const { copy, other, person } = await searchParams;
  // "Copy" on a posted voucher — this form, filled from it.
  const from = copy && company ? await voucherToCopy(company.id, copy) : null;
  const today = todayLocal();
  const nextNo = await peekVoucherNo("CASH_VOUCHER", "OUT");

  if (cashAccounts.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Cash & bank" },
          { label: "Cash payment" },
        ]} />
        <div className="page-head">
          <h1>Cash payment</h1>
        </div>
        <div className="alert">No cash account is set up. Mark one in the chart of accounts as a till.</div>
      </>
    );
  }

  return (
    <>
      <ErpCrumbs steps={[
        { label: "Cash & bank" },
        { label: "Cash payment" },
      ]} />
      <div className="page-head">
        <h1>Cash payment</h1>
        <HelpHint>
          Money paid out of the till that isn&rsquo;t against a supplier bill — use{" "}
          <Link href="/payables/pay" style={{ color: "var(--link)" }}>Pay supplier</Link> for that.{" "}
          <Link href="/finance/cash-detail" style={{ color: "var(--link)" }}>View the cash book</Link>
        </HelpHint>
      <span className="actions">
        <VoucherHelp kind="cash" />
      </span>
      </div>

      <VoucherForm
        people={people}
        personAccounts={personAccounts}
        kind="cash"
        action={createCashVoucher}
        accounts={accounts as never}
        accountTree={accountTree as never}
        branches={branches as never}
        moneyAccounts={(cashAccounts as unknown as { currency: string | null }[]).filter((a) => !a.currency) as never}
        today={today}
        nextNo={nextNo}
        companyName={company?.name ?? ""}
        initial={from?.initial ?? otherVoucherStart(other, person, nonTrade)}
        presetDirection="out"
      />
    </>
  );
}
