import { BranchScope } from "@/components/branch-scope";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import { getCompany } from "@/lib/queries";
import { requireUser, can } from "@/lib/auth";
import { discountReport } from "@/lib/discount-report";
import { resolvePeriod } from "@/lib/period";
import { DiscountReportView } from "@/components/discount-report-view";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("salesDiscountsGiven");
  return { title: t("title") };
}

export default async function DiscountsGiven({ searchParams }: { searchParams: Promise<{ p?: string; branch?: string }> }) {
  const [company, user] = await Promise.all([getCompany(), requireUser()]);
  const t = await getTranslations("salesDiscountsGiven");
  const tc = await getTranslations("common");
  if (!company) return <div className="empty">{tc("noCompany")}</div>;
  // A discount policy is judged over a year, not a month.
  const period = resolvePeriod((await searchParams).p ?? "12m");
  const { branch } = await searchParams;
  const [locs, branches] = await Promise.all([branchLocations(branch), reportBranches()]);
  const r = await discountReport(company.id, "sales", period.from, period.to, locs);
  // One month picked: the month table still lists the year around it.
  const year = period.month ? resolvePeriod("12m") : null;
  const months = year ? (await discountReport(company.id, "sales", year.from, year.to, locs)).byMonth : r.byMonth;

  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <BranchScope />
        <HelpHint>
          {t("help1")}
          <br /><br />
          {t.rich("help2", { b: (c) => <strong>{c}</strong> })}
        </HelpHint>
      </div>
      {branches.length > 1 && <div className="pl-strip-bar" style={{ width: "fit-content" }}><BranchFilter branches={branches} value={branch} /></div>}
      <DiscountReportView side="sales" r={r} period={period} hrefFor={(k) => `?p=${k}${branch ? `&branch=${branch}` : ""}`} seeCost={can(user, "cost.view")} months={months} />
    </>
  );
}
