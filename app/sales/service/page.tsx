import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ClickRow } from "@/components/click-row";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { PayForParts, TakeBack } from "@/components/sell-to-service";
import { can, requirePermission } from "@/lib/auth";
import { allowedLocations, seenLocations } from "@/lib/branch-scope";
import { money, shortDate } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { channelsAt } from "@/lib/payment-channels";
import { serviceBook, serviceOwes, servicePairs } from "@/lib/service-sales";

export const metadata = { title: "Parts for Service" };

/** What the shop sold to Service, what Service paid, and what it still owes. Both sides read the same page. */
export default async function PartsForService({ searchParams }: { searchParams: Promise<{ to?: string }> }) {
  const user = await requirePermission("sales.view");
  const [{ to }, t, seen, mine, all] = await Promise.all([searchParams, getTranslations("partsForService"), seenLocations(), allowedLocations(user), servicePairs(user.companyId)]);
  const pairs = all.filter((p) => !seen || seen.includes(p.fromId) || seen.includes(p.toId));
  const p = pairs.find((x) => x.serviceId === to) ?? pairs[0];
  if (!p) return <><div className="page-head"><h1>{t("title")}</h1></div>
    <p className="empty">{t("none")} {can(user, "settings.manage") && <Link href="/warehouses">{t("setUp")}</Link>}</p></>;
  const maySell = can(user, "pos.sell") && (!mine || mine.has(p.fromId)), mayPay = can(user, "sales.post") && (!mine || mine.has(p.toId)), seeCost = can(user, "cost.view"), mayReturn = can(user, "sales.return") && (!mine || mine.has(p.fromId) || mine.has(p.toId));
  const [rows, owes, channels] = await Promise.all([serviceBook(user.companyId, p), serviceOwes(user.companyId, p), mayPay ? channelsAt(user.companyId, p.toId) : []]);
  const names = { service: p.service, phone: p.phone };
  const data: DataRow[] = rows.map((r) => ({
    key: r.id, searchText: [r.no, r.what, r.reference, r.by].filter(Boolean).join(" "),
    sort: { date: Date.parse(r.date), sold: r.paid ? 0 : r.amount, paid: r.paid ? r.amount : 0 },
    csv: { no: r.no, date: r.date, what: r.paid ? t("paidTo", names) : r.amount < 0 ? t("cameBack", { what: r.what }) : r.what, sold: r.paid ? "" : r.amount, paid: r.paid ? r.amount : "", ...(seeCost ? { cost: r.paid ? "" : r.cost } : {}), by: r.by ?? "" },
    node: <ClickRow href={`/documents/${r.id}`} className="link">
      <td>{shortDate(r.date)}<small>{r.paid && !can(user, "accounting.view") ? r.no : <Link href={`/documents/${r.id}`}>{r.no}</Link>}</small></td>
      <td className="wrap">{r.paid ? t("paidTo", names) : r.amount < 0 ? t("cameBack", { what: r.what }) : r.what}{r.reference && <small>{r.paid ? r.reference : t(r.amount < 0 ? "ofSale" : "forRepair", { no: r.reference })}</small>}</td>
      <td className="r">{r.paid ? "—" : money(r.amount)}</td>
      <td className="r">{r.paid ? money(r.amount) : "—"}</td>
      {seeCost && <td className="r sx-sub">{r.paid ? "—" : money(r.cost)}</td>}
      <td>{r.by ?? ""}</td>
      {mayReturn && <td className="tight">{r.left && <TakeBack serviceId={p.serviceId} names={names} sale={{ id: r.id, no: r.no }} today={todayLocal()} />}</td>}
    </ClickRow>,
  }));
  return <>
    <div className="pl-top">
      <div className="page-head"><h1>{t("title")}</h1><HelpHint>{t("help", names)}</HelpHint></div>
      {maySell && <Link href={`/sales/service/new?to=${p.serviceId}`} className="pl-export">{t("sell", names)}</Link>}
    </div>
    {pairs.length > 1 && <div className="pl-strip-bar"><nav className="bal2-chips" aria-label={t("branch")}>
      {pairs.map((x) => <Link key={x.serviceId} href={`/sales/service?to=${x.serviceId}`} className={x === p ? "on" : ""} aria-current={x === p ? "page" : undefined}>{x.service}</Link>)}</nav></div>}
    <section className="pl-main bal2 rp-list">
      <div className="pl-head">
        <div><h2>{t(owes < -0.005 ? "ahead" : owes > 0.005 ? "owes" : "nothing", { ...names, n: money(Math.abs(owes)) })}</h2><p>{t("about", names)}</p></div>
        {mayPay && owes > 0.005 && <PayForParts serviceId={p.serviceId} names={names} owes={owes} channels={channels.filter((c) => c.accountId)} today={todayLocal()} />}
      </div>
      <DataTable tableClassName="pl-table" rows={data} emptyLabel={t("empty", names)} searchPlaceholder={t("search")} defaultSort={{ key: "date", dir: "desc" }} csvFilename="parts-for-service"
        csvExtra={[{ key: "no", label: t("number") }]}
        columns={[{ key: "date", label: t("date"), sortable: true }, { key: "what", label: t("what") }, { key: "sold", label: t("soldFor"), sortable: true, align: "r" }, { key: "paid", label: t("paid"), sortable: true, align: "r" },
          ...(seeCost ? [{ key: "cost", label: t("cost"), align: "r" as const }] : []), { key: "by", label: t("by") }, ...(mayReturn ? [{ key: "back", label: "" }] : [])]} />
    </section>
  </>;
}
