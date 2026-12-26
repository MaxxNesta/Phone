import { serialTrackingOn, unitPacksOn } from "@/lib/features";
import Link from "next/link";
import { sql } from "@/lib/db";
import { currentUser, can } from "@/lib/auth";
import { createItem } from "@/lib/actions";
import { allCategories } from "@/lib/tree";
import { getBrands, getCompany, getVariantAttributes } from "@/lib/queries";
import { ItemForm } from "@/components/item-form";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";
import { itemDraft } from "@/lib/item-drafts";
import { isUuid } from "@/lib/input";

export default async function NewItem({ searchParams }: { searchParams: Promise<{ draft?: string }> }) {
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  const t = await getTranslations("items");
  const c = await getTranslations("common");
  if (!co) return <div className="empty">{c("noCompany")}</div>;
  // Carrying on with an unfinished product (item_draft, 0263); a draft that is gone starts a blank form.
  const draftParam = (await searchParams).draft;
  const draft = isUuid(draftParam) ? await itemDraft(co.id, draftParam as string) : null;

  const [nodes, uoms, brands, variantAttributes, levels] = await Promise.all([
    allCategories(co.id),
    sql`select id, code, name, name_my from uom where company_id = ${co.id} and is_active order by code`,
    getBrands(co.id),
    getVariantAttributes(co.id),
    // A wholesaler prices each unit twice: on the list it sells from, and on Retail.
    co.retail_mode ? [] : sql`
      select name from price_level where company_id = ${co.id} and (code = 'RETAIL' or id = fn_default_price_level(${co.id}))
       order by id = fn_default_price_level(${co.id}) desc`,
  ]);

  if (nodes.length === 0) {
    return (
      <>
        <div className="page-head">
          <h1>{t("newItem")}</h1>
        </div>
        <div className="alert">
          {t("noCategories")}{" "}
          <Link href="/items/categories" style={{ textDecoration: "underline" }}>
            {t("addCategoryFirst")}
          </Link>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>{t("newItem")}</h1>
        <HelpHint>{t("newItemHelp")}</HelpHint>
      </div>

      <ItemForm
        key={draft?.id ?? "new"}
        draft={draft}
        variantAttributes={variantAttributes as never}
        action={createItem}
        nodes={nodes}
        uoms={uoms as never}
        brands={brands as never}
        returnTo="/products"
        retail={Boolean((await getCompany())?.retail_mode)}
        serial={serialTrackingOn(await getCompany())}
        packs={unitPacksOn(await getCompany())}
        priceLevels={levels.length === 2 ? [levels[0].name as string, levels[1].name as string] : undefined}
        canAddBrand={can((await currentUser())!, "brands.manage")}
        canKeepDuplicates={can((await currentUser())!, "items.duplicates")}
      />
    </>
  );
}
