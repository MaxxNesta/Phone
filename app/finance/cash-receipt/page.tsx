import { todayLocal } from "@/lib/format";
import Link from "next/link";
import { getFinanceData, peekVoucherNo, createCashVoucher } from "@/lib/actions";
import { getCompany, otherVoucherStart, voucherToCopy } from "@/lib/queries";
import { VoucherForm } from "@/components/voucher-form";
import { VoucherHelp } from "@/components/voucher-help";
import { HelpHint } from "@/components/help-hint";

export default async function CashReceipt({ searchParams }: { searchParams: Promise<{ other?: string; person?: string; copy?: string; }> }) {
  const { accounts, accountTree, cashAccounts, branches, people, personAccounts, nonTrade } = await getFinanceData();
  const company = await getCompany();
  const { copy, other, person } = await searchParams;
  // "Copy" on a posted voucher — this form, filled from it.
  const from = copy && company ? await voucherToCopy(company.id, copy) : null;
  const today = todayLocal();
  const nextNo = await peekVoucherNo("CASH_VOUCHER", "IN");

  if (cashAccounts.length === 0) {
    return (
      <>
        <div className="page-head">
          <h1>Cash receipt</h1>
        </div>
        <div className="alert">No cash account is set up. Mark one in the chart of accounts as a till.</div>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>Cash receipt</h1>
        <HelpHint>
          Money received into the till that isn&rsquo;t against a customer invoice — use{" "}
          <Link href="/receivables/receive" style={{ color: "var(--link)" }}>Receive payment</Link> for that.{" "}
          <Link href="/finance/cash-detail" style={{ color: "var(--link)" }}>View the cash book</Link>
        </HelpHint>
        <Link href="/finance/cash-receipt/import" className="btn ghost">Import from Excel</Link>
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
        presetDirection="in"
      />
    </>
  );
}
