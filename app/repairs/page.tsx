import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { PartnerCell } from "@/components/balance-hero";
import { BranchFilter } from "@/components/branch-filter";
import { BranchScope } from "@/components/branch-scope";
import { ClickRow } from "@/components/click-row";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { can, requirePermission } from "@/lib/auth";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { repairsHere } from "@/lib/features";
import { dateTime, money } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { repairList, type RepairRow } from "@/lib/repairs";

export const metadata = { title: "Repairs" };

const CHIPS = ["", "REPAIRING", "READY_PAID", "READY_UNPAID", "DONE"] as const;

/** Phones here for repair, and the ones already handed back. */
export default async function Repairs({ searchParams }: { searchParams: Promise<{ show?: string; branch?: string }> }) {
  const user = await requirePermission("sales.view");
  const sp = await searchParams;
  const [t, seen, locs, company] = await Promise.all([getTranslations("repairs"), reportBranches(), branchLocations(sp.branch), getCompany()]);
  // Only the branches that repair: with one Service branch there is nothing to choose.
  const branches = seen.filter((b) => repairsHere(company, b.id));
  const all = await repairList(user.companyId, locs);
  const show = CHIPS.find((c) => c === sp.show) ?? "";
  const of = (c: string) => all.filter((r) => (c ? r.state === c : r.state !== "DONE"));
  const shown = of(show), many = branches.length > 1 && !sp.branch;
  const href = (c: string) => { const q = new URLSearchParams({ ...(sp.branch ? { branch: sp.branch } : {}), ...(c ? { show: c } : {}) }); return q.size ? `/repairs?${q}` : "/repairs"; };
  const wrong = (r: RepairRow) => r.damage.map((d) => t(`damage.${d}`)).join(", ") || r.problem || "";
  const days = (r: RepairRow) => (r.state === "DONE" || r.days < 1 ? "" : t(r.state === "REPAIRING" ? "daysHere" : "daysReady", { n: r.days }));
  const pay = (r: RepairRow) => (r.left > 0.005 ? money(r.left) : r.state === "REPAIRING" ? (r.charge ? t("paidAhead") : t("noPrice")) : r.back > 0.005 ? t("giveBackN", { n: money(r.back) }) : r.notRepaired ? t("nothing") : t("paid"));
  const rows: DataRow[] = shown.map((r) => ({
    key: r.id, searchText: [r.no, r.customer, r.code, r.phone, r.phone?.replace(/\D/g, ""), r.device, wrong(r), r.technician].filter(Boolean).join(" "),
    sort: { customer: r.customer, device: r.device, at: Date.parse(r.takenIn), pay: r.left },
    csv: { no: r.no, customer: r.customer, device: r.device, at: dateTime(r.takenIn), status: t(`state.${r.state}`), price: r.charge, pay: r.left, phone: r.phone, wrong: wrong(r), technician: r.technician },
    node: (
      <ClickRow href={`/repairs/${r.id}`} className="link">
        <td className="wrap"><PartnerCell id={r.partnerId} name={r.customer} code={r.phone ?? r.code} /></td>
        <td className="wrap"><Link href={`/repairs/${r.id}`}><b>{r.device}</b></Link><small>{wrong(r)}</small></td>
        <td>{r.no}{many && <small>{r.place}</small>}</td>
        <td>{dateTime(r.takenIn).slice(0, 11)}<small>{days(r)}</small></td>
        <td><span className={`rp-state ${r.state}`}>{r.notRepaired ? t("notRepaired") : t(`state.${r.state}`)}</span>{r.technician && <small>{t("byTechnician", { name: r.technician })}</small>}</td>
        <td className="r">{pay(r)}{r.owedAfter && <small>{t("owes")}</small>}</td>
      </ClickRow>
    ),
  }));
  const takeIn = can(user, "pos.sell") && repairsHere(company, user.branchId) && <Link href="/repairs/new" className="pl-export">{t("takeIn")}</Link>;
  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <h1>{t("title")}</h1>
          <BranchScope />
          <HelpHint>{t("help")}</HelpHint>
        </div>
        {branches.length < 2 && takeIn}
      </div>
      {branches.length > 1 && <div className="pl-strip-bar"><BranchFilter branches={branches} value={sp.branch} /><span className="pl-seg pl-exp" style={{ marginLeft: "auto" }}>{takeIn}</span></div>}
      <section className="pl-main bal2 rp-list">
        <div className="pl-head">
          <div><h2>{t(show ? `state.${show}` : "allHere")}</h2><p>{t(`about.${show || "HERE"}`, { n: shown.length, money: money(shown.reduce((s, r) => s + r.left, 0)) })}</p></div>
          <nav className="bal2-chips" aria-label={t("show")}>
            {CHIPS.map((c) => <Link key={c} href={href(c)} className={show === c ? "on" : ""} aria-current={show === c ? "page" : undefined}>{t(c ? `state.${c}` : "allHere")}<small>{of(c).length}</small></Link>)}
          </nav>
        </div>
        <DataTable key={show} tableClassName="pl-table" rows={rows} emptyLabel={t("empty")} searchPlaceholder={t("search")} defaultSort={{ key: "at", dir: "desc" }} csvFilename="repairs"
          csvExtra={[{ key: "price", label: t("price") }, { key: "phone", label: t("phoneNumber") }, { key: "wrong", label: t("wrong") }, { key: "technician", label: t("technician") }]}
          columns={[{ key: "customer", label: t("customer"), sortable: true }, { key: "device", label: t("device"), sortable: true }, { key: "no", label: t("number") }, { key: "at", label: t("takenIn"), sortable: true },
            { key: "status", label: t("status") }, { key: "pay", label: t("toPay"), sortable: true, align: "r" }]} />
      </section>
    </>
  );
}
