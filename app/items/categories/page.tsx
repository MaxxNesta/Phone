import { getCompany, getNotForSaleAccounts } from "@/lib/queries";
import { sql } from "@/lib/db";
import { createCategory, updateCategory, deactivateCategory, activateCategory, deleteCategory } from "@/lib/actions";
import { allCategories, childrenOf, levelCounts, branchIds } from "@/lib/tree";
import { AddCategoryForm } from "@/components/level-form";
import { CategoryRow } from "@/components/category-row";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { serialTrackingOn } from "@/lib/features";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

export default async function CategoriesRoot({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  // Categories to sell and ones bought for the business (office, fixed assets) sit on separate tabs.
  const nfs = (await searchParams).tab === "nfs";
  const here = nfs ? "/items/categories?tab=nfs" : "/items/categories";
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  const t = await getTranslations("categories");
  const c = await getTranslations("common");
  if (!co) return <div className="empty">{c("noCompany")}</div>;

  const tracking = serialTrackingOn(co) && !nfs;
  const nodes = await allCategories(co.id);
  const accounts = await getNotForSaleAccounts(co.id);
  const counts = await levelCounts(co.id);
  const all = childrenOf(nodes, null);
  const nfsCount = all.filter((g) => g.purchase_only).length;
  const roots = all.filter((g) => !!g.purchase_only === nfs).map((g) => ({
    ...g,
    inside: counts.childrenOf(g.id),
    total: branchIds(nodes, g.id).reduce((s, id) => s + counts.itemsIn(id), 0),
  }));

  const rows: DataRow[] = roots.map((g) => ({
    key: g.id,
    searchText: [g.code, g.name, g.name_my].filter(Boolean).join(" "),
    sort: { code: g.code, name: g.name, tracking: g.identity ?? "NONE", inside: g.inside, total: g.total, is_active: g.is_active ? 1 : 0 },
    node: (
      <CategoryRow
        category={g}
        tracking={tracking}
        returnTo={here}
        updateAction={updateCategory}
                        accounts={accounts}
        deactivateAction={deactivateCategory}
        activateAction={activateCategory}
        deleteAction={deleteCategory}
      />
    ),
  }));

  return (
    <>
      <div className="page-head hero">
        <h1>{t("title")}</h1>
        <HelpHint>{t("help")}</HelpHint>
        <p className="page-sub">{t("sub")}</p>
      </div>

      <AddCategoryForm
        action={createCategory}
        parentId={null}
        returnTo={here}
        purchaseOnly={nfs}
        tracking={tracking}
        label={t("labelCategory")}
        codeHint="01"
        nameHint="Stationary"
      />

      <section>
        <div className="card">
          <div className="card-head">
            <nav className="seg" aria-label={t("title")}>
              <Link href="/items/categories" data-active={!nfs} aria-current={!nfs ? "page" : undefined}>{t("forSale")} · {all.length - nfsCount}</Link>
              <Link href="/items/categories?tab=nfs" data-active={nfs} aria-current={nfs ? "page" : undefined}>{t("notForSale")} · {nfsCount}</Link>
            </nav>
            {nfs && <span className="page-sub">{t("notForSaleHint")}</span>}
          </div>

          {roots.length === 0 ? (
            <div className="empty">
              {t("nothingYet")}
            </div>
          ) : (
            <DataTable
              rows={rows}
              emptyLabel={t("none")}
              searchPlaceholder={t("search")}
              defaultSort={{ key: "code", dir: "asc" }}
              columns={[
                { key: "code", label: c("code"), sortable: true },
                { key: "name", label: c("name"), sortable: true },
                ...(tracking ? [{ key: "tracking", label: t("trackedBy"), sortable: true }] : []),
                { key: "inside", label: t("inside"), sortable: true, align: "r" },
                { key: "total", label: c("items"), sortable: true, align: "r" },
                { key: "actions", label: "" },
              ]}
            />
          )}
        </div>
      </section>
    </>
  );
}
