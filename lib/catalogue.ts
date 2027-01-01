import { levelSeen, seenLocations } from "./branch-scope";
import { sql } from "./db";

/**
 * The Products page as a catalogue (2026-12-06, owner: "Products act like
 * master data; real products are in Inventory › Stock"): every model with
 * its variants, today's price at each level, and what each still needs to
 * sell cleanly — no stock, no cost. Filters by the same names Export reads
 * (q, category, tracking), so Export writes what the page shows.
 */
export type CatalogueVariant = {
  id: string; code: string; name: string; options: string[]; barcode: boolean; active: boolean; photo: string | null;
  /** Today's price at each level, in the levels' order (base unit). */
  prices: (number | null)[];
};
export type CatalogueModel = {
  id: string; code: string; name: string; isModel: boolean; brand: string | null; category: string;
  tracking: string; photo: string | null; variants: CatalogueVariant[];
  /** What is missing: "price", "barcode", "photo" (only with the photos add-on). */
  gaps: string[];
  /** Bought for the business, never sold (item_group.purchase_only, 0267). */
  bought: boolean;
};

const PAGE = 40;

export async function productCatalogue(co: string, sp: Record<string, string | undefined>, photosOn: boolean, branchId: string | null = null) {
  const visible = levelSeen(await seenLocations());
  const show = sp.show === "hidden" ? "hidden" : sp.show === "all" ? "all" : "active";
  const [rows, levels, prices, cats, brands, [branch]] = await Promise.all([
    sql`
      select i.id, i.code, i.name, i.short_name, i.parent_item_id, coalesce(p.id, i.id) as model_id, coalesce(p.code, i.code) as model_code,
             coalesce(p.name, i.name) as model_name, coalesce(gp.id, g.id) as cat_id, coalesce(gp.name, g.name) as category,
             b.name as brand, coalesce(i.identity, case when i.tracks_serial then 'IMEI' else 'NONE' end) as identity,
             i.is_active, nullif(trim(coalesce(i.barcode, '')), '') is not null as has_barcode,
             coalesce(g.purchase_only, false) as bought,
             (select coalesce(array_agg(o.name order by coalesce(iva.sort_order, 0), a.name), '{}')
                from item_variant_option ivo join variant_option o on o.id = ivo.option_id
                join variant_attribute a on a.id = o.attribute_id
                left join item_variant_attribute iva on iva.item_id = i.parent_item_id and iva.attribute_id = a.id
               where ivo.item_id = i.id) as options,
             case when i.photo_updated_at is not null then '/items/' || i.id || '/photo?v=' || to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') end as photo,
             case when p.photo_updated_at is not null then '/items/' || p.id || '/photo?v=' || to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') end as model_photo
        from item i
        left join item p on p.id = i.parent_item_id
        left join brand b on b.id = coalesce(p.brand_id, i.brand_id)
        left join item_group g on g.id = i.item_group_id
        left join item_group gp on gp.id = g.parent_id
       where i.company_id = ${co}
         and not exists (select 1 from item c where c.parent_item_id = i.id)
       order by coalesce(p.name, i.name), i.code`,
    sql<{ id: string; name: string }[]>`
      select pl.id, pl.name from price_level pl where pl.company_id = ${co} and ${visible}
       order by (pl.code = 'RETAIL' and (select retail_mode from company where id = ${co})) desc, pl.sort_order, pl.code`,
    sql`select distinct on (ip.item_id, ip.price_level_id) ip.item_id, ip.price_level_id, ip.price::float as price
          from item_price ip join item i on i.id = ip.item_id
         where ip.company_id = ${co} and ip.valid_from <= fn_shop_today() and ip.uom_id = i.base_uom_id
         order by ip.item_id, ip.price_level_id, ip.valid_from desc`,
    sql<{ id: string; name: string }[]>`select id, name from item_group where company_id = ${co} and parent_id is null order by name`,
    sql<{ name: string }[]>`select name from brand where company_id = ${co} order by name`,
    // The signed-in user's branch price list (0286), if their branch has one.
    sql<{ level: string | null }[]>`select fn_branch_price_level(${branchId}::uuid) as level`,
  ]);
  const priceAt = new Map<string, number>();
  for (const p of prices as any[]) priceAt.set(`${p.item_id}|${p.price_level_id}`, p.price);

  // Fold variants under their model.
  const byModel = new Map<string, CatalogueModel & { catId: string; hay: string }>();
  for (const r of rows as any[]) {
    let m = byModel.get(r.model_id);
    if (!m) {
      m = { id: r.model_id, code: r.model_code, name: r.model_name, isModel: !!r.parent_item_id, brand: r.brand, category: r.category,
            tracking: r.identity, photo: r.model_photo ?? (r.parent_item_id ? null : r.photo), variants: [], gaps: [], catId: r.cat_id, hay: "",
            bought: !!r.bought };
      byModel.set(r.model_id, m);
    }
    m.variants.push({ id: r.id, code: r.code, name: r.name, options: r.options ?? [], barcode: r.has_barcode, active: r.is_active,
      photo: r.photo ?? r.model_photo ?? null, prices: levels.map((l) => priceAt.get(`${r.id}|${l.id}`) ?? null) });
    m.hay += ` ${r.code} ${r.name} ${r.short_name ?? ""} ${(r.options ?? []).join(" ")}`;
  }
  const models = [...byModel.values()].map((m) => {
    const live = m.variants.filter((v) => v.active);
    // Bought for the business (0267): never sold, so no price, barcode or photo is missing.
    const gaps = live.length === 0 || m.bought ? [] : [
      ...(live.some((v) => v.prices[0] == null) ? ["price"] : []),
      ...(live.some((v) => !v.barcode) ? ["barcode"] : []),
      ...(photosOn && !m.photo && live.some((v) => !v.photo) ? ["photo"] : []),
    ];
    // Shown: the model's own photo, else the first variant's (a colour photo).
    return { ...m, gaps, active: live.length > 0, photo: m.photo ?? m.variants.find((v) => v.photo)?.photo ?? null };
  });

  // Things the shop sells by default; office and asset purchases on their own (?kind=bought).
  const bought = sp.kind === "bought";
  const boughtCount = models.filter((m) => m.active && m.bought).reduce((s, m) => s + m.variants.filter((v) => v.active).length, 0);
  // Counts for the side: every active product of this kind, before the filters below.
  const activeModels = models.filter((m) => m.active && m.bought === bought);
  const countIn = (pred: (m: (typeof models)[number]) => boolean) => activeModels.filter(pred).reduce((s, m) => s + m.variants.filter((v) => v.active).length, 0);
  const categories = cats.map((c) => ({ id: c.id, name: c.name, n: countIn((m) => m.catId === c.id) })).filter((c) => c.n > 0);
  const brandCounts = brands.map((b) => ({ name: b.name, n: countIn((m) => m.brand === b.name) })).filter((b) => b.n > 0);

  const needle = sp.q?.trim().toLowerCase() ?? "";
  const filtered = models.filter((m) =>
    m.bought === bought
    && (show === "all" || (show === "active" ? m.active : m.variants.some((v) => !v.active)))
    && (!sp.category || m.catId === sp.category)
    && (!sp.tracking || m.tracking === sp.tracking)
    && (sp.setup !== "1" || m.gaps.length > 0)
    && (!needle || `${m.name} ${m.code} ${m.brand ?? ""} ${m.hay}`.toLowerCase().includes(needle)));
  // The branch's list at index 0 is the sale price itself: nothing to tell apart.
  const ownAt = branch?.level ? levels.findIndex((l) => l.id === branch.level) : -1;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  return {
    models: filtered.slice((page - 1) * PAGE, page * PAGE).map(({ id, code, name, isModel, brand, category, tracking, photo, variants, gaps, bought }): CatalogueModel =>
      ({ id, code, name, isModel, brand, category, tracking, photo, variants, gaps, bought })),
    matched: filtered.length,
    /** Every product the filters match, for Delete: id → name. */
    shown: filtered.flatMap((m) => m.variants.map((v) => ({ id: v.id, name: v.name }))),
    page: Math.min(page, pages), pages,
    levels: levels.map((l) => l.name),
    /** Which of levels the user's branch sells at (0286), null for the sale price. */
    own: ownAt > 0 ? ownAt : null,
    totals: {
      products: countIn(() => true), models: activeModels.length,
      tracked: countIn((m) => m.tracking !== "NONE"), byQty: countIn((m) => m.tracking === "NONE"),
      needSetup: activeModels.filter((m) => m.gaps.length > 0).length,
      hidden: models.reduce((s, m) => s + m.variants.filter((v) => !v.active).length, 0),
      bought: boughtCount,
    },
    categories, brands: brandCounts,
    /** Every code and name, for the search box's suggestions: c code, n name, m model, v the variant (null for a model or a plain product). */
    index: [
      ...models.filter((m) => m.isModel).map((m) => ({ c: m.code, n: m.name, m: m.id, v: null as string | null, a: m.active })),
      ...models.flatMap((m) => m.variants.map((v) => ({ c: v.code, n: v.name, m: m.id, v: m.isModel ? v.id : null, a: v.active }))),
    ],
  };
}
