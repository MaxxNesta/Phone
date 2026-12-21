import { todayLocal } from "@/lib/format";
import Link from "next/link";
import { getFinanceData, peekVoucherNo, createBankVoucher } from "@/lib/actions";
import { getCompany, otherVoucherStart, voucherToCopy, statementLineToVoucher } from "@/lib/queries";
import { VoucherForm } from "@/components/voucher-form";
import { VoucherHelp } from "@/components/voucher-help";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function BankPayment({ searchParams }: { searchParams: Promise<{ other?: string; person?: string; copy?: string; stl?: string }> }) {
  const { accounts, accountTree, bankAccounts, branches, people, personAccounts, nonTrade } = await getFinanceData();
  const company = await getCompany();
  const { copy, stl, other, person } = await searchParams;
  // "Raise a bank voucher" on a statement line the books have never seen.
  const fromLine = stl && company ? await statementLineToVoucher(company.id, stl) : null;
  // "Copy" on a posted voucher — this form, filled from it.
  const from = copy && company ? await voucherToCopy(company.id, copy) : null;
  const today = todayLocal();
  const nextNo = await peekVoucherNo("BANK_VOUCHER", "OUT");

  if (bankAccounts.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Cash & bank" },
          { label: "Bank payment" },
        ]} />
        <div className="page-head">
          <h1>Bank payment</h1>
        </div>
        <div className="alert">No bank account is set up in the chart of accounts.</div>
      </>
    );
  }

  return (
    <>
      <ErpCrumbs steps={[
        { label: "Cash & bank" },
        { label: "Bank payment" },
      ]} />
      <div className="page-head">
        <h1>Bank payment</h1>
        <HelpHint>
          Money paid out of a bank account that isn&rsquo;t against a supplier bill — use{" "}
          <Link href="/payables/pay" style={{ color: "var(--link)" }}>Pay supplier</Link> for that.{" "}
          <Link href="/finance/bank-detail" style={{ color: "var(--link)" }}>View the bank book</Link>
        </HelpHint>
      <span className="actions">
        <VoucherHelp kind="bank" />
      </span>
      </div>

      <VoucherForm
        people={people}
        personAccounts={personAccounts}
        kind="bank"
        action={createBankVoucher}
        accounts={accounts as never}
        accountTree={accountTree as never}
        branches={branches as never}
        moneyAccounts={(bankAccounts as unknown as { currency: string | null }[]).filter((a) => !a.currency) as never}
        today={today}
        nextNo={nextNo}
        companyName={company?.name ?? ""}
        initial={fromLine?.initial ?? from?.initial ?? otherVoucherStart(other, person, nonTrade)}
        fromStatement={fromLine ?? undefined}
        presetDirection="out"
      />
    </>
  );
}
