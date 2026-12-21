import { todayLocal } from "@/lib/format";
import { getFinanceData, peekVoucherNo, createJournalVoucher } from "@/lib/actions";
import { getCompany, otherVoucherStart, voucherToCopy } from "@/lib/queries";
import { VoucherForm } from "@/components/voucher-form";
import { VoucherHelp } from "@/components/voucher-help";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function JournalVoucher({ searchParams }: { searchParams: Promise<{ copy?: string; other?: string; person?: string }> }) {
  const { accounts, accountTree, cashAccounts, bankAccounts, branches, people, personAccounts, nonTrade } = await getFinanceData();
  const company = await getCompany();
  const { copy, other, person } = await searchParams;
  // "Copy" on a posted voucher — this form, filled from it.
  const from = copy && company ? await voucherToCopy(company.id, copy) : null;
  const today = todayLocal();
  const nextNo = await peekVoucherNo("JOURNAL_VOUCHER");
  const money = cashAccounts;

  if (accounts.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "General ledger", href: "/finance/general-ledger" },
          { label: "Journal voucher" },
        ]} />
        <div className="page-head">
          <h1>Journal voucher</h1>
        </div>
        <div className="alert">No postable accounts exist yet.</div>
      </>
    );
  }

  return (
    <>
      <ErpCrumbs steps={[
        { label: "Accounting" },
        { label: "Transactions" },
        { label: "Journal voucher" },
      ]} />
      <div className="page-head">
        <h1>Journal voucher</h1>
        <HelpHint>
          Record depreciation, accruals and other accounting adjustments.
        </HelpHint>
      <span className="actions">
        <VoucherHelp kind="journal" />
      </span>
      </div>

      <VoucherForm
        people={people}
        personAccounts={personAccounts}
        kind="journal"
        action={createJournalVoucher}
        accounts={accounts as never}
        accountTree={accountTree as never}
        branches={branches as never}
        moneyAccounts={money as never}
        today={today}
        nextNo={nextNo}
        companyName={company?.name ?? ""}
        initial={from?.initial ?? otherVoucherStart(other, person, nonTrade, true)}
      />
    </>
  );
}
