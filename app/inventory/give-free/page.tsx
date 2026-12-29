import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { DataTable, type DataRow } from "@/components/data-table";
import { GiveFreeForm, type Customer } from "@/components/give-out";
import { GiveOutHead, GiveOutTabs } from "@/components/give-out-head";
import { can, requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { money, shortDate, sql } from "@/lib/db";
import { ordersAndDeliveriesOn } from "@/lib/features";
import { todayLocal } from "@/lib/format";
import { givenFree, nextNo, outPlaces } from "@/lib/give-out";
import { packProducts } from "@/lib/item-packs";
import { getCompany } from "@/lib/queries";

export const metadata = { title: "Give free" };

/** Goods given with nothing charged: a sample, a gift, a reward, an event, a donation. Not a sale, so no invoice. */
export default async function GiveFree({ searchParams }: { searchParams: Promise<{ view?: string; tab?: string }> }) {
  const user = await requirePermission("inventory.manage");
  const sp = await searchParams;
  const t = await getTranslations("giveOut");
  const past = sp.view === "history";
  const head = <GiveOutHead title={t("giveTitle")} views={[{ href: "/inventory/give-free", label: t("new"), on: !past }, { href: "/inventory/give-free?view=history", label: t("history"), on: past }]} />;
  if (past) return <div className="gv">{head}<Given tab={sp.tab} companyId={user.companyId} seeCost={can(user, "cost.view")} seeSales={can(user, "sales.view")} /></div>;
  const places = await outPlaces(user);
  const [products, customers, no, company] = await Promise.all([
    packProducts(user.companyId, places.map((p) => p.id), true),
    sql`select id, code, name, phone, address from business_partner where company_id = ${user.companyId} and is_customer and is_active order by name`,
    nextNo(user.companyId, "FREE_GOODS"), getCompany(),
  ]);
  return <div className="gv">{head}
    {!products.length ? <section className="gv-card"><div className="gv-h"><p className="gv-hint">{t("noStock")}</p></div></section>
      : <GiveFreeForm products={products} customers={customers as unknown as Customer[]} places={places} no={no} seeCost={can(user, "cost.view")}
          canSend={ordersAndDeliveriesOn(company)} canAdd={can(user, "partners.manage")} today={todayLocal()} />}
  </div>;
}

async function Given({ tab, companyId, seeCost, seeSales }: { tab?: string; companyId: string; seeCost: boolean; seeSales: boolean }) {
  const t = await getTranslations("giveOut");
  const { rows, monthCost } = await givenFree(companyId, await seenLocations(), seeSales);
  const month = new Date(`${todayLocal()}T00:00:00Z`).toLocaleDateString((await getLocale()) === "my" ? "my-MM" : "en-GB", { month: "long", timeZone: "UTC" });
  const live = rows.filter((r) => r.state !== "VOID");
  // One person counts once, however many samples they had: from the first one.
  const tried = new Map(live.filter((r) => r.kind === "NEW" && r.why === "SAMPLE").map((r) => [r.partnerId, r])), bought = [...tried.values()].filter((r) => r.after);
  const kinds = [["OLD", t("oldCustomers")], ["NEW", t("newCustomers")], ["PUBLIC", t("public")]] as const;
  const on = kinds.some(([k]) => k === tab) ? tab : "";
  const small = { OLD: t("oldCustomer"), NEW: t("newOne"), PUBLIC: t("noNames") };
  const data: DataRow[] = rows.filter((r) => !on || r.kind === on).map((r) => ({
    key: r.id, searchText: [r.no, r.who, r.what, t(`why.${r.why}`), r.reference, r.place].filter(Boolean).join(" "),
    facet: { place: r.place, why: r.why },
    sort: { date: Date.parse(r.date), who: r.who, ...(seeCost ? { cost: r.cost } : {}) },
    csv: { no: r.no, date: r.date, who: r.who, what: r.what, why: t(`why.${r.why}`), ...(seeCost ? { cost: r.cost } : {}), after: r.after?.total ?? r.after?.date ?? "" },
    node: <tr className="link">
      <td>{shortDate(r.date)}<small><Link href={`/documents/${r.id}`}>{r.no}</Link></small></td>
      <td><b>{r.who}</b><small>{small[r.kind]}</small></td>
      <td className="wrap">{r.what}</td>
      <td>{t(`why.${r.why}`)}{r.reference && <small>{r.reference}</small>}</td>
      {seeCost && <td className="r">{r.state === "GONE" ? money(r.cost) : r.cost ? <>{money(r.cost)}<small>{t(r.state === "VOID" ? "voided" : "waits")}</small></> : <small>{t(r.state === "VOID" ? "voided" : "waits")}</small>}</td>}
      <td>{r.kind === "PUBLIC" || r.state === "VOID" ? "–" : r.after ? (r.after.amount === null ? shortDate(r.after.date) : t("onDay", { amount: money(r.after.amount), day: shortDate(r.after.date) })) : t("notYet")}</td>
    </tr>,
  }));
  const places = [...new Set(rows.map((r) => r.place))].sort(), whys = [...new Set(rows.map((r) => r.why))];
  const href = (k: string) => `/inventory/give-free?view=history${k ? `&tab=${k}` : ""}`;
  return <section className="gv-card">
    <div className="gv-stats">
      {seeCost && <div><small>{t("givenIn", { month })}</small><b>{money(monthCost)}<span>MMK</span></b></div>}
      <div><small>{t("newPeople")}</small><b>{tried.size}</b></div>
      <div><small>{t("boughtAfter")}</small><b>{t("ofN", { n: bought.length, all: tried.size })}</b></div>
      {seeSales && <div><small>{t("theirSales")}</small><b>{money(bought.reduce((s, r) => s + (r.after?.total ?? 0), 0))}<span>MMK</span></b></div>}
    </div>
    <GiveOutTabs label={t("history")} tabs={[{ href: href(""), label: t("all"), n: rows.length, on: !on }, ...kinds.map(([k, label]) => ({ href: href(k), label, n: rows.filter((r) => r.kind === k).length, on: on === k }))]} />
    <DataTable key={on} rows={data} emptyLabel={t("emptyGiven")} searchPlaceholder={t("searchGiven")} defaultSort={{ key: "date", dir: "desc" }} tableClassName="gv-table" csvFilename="give-free"
      csvExtra={[{ key: "no", label: t("number") }]}
      filters={[{ key: "place", allLabel: t("anyPlace"), options: places.map((p) => ({ value: p, label: p })) }, { key: "why", allLabel: t("whyHead"), options: whys.map((w) => ({ value: w, label: t(`why.${w}`) })) }]}
      columns={[{ key: "date", label: t("date"), sortable: true }, { key: "who", label: t("who"), sortable: true }, { key: "what", label: t("what") }, { key: "why", label: t("whyHead") },
        ...(seeCost ? [{ key: "cost", label: t("cost"), sortable: true, align: "r" as const }] : []), { key: "after", label: t("boughtAfter") }]} />
  </section>;
}
