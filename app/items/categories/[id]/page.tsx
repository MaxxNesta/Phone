import { TrailEnd } from "@/components/top-crumb";
import { serialTrackingOn } from "@/lib/features";
import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { currentUser, can } from "@/lib/auth";
import { money, qty } from "@/lib/db";
import {
  createCategory, createItem, insertCategoryAbove, moveCategory,
  updateCategory, deactivateCategory, activateCategory, deleteCategory,
} from "@/lib/actions";
import { getBrands, getCompany, getVariantAttributes, getNotForSaleAccounts } from "@/lib/queries";
import { allCategories, childrenOf, trail, depthOf, levelCounts, branchIds, MAX_CATEGORY_DEPTH } from "@/lib/tree";
import { AddCategoryForm } from "@/components/level-form";
import { ItemForm } from "@/components/item-form";
import { CategoryRow } from "@/components/category-row";
import { Restructure } from "@/components/restructure";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export default async function CategoryLevel({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  const t = await getTranslations("categories");
  const c = await getTranslations("common");
  const dtl = await getTranslations("itemDetail");
  if (!co) return <div className="empty">{c("noCompany")}</div>;
  const seeCost = can(await currentUser(), "cost.view");

  const nodes = await allCategories(co.id);
  const accounts = await getNotForSaleAccounts(co.id);
  const here = nodes.find((n) => n.id === id);
  if (!here) notFound();

  const counts = await levelCounts(co.id);
  const variantAttributes = await getVariantAttributes(co.id);
  const kids = childrenOf(nodes, id);
  const crumbs = trail(nodes, id);
  const depth = depthOf(nodes, id);

  const [items, uoms, brands] = await Promise.all([
    sql`select i.id, i.code, i.name, i.name_my, i.is_stocked,
               u.code as uom_code,
               coalesce(s.qty, 0) as on_hand,
               coalesce(s.val, 0) as value_on_hand,
               p.price as sale_price
          from item i
          join uom u on u.id = i.base_uom_id
          left join (select item_id, sum(qty_on_hand) as qty, sum(value_on_hand) as val
                       from v_stock_on_hand group by item_id) s on s.item_id = i.id
          left join lateral (
                select ip.price from item_price ip join price_level pl on pl.id = ip.price_level_id and pl.branch_id is null
                 where ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.valid_from <= fn_shop_today()
                 order by (ip.price_level_id = fn_default_price_level(i.company_id)) desc, ip.valid_from desc limit 1) p on true
         where i.company_id = ${co.id} and i.item_group_id = ${id}
         order by i.code`,
    sql`select id, code, name from uom where company_id = ${co.id} and is_active order by code`,
    getBrands(co.id),
  ]);

  const path = crumbs.map((c) => c.name).join(" → ");
  const returnTo = `/items/categories/${id}`;
  // Two levels only: depth 0 is a category, depth 1 a sub category.
  const label = (d: number) => (d === 0 ? t("labelCategory") : t("labelSub"));
  const childLabel = label(depth + 1);
  const childLabelPlural = depth + 1 === 0 ? t("pluralCategory") : t("pluralSub");

  const mine = new Set(branchIds(nodes, id));
  const targets = nodes
    .filter((nd) => !mine.has(nd.id))
    .map((nd) => ({ id: nd.id, name: nd.name, code: nd.code, depth: depthOf(nodes, nd.id) }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return (
    <>
      <div className="page-head">
        <TrailEnd parent="/items/categories" steps={crumbs.map((c, i) => (i < crumbs.length - 1 ? { label: c.name, href: `/items/categories/${c.id}` } : { label: c.name }))} />
        <h1>{here.name}</h1>
        <HelpHint>
          <span className="m">{here.code}</span>
          {here.name_my ? ` · ${here.name_my}` : ""}
          {" · "}{t("detailSummary", { level: label(depth).toLowerCase(), inside: kids.length, n: items.length })}
        </HelpHint>
      </div>

      {depth < MAX_CATEGORY_DEPTH && (
        <div className="actions">
          <AddCategoryForm
            action={createCategory}
            parentId={id}
            parentCode={here.code}
            returnTo={returnTo}
            label={childLabel}
            codeHint="01"
            nameHint="Exercise Book"
          />
        </div>
      )}

      {depth < MAX_CATEGORY_DEPTH && (
      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("insideOf", { plural: childLabelPlural, name: here.name })}</h2>
            <span className="page-sub">{kids.length}</span>
          </div>

          {kids.length === 0 ? (
            <div className="empty">
              {t("nothingInside", { label: childLabel.toLowerCase(), name: here.name })}
            </div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{c("code")}</th><th>{c("name")}</th>
                    <th className="r">{c("items")}</th><th />
                  </tr>
                </thead>
                <tbody>
                  {kids.map((g) => {
                    const total = branchIds(nodes, g.id)
                      .reduce((s, cid) => s + counts.itemsIn(cid), 0);
                    return (
                      <CategoryRow
                        key={g.id}
                        category={{ ...g, inside: 0, total }}
                        showInside={false}
                        returnTo={returnTo}
                        updateAction={updateCategory}
                        accounts={accounts}
                        deactivateAction={deactivateCategory}
                        activateAction={activateCategory}
                        deleteAction={deleteCategory}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
      )}

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("addItemHere")}</h2>
            <span className="m" style={{ color: "var(--muted)" }}>
              {t("codesContinue", { code: here.code })}
            </span>
          </div>
          <div className="card-body">
            <ItemForm
              variantAttributes={variantAttributes as never}
              action={createItem}
              nodes={nodes}
              uoms={uoms as never}
              brands={brands as never}
              returnTo={returnTo}
              presetGroupId={id}
              retail={Boolean((await getCompany())?.retail_mode)}
              serial={serialTrackingOn(await getCompany())}
              canAddBrand={can((await currentUser())!, "brands.manage")}
              canKeepDuplicates={can((await currentUser())!, "items.duplicates")}
            />
          </div>
        </div>
      </section>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("itemsIn", { name: here.name })}</h2>
            <span className="page-sub">{items.length}</span>
          </div>

          {items.length === 0 ? (
            <div className="empty">{t("noDirect")}</div>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{c("code")}</th><th>{c("name")}</th><th>{c("unit")}</th>
                    <th className="r">{t("onHand")}</th><th className="r">{t("salePrice")}</th>
                    {seeCost && <th className="r">{t("stockValue")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {items.map((i: any) => (
                    <tr key={i.id}>
                      <td className="code">{i.code}</td>
                      <td className="wrap">
                        {i.name}
                        {i.name_my && (
                          <div className="subline">{i.name_my}</div>
                        )}
                        {!i.is_stocked && <> <span className="pill">{dtl("service")}</span></>}
                      </td>
                      <td className="code">{i.uom_code}</td>
                      <td className="r">{qty(i.on_hand)}</td>
                      <td className="r">{i.sale_price ? money(i.sale_price) : "—"}</td>
                      {seeCost && <td className="r">{money(i.value_on_hand)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <Restructure
        categoryId={id}
        categoryName={here.name}
        aboveAction={insertCategoryAbove}
        moveAction={moveCategory}
        returnTo="/items/categories"
        targets={targets}
      />
    </>
  );
}
