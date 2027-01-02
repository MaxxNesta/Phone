import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { DataTable, type DataRow } from "@/components/data-table";
import { ReasonAccounts, TakeOutForm } from "@/components/give-out";
import { GiveOutHead, GiveOutTabs, OutOrCount } from "@/components/give-out-head";
import { can, requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { money, shortDate, sql } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { nextNo, outPlaces, outReasons, takenOut } from "@/lib/give-out";
import { GIVE_WHY, OUT_WHY } from "@/lib/give-out-why";
import { packProducts } from "@/lib/item-packs";

export const metadata = { title: "Stock adjustment" };

/**
 * Goods the shop takes out for itself: office use, staff, a donation handed
 * over, damage. A count that differs, found stock and opening corrections are
 * the form at /inventory/adjustments/new; both are listed under History.
 */
export default async function StockAdjustments({ searchParams }: { searchParams: Promise<{ view?: string; tab?: string }> }) {
  const user = await requirePermission("inventory.manage");
  const sp = await searchParams;
  const t = await getTranslations("giveOut");
  const seeCost = can(user, "cost.view"), setup = can(user, "settings.manage");
  const view = sp.view === "history" || (sp.view === "setup" && setup) ? sp.view : "";
  const head = <GiveOutHead title={t("outTitle")} views={[["", t("new")], ["history", t("history")], ...(setup ? [["setup", t("setup")]] : [])]
    .map(([v, label]) => ({ href: `/inventory/adjustments${v ? `?view=${v}` : ""}`, label, on: v === view }))} />;
  if (view === "history") return <div className="gv">{head}<TakenOut tab={sp.tab} companyId={user.companyId} seeCost={seeCost} /></div>;
  if (view === "setup") {
    const give: string[] = Object.values(GIVE_WHY).flat(), out: readonly string[] = OUT_WHY;
    const [reasons, accounts] = await Promise.all([outReasons(user.companyId),
      sql`select id, code, name from account where company_id = ${user.companyId} and is_postable and is_active and account_type in ('EXPENSE', 'COGS') order by code`]);
    return <div className="gv">{head}<ReasonAccounts accounts={accounts as unknown as { id: string; code: string; name: string }[]}
      reasons={[...new Set([...give, ...out])].flatMap((code) => reasons.filter((r) => r.code === code)
        .map((r) => ({ ...r, used: [give.includes(code) && t("usedGive"), out.includes(code) && t("usedOut")].filter(Boolean).join(" · ") })))} /></div>;
  }
  const places = await outPlaces(user);
  const [products, no] = await Promise.all([packProducts(user.companyId, places.map((p) => p.id), true), nextNo(user.companyId, "STOCK_ADJUSTMENT")]);
  return <div className="gv">{head}<OutOrCount on="out" /><TakeOutForm products={products} places={places} no={no} seeCost={seeCost} /></div>;
}

async function TakenOut({ tab, companyId, seeCost }: { tab?: string; companyId: string; seeCost: boolean }) {
  const t = await getTranslations("giveOut");
  const rows = await takenOut(companyId, await seenLocations());
  const today = todayLocal(), month = new Date(`${today}T00:00:00Z`).toLocaleDateString((await getLocale()) === "my" ? "my-MM" : "en-GB", { month: "long", timeZone: "UTC" });
  const kinds = [...OUT_WHY, "COUNT"].filter((w) => w !== "COUNT" || rows.some((r) => r.why === "COUNT"));
  const on = kinds.includes(tab ?? "") ? tab : "";
  const spent = (w: string) => rows.filter((r) => r.why === w && !r.void && r.date.slice(0, 7) === today.slice(0, 7)).reduce((s, r) => s + r.cost, 0);
  const data: DataRow[] = rows.filter((r) => !on || r.why === on).map((r) => ({
    key: r.id, searchText: [r.no, t(`why.${r.why}`), r.detail, r.what, r.place].filter(Boolean).join(" "),
    facet: { place: r.place }, sort: { date: Date.parse(r.date), ...(seeCost ? { cost: r.cost } : {}) },
    csv: { no: r.no, date: r.date, why: [t(`why.${r.why}`), r.detail].filter(Boolean).join(", "), what: r.what, from: r.place, ...(seeCost ? { cost: r.cost } : {}), now: t(r.void ? "voided" : "takenOut") },
    node: <tr className="link">
      <td>{shortDate(r.date)}<small><Link href={`/documents/${r.id}`}>{r.no}</Link></small></td>
      <td className="wrap"><b>{t(`why.${r.why}`)}</b><small>{r.detail}</small></td>
      <td className="wrap">{r.what}</td>
      <td>{r.place}</td>
      {seeCost && <td className="r">{money(r.cost)}</td>}
      <td>{t(r.void ? "voided" : r.why === "COUNT" ? "corrected" : "takenOut")}</td>
    </tr>,
  }));
  const places = [...new Set(rows.map((r) => r.place).filter(Boolean))].sort();
  const href = (k: string) => `/inventory/adjustments?view=history${k ? `&tab=${k}` : ""}`;
  return <section className="gv-card">
    {seeCost && <div className="gv-stats">{OUT_WHY.map((w) => <div key={w}><small>{t("in", { why: t(`why.${w}`), month })}</small><b>{money(spent(w))}<span>MMK</span></b></div>)}</div>}
    <GiveOutTabs label={t("history")} tabs={[{ href: href(""), label: t("all"), n: rows.length, on: !on }, ...kinds.map((k) => ({ href: href(k), label: t(`why.${k}`), n: rows.filter((r) => r.why === k).length, on: on === k }))]} />
    <DataTable key={on} rows={data} emptyLabel={t("emptyOut")} searchPlaceholder={t("searchOut")} defaultSort={{ key: "date", dir: "desc" }} tableClassName="gv-table" csvFilename="stock-adjustments"
      csvExtra={[{ key: "no", label: t("number") }]} filters={[{ key: "place", allLabel: t("anyPlace"), options: places.map((p) => ({ value: p, label: p })) }]}
      columns={[{ key: "date", label: t("date"), sortable: true }, { key: "why", label: t("whyHead") }, { key: "what", label: t("what") }, { key: "from", label: t("from") },
        ...(seeCost ? [{ key: "cost", label: t("cost"), sortable: true, align: "r" as const }] : []), { key: "now", label: t("now") }]} />
  </section>;
}
