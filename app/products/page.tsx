import Link from "next/link";
import { Plus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { requirePermission, can } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { productCatalogue } from "@/lib/catalogue";
import { EXPORT_COLUMNS } from "@/lib/products";
import { sql } from "@/lib/db";
import { ProductExport } from "@/components/product-tools";
import { BulkDelete } from "@/components/bulk-delete";
import { ProductCatalogue } from "@/components/product-catalogue";
import { ItemDrafts } from "@/components/item-drafts";
import { itemDrafts } from "@/lib/item-drafts";

export async function generateMetadata() {
  return { title: (await getTranslations("products"))("title") };
}

type Search = Record<string, string | undefined>;

/**
 * Products (2026-12-06, owner-approved preview): the catalogue, master data
 * only — categories, models and their variants, today's prices, and what each
 * still needs. Stock, IMEIs and cost are Inventory's; prices are set only in
 * Price levels. Export and Delete work as before, on what the filters show.
 */
export default async function Products({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("items.manage");
  const t = await getTranslations("products");
  const tx = await getTranslations("productsUi");
  const sp = await searchParams;
  const company = await getCompany();
  const photosOn = hasModule(company, "product_photos");
  const [cat, levelRows, drafts] = await Promise.all([
    productCatalogue(user.companyId, sp, photosOn, user.branchId),
    sql<{ id: string; name: string }[]>`
      select id, name from price_level where company_id = ${user.companyId}
       order by (code = 'RETAIL' and (select retail_mode from company where id = ${user.companyId})) desc, sort_order, code`,
    itemDrafts(user.companyId),
  ]);

  // Export's columns: code and name first, the price levels (S1, S2, S3…) after the selling price.
  const seeCost = can(user, "cost.view");
  const base = EXPORT_COLUMNS.filter((c) => seeCost || c.key !== "last_price").map((c) => ({ key: c.key as string, label: c.label as string }));
  const at = base.findIndex((c) => c.key === "price") + 1;
  const exportCols = [...base.slice(0, at), ...levelRows.map((l) => ({ key: `level:${l.id}`, label: l.name })), ...base.slice(at)];
  const filtered = Boolean(sp.q || sp.category || sp.tracking || sp.setup || sp.show);

  return (
    <>
      <div className="page-head pc-head">
        <div>
          <h1>{t("title")}</h1>
          <p className="page-sub">{t("sub")}</p>
        </div>
        <div className="head-actions">
          <Link className="pl-ghost ci-btn" href="/items/import">{tx("import")}</Link>
          <Link className="btn" href="/items/new"><Plus size={14} /> {t("new")}</Link>
        </div>
      </div>
      <ItemDrafts rows={drafts} />
      <ProductCatalogue {...cat} sp={sp} photosOn={photosOn}
        tools={<>
          <ProductExport total={cat.shown.length} columns={exportCols} />
          <BulkDelete filtered={filtered} shown={cat.shown} />
        </>} />
    </>
  );
}
