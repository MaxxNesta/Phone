import { sql } from "./db";
import { inventorySummary, catalogFacets } from "./phone";
import { catalogSelection } from "@/components/catalog-filters";
import { levelSeen, seenLocations } from "./branch-scope";

type Search = Record<string, string | undefined>;

/**
 * The All products list as the filters leave it, with the price at every
 * level: what the page shows a page of, and what Export writes in full.
 */
export async function productList(co: string, sp: Search) {
  const facets = await catalogFacets(co, sp.category || undefined, sp.brand || undefined);
  const [{ rows }, levels, lastBuy, prices, invoiced] = await Promise.all([
    // Stock and cost of the branches this person may see, as on the Stock page.
    inventorySummary(co, { locs: await seenLocations(), q: sp.q || undefined, groupId: sp.category || undefined, ...catalogSelection(sp, facets) }),
    otherLevels(co),
    sql`select dl.item_id, max(d.posting_date) as d from document_line dl
          join document d on d.id = dl.document_id
         where d.company_id = ${co} and d.doc_type = 'GOODS_RECEIPT' and d.status = 'POSTED'
         group by dl.item_id`,
    sql`select distinct on (item_id, price_level_id) item_id, price_level_id, price::float as price
          from item_price where company_id = ${co} and valid_from <= fn_shop_today()
           and uom_id = (select base_uom_id from item where item.id = item_price.item_id)
         order by item_id, price_level_id, valid_from desc`,
    // What the supplier last charged, read from the posted invoice (never kept on the item).
    // Goods with no bill yet, such as opening stock, show their average cost instead (below).
    sql`select distinct on (dl.item_id) dl.item_id, (dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1))::float as price
          from document_line dl join document d on d.id = dl.document_id
         where d.company_id = ${co} and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
         order by dl.item_id, d.doc_date desc, d.created_at desc, dl.line_no desc`,
  ]);
  const lastPrice = new Map((invoiced as any[]).map((r) => [r.item_id as string, r.price as number]));
  const bought = new Map(lastBuy.map((r: any) => [r.item_id as string, r.d]));
  const priceAt = new Map<string, Record<string, number>>();
  for (const p of prices as any[]) priceAt.set(p.item_id, { ...priceAt.get(p.item_id), [p.price_level_id]: p.price });

  const identity = (r: any) => r.identity ?? (r.tracks_serial ? "IMEI" : "NONE");
  const list = (rows as any[])
    .filter((r) => !sp.tracking || identity(r) === sp.tracking)
    .filter((r) => !sp.status || r.status === sp.status)
    .map((r) => ({ ...r, last_bought: bought.get(r.id) ?? null, last_price: lastPrice.get(r.id) ?? r.avg_cost ?? null, levels: priceAt.get(r.id) ?? {} }));
  return { all: rows as any[], list, facets, levels: [...levels] };
}

/** The price levels besides the one Sale price already shows (RETAIL_PRICE in lib/phone.ts), so no price is exported twice. */
export const otherLevels = async (co: string) => sql<{ id: string; name: string }[]>`
  select pl.id, pl.name from price_level pl where pl.company_id = ${co} and ${levelSeen(await seenLocations())}
     and pl.id <> (select l.id from price_level l where l.company_id = ${co} order by (l.code = 'RETAIL') desc, l.sort_order, l.code limit 1)
   order by pl.sort_order, pl.code`;

/** Every column Export can write, item code first. */
export const EXPORT_COLUMNS = [
  { key: "code", label: "Item code" },
  { key: "product", label: "Product" },
  { key: "variant", label: "Variant" },
  { key: "category", label: "Category" },
  { key: "subcategory", label: "Subcategory" },
  { key: "brand", label: "Brand" },
  { key: "tracking", label: "Tracking" },
  { key: "price", label: "Sale price" },
  { key: "last_price", label: "Purchase price" },
  { key: "on_hand", label: "On hand" },
  { key: "available", label: "Available" },
  { key: "status", label: "Status" },
  { key: "last_purchase", label: "Last purchased" },
] as const;
