import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { DataTable, type DataRow } from "@/components/data-table";
import { GiveOutHead } from "@/components/give-out-head";
import { BasketPick, BundleForm, UnbundleForm } from "@/components/gift-baskets";
import { can, requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { money, shortDate, sql } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { basketGoods, basketHistory, basketList, basketParts, basketSales, basketTotals, bundlesHere, nextBasketCode, recipeOf } from "@/lib/gift-baskets";
import { outPlaces, outReasons } from "@/lib/give-out";
import { notMyPriceLists } from "@/lib/price-rights";
import { getReservedQty } from "@/lib/queries";

export const metadata = { title: "Gift baskets" };

const VIEWS = ["bundle", "unbundle", "history"] as const;

/** Goods bundled into a basket that sells as one product, and taken apart again. Sold on the ordinary invoice. */
export default async function GiftBaskets({ searchParams }: { searchParams: Promise<{ item?: string; view?: string; at?: string }> }) {
  const user = await requirePermission("inventory.view");
  const sp = await searchParams;
  const t = await getTranslations("giftBaskets");
  const work = can(user, "inventory.manage"), edit = work && can(user, "items.manage"), see = can(user, "cost.view");
  const [places, locs] = await Promise.all([outPlaces(user), seenLocations()]);
  const baskets = await basketList(user.companyId, locs);
  const basket = edit && sp.item === "new" ? null : baskets.find((b) => b.id === sp.item) ?? baskets[0] ?? null;
  if (!basket && (!edit || !places.length)) return <div className="gv"><header className="gv-head"><h1>{t("title")}</h1></header>
    <section className="gv-card"><div className="gv-h"><p className="gv-hint">{t("noBaskets")}</p></div></section></div>;

  const view = !work ? "history" : !basket ? "bundle" : VIEWS.find((v) => v === sp.view) ?? "bundle";
  const locationId = places.find((p) => p.id === sp.at)?.id ?? places[0]?.id ?? "";
  const href = (v: string) => `/inventory/baskets?item=${basket!.id}${v === "bundle" ? "" : `&view=${v}`}${sp.at ? `&at=${locationId}` : ""}`;
  const [here, held] = basket ? await Promise.all([
    sql`select coalesce(sum(qty_on_hand), 0)::float as qty, coalesce(sum(value_on_hand), 0)::float as value from v_stock_on_hand where company_id = ${user.companyId} and item_id = ${basket.id} and location_id = ${locationId || null}`.then((r) => r[0]),
    getReservedQty(user.companyId, [basket.id]).then((r) => r.filter((x) => x.location_id === locationId).reduce((s, x) => s + Number(x.reserved_qty), 0)),
  ]) : [{ qty: 0, value: 0 }, 0];
  const ready = Math.max(0, here.qty - held);

  const head = <GiveOutHead title={basket?.name ?? t("newBasket")} heading={<BasketPick baskets={baskets} value={basket?.id ?? "new"} canAdd={edit} view={view} />}
    views={basket ? (work ? VIEWS : (["history"] as const)).map((v) => ({ href: href(v), label: t(v), on: v === view })) : []}>
    {basket && can(user, "sales.view") && <Link href={`/sales/new?item=${basket.id}`} className="gb-sell">{t("sell")}</Link>}
    {basket && <dl className="gb-facts">
      <div><dt>{t("code")}</dt><dd>{basket.code}</dd></div><div><dt>{t("ready")}</dt><dd>{money(ready)}</dd></div>
      {held > 0 && <div><dt>{t("reserved")}</dt><dd>{money(held)}</dd></div>}
      {see && <div><dt>{t("inStock")}</dt><dd>{money(here.value)}</dd></div>}</dl>}
  </GiveOutHead>;

  if (view === "history") return <div className="gv">{head}<History companyId={user.companyId} basketId={basket!.id} locs={locs} see={see} seeSales={can(user, "sales.view")} /></div>;
  if (view === "unbundle") {
    const [by, reasons] = await Promise.all([bundlesHere(user, [basket!.id], locationId), outReasons(user.companyId)]);
    const bundles = by.get(basket!.id) ?? [], charged = (code: string) => reasons.find((r) => r.code === code)?.account ?? "";
    return <div className="gv">{head}<UnbundleForm key={`${basket!.id} ${locationId}`} basket={basket!} bundles={bundles} places={places} locationId={locationId} reserved={held}
      unknown={Math.max(0, here.qty - bundles.reduce((s, b) => s + b.qty, 0))} today={todayLocal()} seeCost={see} damage={charged("DAMAGED")} packing={charged("PACKING")} /></div>;
  }
  const recipe = basket ? await recipeOf(user.companyId, basket.id) : null;
  const [parts, goods, next, [level]] = await Promise.all([
    basketParts(user, locationId, recipe?.lines.map((l) => l.itemId) ?? []), edit ? basketGoods(user.companyId) : [], nextBasketCode(user.companyId),
    sql`select fn_default_price_level(${user.companyId}) as id`,
  ]);
  return <div className="gv">{head}<BundleForm key={`${basket?.id} ${recipe?.seen}`} basket={basket} nextCode={next.code} recipe={recipe} parts={parts} goods={goods} places={places} locationId={locationId}
    ready={ready} today={todayLocal()} seeCost={see} mayEdit={edit} mayPrice={!!level?.id && !(await notMyPriceLists(user, [level.id as string]))} /></div>;
}

const SOLD = new Set(["SALES_INVOICE", "DELIVERY"]);

async function History({ companyId, basketId, locs, see, seeSales }: { companyId: string; basketId: string; locs: string[] | null; see: boolean; seeSales: boolean }) {
  const t = await getTranslations("giftBaskets");
  const [rows, total, sales] = await Promise.all([basketHistory(companyId, basketId, locs), basketTotals(companyId, basketId, locs), basketSales(companyId, basketId, locs)]);
  const what = (r: (typeof rows)[number]) => r.type === "BASKET_MADE" ? t("wasBundled") : r.type === "BASKET_OPENED" ? t("wasUnbundled") : SOLD.has(r.type) ? t("wasSold")
    : r.type === "SALES_RETURN" ? t("wasReturned") : r.type === "STOCK_TRANSFER" ? t("wasMoved") : r.type === "FREE_GOODS" ? t("wasGiven") : t("wasOther");
  const note = (r: (typeof rows)[number]) => r.void ? t("voided") : r.type === "BASKET_MADE" ? t("made", { goods: r.goods, packing: r.packing })
    : r.type === "BASKET_OPENED" ? (r.lost > 0 && see ? t("openedLoss", { amount: money(r.lost) }) : t("allBack")) : (seeSales && r.who) || "";
  const data: DataRow[] = rows.map((r) => ({
    key: r.id, searchText: [r.no, what(r), note(r)].join(" "),
    sort: { day: Date.parse(r.day), qty: r.qty, ...(see ? { cost: Math.abs(r.cost) } : {}) },
    csv: { no: r.no, day: r.day, what: what(r), qty: r.qty, note: note(r), ...(see ? { cost: Math.abs(r.cost) } : {}) },
    node: <tr className="pl-row"><td>{shortDate(r.day)}</td><td className="code"><Link href={`/documents/${r.id}`}>{r.no}</Link></td><td>{what(r)}</td>
      <td className="wrap">{note(r)}</td><td className="r"><b>{r.qty > 0 ? "+" : "−"}{money(Math.abs(r.qty))}</b></td>{see && <td className="r">{money(Math.abs(r.cost))}</td>}</tr>,
  }));
  return <section className="pl-main bal2">
    <div className="gv-stats">
      <div><small>{t("tBundled")}</small><b>{money(total.made)}</b></div>
      <div><small>{t("tSold")}</small><b>{money(sales.sold)}</b></div>
      <div><small>{t("tUnbundled")}</small><b>{money(total.opened)}</b></div>
      <div><small>{t("tLeft")}</small><b>{money(total.onHand)}</b></div>
      {seeSales && <div><small>{t("sales")}</small><b>{money(sales.revenue)}</b></div>}
      {seeSales && see && <div><small>{t("tProfit")}</small><b>{money(sales.revenue - sales.cost - total.lost)}</b></div>}
    </div>
    <DataTable rows={data} emptyLabel={t("nothingYet")} searchPlaceholder={t("searchHistory")} defaultSort={{ key: "day", dir: "desc" }} tableClassName="pl-table" csvFilename="gift-baskets"
      columns={[{ key: "day", label: t("date"), sortable: true }, { key: "no", label: t("number") }, { key: "what", label: t("what") }, { key: "note", label: t("note") },
        { key: "qty", label: t("baskets"), sortable: true, align: "r" }, ...(see ? [{ key: "cost", label: t("cost"), sortable: true, align: "r" as const }] : [])]} />
  </section>;
}
