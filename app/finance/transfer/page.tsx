import { todayLocal } from "@/lib/format";
import { getFinanceData, createCashTransfer } from "@/lib/actions";
import { getCompany } from "@/lib/queries";
import { getExchangeData } from "@/lib/foreign-cash";
import { TransferForm } from "@/components/transfer-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function InterbranchTransfer() {
  const { branches, allBranches } = await getFinanceData();
  // Every till and bank with what it holds; foreign cash in its own money (0249).
  const company = await getCompany();
  const { money, rates, openBills } = await getExchangeData(company!.id);
  const today = todayLocal();

  if (money.length < 2) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Cash & bank" },
          { label: "Interbranch transfer" },
        ]} />
        <div className="page-head">
          <h1>Interbranch transfer</h1>
        </div>
        <div className="alert">
          At least two cash or bank accounts are needed to move money between them.
        </div>
      </>
    );
  }

  return (
    <>
      <ErpCrumbs steps={[
        { label: "Cash & bank" },
        { label: "Interbranch transfer" },
      ]} />
      <div className="page-head">
        <h1>Interbranch transfer</h1>
        <HelpHint>
          Money between two of your own accounts &mdash; one branch&rsquo;s till to
          another, or the till to the bank. Choose Yuan, THB or USD Cash to change
          money: the foreign cash is kept at what it cost. Its own document type,
          so branch cash movements are never mistaken for income or expense.
        </HelpHint>
      </div>

      <TransferForm
        action={createCashTransfer}
        accounts={money}
        branches={branches as never}
        toBranches={allBranches as never}
        today={today}
        rates={rates}
        openBills={openBills}
      />
    </>
  );
}
