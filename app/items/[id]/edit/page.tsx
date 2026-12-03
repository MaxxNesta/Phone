import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { getCompany, getVariantStock, getReservedQty } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { requirePermission, can } from "@/lib/auth";
import { stockCost } from "@/lib/stock-detail";
import { variantPhotos } from "@/lib/variants";
import { saveItemEdit } from "@/lib/actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { ItemEditor, type EditorItem } from "@/components/item-editor";
import { PhoneSettings } from "@/components/phone-settings";
import { serialTrackingOn, unitPacksOn } from "@/lib/features";
import type { PartNo } from "@/components/part-numbers";

export async function generateMetadata() { return { title: "Edit item" }; }

const GONE = ["SOLD", "RETURNED_TO_SUPPLIER", "WRITTEN_OFF", "ISSUED"];

/**
 * One item's editor, for a variant and for a product that has none: the same
 * page, with the sibling list only where there are siblings.
 */
export default async function EditItem({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePermission("items.manage");
  const company = await getCompany();
  if (!company) return null;
  const seeCost = can(user, "cost.view");

  const [item] = (await sql`
    select i.id, i.code, i.name, i.name_my, i.name_is_custom, i.barcode, i.purchase_uom_id, i.is_active, i.is_stocked, i.identity, i.tracks_serial,
           i.brand_id, i.base_uom_id, i.warranty_months, i.supplier_warranty_months, i.weight_kg::float as weight_kg,
           exists (select 1 from stock_movement m where m.item_id = i.id) as has_moved,
           (select count(*)::int from item c where c.parent_item_id = i.id) as variant_count,
           (select count(*)::int from item c where c.parent_item_id = i.id and c.tracks_serial) as variants_tracked,
           (select count(*)::int from item c where c.parent_item_id = i.id
              and exists (select 1 from stock_movement m where m.item_id = c.id)) as variants_moved,
           i.parent_item_id, u.code as uom_code, b.name as brand, g.name as category, pg.name as top_category,
           p.name as parent_name, p.code as parent_code,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           (select json_agg(json_build_object('a', va.name, 'o', vo.name) order by iva.sort_order)
              from item_variant_option ivo join variant_option vo on vo.id = ivo.option_id
              join variant_attribute va on va.id = vo.attribute_id
              left join item_variant_attribute iva on iva.item_id = i.parent_item_id and iva.attribute_id = va.id
             where ivo.item_id = i.id) as parts
      from item i join uom u on u.id = i.base_uom_id join item_group g on g.id = i.item_group_id
      left join item_group pg on pg.id = g.parent_id left join brand b on b.id = i.brand_id
      left join item p on p.id = i.parent_item_id
     where i.id = ${id} and i.company_id = ${company.id}`) as any[];
  if (!item) notFound();
  // A product that varies: its own settings here, each variant on its own page.
  const isModel = item.variant_count > 0;

  const [brands, uoms, packs] = await Promise.all([
    sql`select id, code, name from brand where company_id = ${company.id} order by name` as unknown as Promise<{ id: string; code: string; name: string }[]>,
    sql`select id, code, name, name_my from uom where company_id = ${company.id} and is_active order by code` as unknown as Promise<{ id: string; code: string; name: string; name_my: string | null }[]>,
    sql`select uom_id, factor::float as factor, sale_price::float as price, barcode from v_item_pack where item_id = ${id} and not standard` as unknown as Promise<{ uom_id: string; factor: number; price: number | null; barcode: string | null }[]>,
  ]);
  const familyIds = [id, ...((await sql`select id from item where parent_item_id = ${id}`) as unknown as { id: string }[]).map((r) => r.id)];
  const [levels, prices, stock, purchases, reservedAll, cost, serials, serialCount, partNos, locked] = await Promise.all([
    sql`select id, name from price_level where company_id = ${company.id}
         order by (code = 'RETAIL' and (select retail_mode from company where id = ${company.id})) desc, sort_order, code` as unknown as Promise<{ id: string; name: string }[]>,
    // Today's price per level and unit: the piece and each pack (0236).
    sql`select distinct on (price_level_id, uom_id) price_level_id, uom_id, price,
               uom_id = (select base_uom_id from item where id = ${id}) as is_base
          from item_price
         where item_id = ${id} and valid_from <= fn_shop_today()
         order by price_level_id, uom_id, valid_from desc` as unknown as Promise<any[]>,
    sql`select coalesce(sum(qty_on_hand), 0)::float as qty, coalesce(sum(value_on_hand), 0)::float as value
          from v_stock_on_hand where item_id = ${id}` as unknown as Promise<any[]>,
    sql`select d.id, d.doc_no, to_char(d.doc_date, 'DD Mon YYYY') as date, bp.name as supplier,
               sum(dl.base_qty)::float as qty, (sum(dl.net_amount) / nullif(sum(dl.base_qty), 0))::float as unit_cost
          from document_line dl join document d on d.id = dl.document_id
          left join business_partner bp on bp.id = d.partner_id
         where d.company_id = ${company.id} and dl.item_id = ${id} and d.doc_type = 'GOODS_RECEIPT'
           and d.status = 'POSTED' and dl.base_qty > 0
         group by d.id, bp.name order by d.doc_date desc, d.created_at desc limit 5` as unknown as Promise<any[]>,
    getReservedQty(company.id, [id]) as unknown as Promise<Array<{ item_id: string; reserved_qty: string }>>,
    seeCost ? stockCost(id) : Promise.resolve(null),
    item.tracks_serial
      ? sql`select serial_id, imei, status, location_name from v_stock_serial
             where company_id = ${company.id} and item_id = ${id} and status <> all(${GONE})
             order by received_date desc nulls last, imei limit 5` as unknown as Promise<any[]>
      : Promise.resolve([]),
    item.tracks_serial
      ? sql`select count(*)::int as n from v_stock_serial
             where company_id = ${company.id} and item_id = ${id} and status <> all(${GONE})` as unknown as Promise<any[]>
      : Promise.resolve([{ n: 0 }]),
    sql`select kind, part_no as no, coalesce(maker, '') as maker from item_part_number
         where item_id = ${id} order by kind, part_no` as unknown as Promise<PartNo[]>,
    // Counted in already (this product or a variant): the unit holds (lib/actions.ts updateItem refuses too).
    sql`select exists (select 1 from stock_movement where item_id = any(${familyIds}))
            or exists (select 1 from document_line where item_id = any(${familyIds})) as used` as unknown as Promise<{ used: boolean }[]>,
  ]);

  // Siblings, with the picture each one shows.
  let siblings: EditorItem["siblings"] = [];
  let photo: string | null = item.photo_version ? `/items/${id}/photo?v=${item.photo_version}` : null;
  /* Where the photo comes from (2026-11-25): a model's is every variant's
     default; a variant's is its colour's, shared by every size of it. */
  const photoInfo: EditorItem["photoInfo"] = { modelName: item.parent_name ?? item.name, scope: null, inherits: false, colours: [], modelPhoto: null };
  if (item.parent_item_id || isModel) {
    const family = item.parent_item_id ?? id;
    const vs = (await getVariantStock(company.id, family)) as unknown as (Parameters<typeof variantPhotos>[0][number] & Record<string, any>)[];
    const photos = variantPhotos(vs);
    siblings = (vs as any[]).filter((v) => v.parent_item_id === family)
      .sort((a, b) => String(a.code).localeCompare(String(b.code)))
      .map((v) => ({ id: v.id, code: v.code, name: v.name, qty: Number(v.qty_on_hand),
                     parts: ((v.parts ?? []) as any[]).map((p) => p.option as string), photo: photos.srcFor(v) }));
    if (!isModel) photo = siblings.find((s) => s.id === id)?.photo ?? photo;
    const pv = vs.find((v) => v.parent_photo_version)?.parent_photo_version;
    if (pv) photoInfo.modelPhoto = `/items/${family}/photo?v=${pv}`;
    // The attribute photos belong to: the one already photographed, else colour, else the first.
    const me = vs.find((v) => v.id === id);
    const parts = (me?.parts ?? vs[0]?.parts ?? []) as { attributeId: string; attribute: string; optionId: string; option: string }[];
    const attr = photos.photoAttributeId ?? parts.find((p) => /colou?r|အရောင်/i.test(p.attribute))?.attributeId ?? parts[0]?.attributeId ?? null;
    if (me && attr) {
      const p = parts.find((x) => x.attributeId === attr);
      if (p) photoInfo.scope = { optionId: p.optionId, option: p.option, attribute: p.attribute,
                                 count: vs.filter((v) => v.parts?.some((x) => x.optionId === p.optionId)).length };
      const shot = photos.pictureFor(me);
      photoInfo.inherits = !shot || shot.id === family;
    }
    if (isModel && attr) {
      photoInfo.colours = [...new Set(vs.filter((v) => v.photo_version).flatMap((v) =>
        (v.parts ?? []).filter((x) => x.attributeId === attr).map((x) => x.option)))];
    }
  }

  const onHand = Number(stock[0]?.qty ?? 0);
  const reserved = reservedAll.filter((r) => r.item_id === id).reduce((s, r) => s + Number(r.reserved_qty), 0);
  const priceBy = new Map(prices.filter((p) => p.is_base && p.price != null).map((p) => [p.price_level_id as string, String(Number(p.price))]));
  const packPriceBy = (levelId: string) => Object.fromEntries(prices
    .filter((p) => !p.is_base && p.price != null && p.price_level_id === levelId).map((p) => [p.uom_id as string, String(Number(p.price))]));

  const data: EditorItem = {
    id, code: item.code, name: item.name, nameCustom: !!item.name_is_custom, barcode: item.barcode ?? "", weightKg: item.weight_kg == null ? "" : String(item.weight_kg),
    isActive: item.is_active, isStocked: item.is_stocked, identity: item.identity, tracksSerial: !!item.tracks_serial,
    uom: item.uom_code, brand: item.brand,
    category: item.top_category ? `${item.top_category} / ${item.category}` : item.category,
    parentId: item.parent_item_id, parentName: item.parent_name,
    isModel, nameMy: item.name_my ?? "", brandId: item.brand_id ?? "", uomId: item.base_uom_id,
    ownPhoto: item.photo_version ? `/items/${id}/photo?v=${item.photo_version}` : null,
    photoInfo,
    packs: packs.map((p) => ({ uomId: p.uom_id, factor: Number(p.factor), price: p.price, barcode: p.barcode })), brands, uoms,
    buyUomId: (item.purchase_uom_id as string | null) ?? null,
    // Packs show when the shop uses them, or when this product already has some.
    unitPacks: unitPacksOn(company) || packs.length > 0,
    // Counted in already (this product or a variant): the unit holds (lib/actions.ts updateItem refuses too).
    unitLocked: Boolean(locked[0]?.used),
    partNumbers: partNos,
    parts: (item.parts ?? []) as { a: string; o: string }[],
    photo, siblings,
    levels: levels.map((l) => ({ id: l.id, name: l.name, price: priceBy.get(l.id) ?? "", packs: packPriceBy(l.id) })),
    stock: { onHand, reserved, available: onHand - reserved,
             avgCost: seeCost && onHand > 0 ? Number(stock[0].value) / onHand : null },
    unitCost: cost ? cost.totalUnitCost : null,
    seeCost,
    purchases: purchases.map((p) => ({ id: p.id, no: p.doc_no, date: p.date, supplier: p.supplier, qty: Number(p.qty),
                                        unitCost: seeCost && p.unit_cost != null ? Number(p.unit_cost) : null })),
    serials: serials.map((s) => ({ id: s.serial_id, imei: s.imei, status: s.status, where: s.location_name })),
    serialCount: Number(serialCount[0]?.n ?? 0),
  };

  const trail = item.parent_item_id
    ? [{ label: "Products", href: "/products" }, { label: item.parent_name, href: `/items/${item.parent_item_id}` },
       { label: item.code }]
    : [{ label: "Products", href: "/products" }, { label: item.name, href: `/items/${id}` }, { label: "Edit" }];
  const canTrack = item.is_stocked && !item.parent_item_id;

  return (
    <div className="ie">
      <Breadcrumbs trail={trail} />
      {/* Tracking and warranty belong to the product (and so to all its variants). */}
      <ItemEditor item={data} action={saveItemEdit} photosOn={hasModule(company, "product_photos")}
        tracking={canTrack ? <PhoneSettings item={item} embedded serial={serialTrackingOn(await getCompany())} /> : null} />
    </div>
  );
}
