import { todayLocal } from "@/lib/format";
import { getCompany, getPriceList } from "@/lib/queries";
import { sql } from "@/lib/db";
import { setItemPrice, clearItemPrice, changePrices, createPriceLevel, updatePriceLevel, deletePriceLevel, setPriceLevelBranch } from "@/lib/actions";
import { AddPriceLevelForm, PriceLevelRow } from "@/components/price-level-form";
import { PriceList, type PriceColumn, type PriceProduct } from "@/components/price-list";
import { levelsAt, priceChain, saleLevel, type PriceLevel } from "@/lib/price-levels";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { managesPriceLists, pricesBranch, priceListsFor } from "@/lib/price-rights";

/**
 * The price list (2026-11-24 layout, after the Astryx preview): products down,
 * each with its units (PCS, PACK, BOX) beneath it, a column per price level.
 * A price opens a side panel to set it from a date, with its dated history;
 * the levels themselves are managed in a dialog, out of the prices' way.
 * With several branches (2027-01-01) each has its own column for every level
 * it uses, and a price it has not set shows grey with where it comes from.
 */
export default async function Prices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const company = await getCompany();
  const c = await getTranslations("common");
  const t = await getTranslations("prices");
  if (!company) return <div className="empty">{c("noCompany")}</div>;
  const user = await requireUser();

  const [list, levels, mine, branches] = await Promise.all([
    getPriceList(company.id) as unknown as Promise<Array<{
      item_id: string; code: string; name: string; parent_item_id: string | null; model_name: string | null;
      uom_id: string; uom_code: string; factor: number; is_base: boolean; base_code: string;
      level_id: string; price: string | null; valid_from: string | null;
      history: { price: number | null; old?: number | null; from: string; note: string | null; at?: string; who?: string | null }[] | null;
    }>>,
    // Counted once each, grouped, rather than a count per level.
    sql`select pl.id, pl.code, pl.name, pl.sort_order, pl.branch_id, pl.of_level_id, pl.not_at, coalesce(p.n, 0)::int as prices, coalesce(b.n, 0)::int as partners
          from price_level pl
          left join (select price_level_id, count(*) as n from item_price where company_id = ${company.id} group by 1) p on p.price_level_id = pl.id
          left join (select price_level_id, count(*) as n from business_partner where company_id = ${company.id} group by 1) b on b.price_level_id = pl.id
         where pl.company_id = ${company.id}
         order by pl.sort_order, pl.code` as unknown as Promise<Array<PriceLevel & { sort_order: number; prices: number; partners: number }>>,
    // Which lists this person may change (0286 rule): the others show, view only.
    priceListsFor(user),
    // The branches, the one whose prices the company's are first (0306).
    sql`select id, name, id = fn_price_home(company_id) as home from location
         where company_id = ${company.id} and parent_id is null and is_active and not is_transit and not is_quarantine
         order by id = fn_price_home(company_id) desc nulls last, name` as unknown as Promise<{ id: string; name: string; home: boolean | null }[]>,
  ]);
  const levelUse = levels.filter((l) => !l.branch_id);
  // Someone limited to a branch sees its prices, and what stands behind them, never another branch's.
  const shown = await seenBranches(branches);

  // A column for each level a branch uses. One branch: a column per level, as it was.
  const many = branches.length > 1;
  const column = (l: (typeof levelUse)[number], i: number, b: (typeof branches)[number] | null): PriceColumn => {
    const ownId = !b || b.home ? l.id : levels.find((v) => v.branch_id === b.id && v.of_level_id === l.id)?.id ?? null;
    return { key: `${b?.id ?? ""}|${l.id}`, levelId: l.id, ownId, name: l.name, isDefault: i === 0,
      branchId: b?.id ?? null, branch: !many ? null : b?.name ?? t("companyPrices"),
      // Where its price comes from when it has none of its own, first match first.
      behind: many ? priceChain(levels, b?.id, l.id).filter((id) => id !== ownId) : [],
      editable: b ? pricesBranch(user, b.id) : mine === null || mine.includes(l.id) };
  };
  const columns = [
    // Every branch has its own prices: the company's still stand behind them.
    ...(!many || (!branches.some((b) => b.home) && shown.length === branches.length) ? levelUse.map((l, i) => column(l, i, null)) : []),
    ...(many ? shown.flatMap((b) => { const here = new Set(levelsAt(levels, b.id).map((l) => l.id)); return levelUse.map((l, i) => column(l, i, b)).filter((x) => here.has(x.levelId)); }) : []),
  ];
  const named = Object.fromEntries(levels.map((l) => {
    const of = l.branch_id ? levels.find((x) => x.id === l.of_level_id) : l;
    const at = branches.find((b) => (l.branch_id ? b.id === l.branch_id : b.home));
    return [l.id, { branchId: at?.id ?? null, branch: at?.name, level: of?.name ?? l.name }];
  }));
  const own = new Set(columns.map((x) => x.ownId));
  const asked = await scopedBranch(sp.branch === "all" ? null : sp.branch ?? user.branchId);
  const view = shown.find((b) => b.id === asked && many)?.id ?? "all";

  // Rows come one per product, unit and level; the list wants a product with its units, each with a cell per level.
  const products = new Map<string, PriceProduct>();
  for (const r of list) {
    const at = levels.find((l) => l.id === r.level_id)?.branch_id;
    const hidden = at != null && !shown.some((b) => b.id === at);
    const p = products.get(r.item_id) ?? { itemId: r.item_id, code: r.code, name: r.name, modelId: r.parent_item_id, modelName: r.model_name, units: [] };
    products.set(r.item_id, p);
    let u = p.units.find((x) => x.uomId === r.uom_id);
    if (!u) {
      u = { uomId: r.uom_id, code: r.uom_code, isBase: r.is_base, factor: Number(r.factor),
            per: r.is_base ? null : `1 ${r.uom_code.toLowerCase()} = ${Number(r.factor).toLocaleString("en-US", { maximumFractionDigits: 4 })} ${r.base_code.toLowerCase()}`,
            cells: {} };
      p.units.push(u);
    }
    if (!hidden) u.cells[r.level_id] = { price: r.price == null ? null : Number(r.price), validFrom: r.valid_from, history: own.has(r.level_id) ? r.history ?? [] : [] };
  }

  return (
    <PriceList
      products={[...products.values()]}
      columns={columns} named={named} branches={many ? shown.map((b) => ({ id: b.id, name: b.name })) : []} startView={view}
      canManage={managesPriceLists(user)}
      today={todayLocal()}
      openLevels={sp.levels === "1"}
      initialQ={sp.q ?? ""}
      setAction={setItemPrice}
      clearAction={clearItemPrice}
      changeAction={changePrices}
      manage={
        <>
          <AddPriceLevelForm action={createPriceLevel} branches={many ? branches : []} />
          {levelUse.length === 0 ? (
            <div className="empty">{t("noLevels")}</div>
          ) : (
            <div className="tablewrap">
              <table className="pl3-levels">
                <thead>
                  {many
                    ? <tr><th>{t("levelCol")}</th>{branches.map((b) => <th key={b.id} className="pl3-tickcol">{b.name}</th>)}<th className="r">{t("customersCol")}</th><th className="r">{c("actions")}</th></tr>
                    : <tr><th>{c("code")}</th><th>{c("name")}</th><th className="r">{c("order")}</th><th className="r">{t("pricesCol")}</th><th className="r">{c("actions")}</th></tr>}
                </thead>
                <tbody>
                  {levelUse.map((l, i) => (
                    <PriceLevelRow key={l.id} level={l} first={i === 0} always={l.id === saleLevel(levels)?.id}
                      branches={many ? branches.map((b) => ({ id: b.id, name: b.name, on: !l.not_at?.includes(b.id) })) : undefined} tickAction={setPriceLevelBranch} updateAction={updatePriceLevel} deleteAction={deletePriceLevel} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      }
    />
  );
}
