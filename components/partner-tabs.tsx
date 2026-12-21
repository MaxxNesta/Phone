import Link from "next/link";
import { getCompany } from "@/lib/queries";
import { costSection } from "@/lib/courier-payables";

type Tab = "list" | "couriers" | "drivers" | "ledger" | "summary" | "other";

/**
 * The pages about who owes what, one set of tabs on each of them: the same
 * tabs in the same order wherever you stand. Advances are not owed — money
 * paid or taken ahead is an asset or a liability of its own — so they have
 * their own menu entry, not a tab here.
 */
export async function PartnerTabs({ side, active, section }: {
  side: "SUPPLIER" | "CUSTOMER"; active: Tab;
  /** Payables only: what courier and import bills are called here. Read when not given. */
  section?: string;
}) {
  const pay = side === "SUPPLIER";
  const tabs: [Tab, string, string][] = pay
    ? [
        ["list", "/payables", "Suppliers"],
        ["couriers", "/payables?view=couriers", section ?? await costSectionOf()],
        // Per person, outside trade (0290); couriers keep the tab before it.
        ["other", "/payables/other", "Other payables"],
        ["ledger", "/payables/ledger", "Supplier ledger"],
        ["summary", "/payables/summary", "Outstanding summary"],
      ]
    : [
        ["list", "/receivables", "Customers"],
        ["other", "/receivables/other", "Other receivables"],
        ["ledger", "/receivables/ledger", "Customer ledger"],
        ["summary", "/receivables/summary", "Outstanding summary"],
      ];
  return (
    <nav className="vtabs pay-tabs" aria-label={pay ? "Payables" : "Receivables"}>
      {tabs.map(([key, href, label]) => (
        <Link key={key} href={href} aria-current={key === active ? "page" : undefined} className={key === active ? "on" : ""}>{label}</Link>
      ))}
    </nav>
  );
}

async function costSectionOf() {
  const co = await getCompany();
  return co ? costSection(co.id) : "Carriage inward";
}
