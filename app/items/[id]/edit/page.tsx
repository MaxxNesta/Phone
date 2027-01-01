import { notFound, redirect } from "next/navigation";
import { stockMoved } from "@/lib/category-tracking";
import { sql } from "@/lib/db";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { requirePermission } from "@/lib/auth";
import { variantPhotos } from "@/lib/variants";
import { saveItemEdit } from "@/lib/actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { RecordHistory } from "@/components/record-history";
import { ItemEditor, type EditorItem, type EditorVariant } from "@/components/item-editor";
import { PhoneSettings } from "@/components/phone-settings";
import { serialTrackingOn, unitPacksOn } from "@/lib/features";
import type { PartNo } from "@/components/part-numbers";

export async function generateMetadata() { return { title: "Edit product" }; }

/**
 * A product's editor (2026-12-06, owner-approved preview): what it is and how
 * it is sold, its photo and today's prices beside it — no stock, IMEIs, cost
 * or purchases (those are Inventory's) and no price entry (Price levels').
 * A model carries its variants in one table, each opening in place; a
 * variant's own address opens its model with that row open.
 */
export default async function EditItem({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ v?: string }>;
}) {
  const { id } = await params;
  const { v: openVariant } = await searchParams;
  await requirePermission("items.manage");
  const company = await getCompany();
  if (!company) return null;

  const [item] = (await sql`
    select i.id, i.code, i.name, i.name_my, i.short_name, i.name_is_custom, i.barcode, i.purchase_uom_id, i.is_active, i.is_stocked, i.identity, i.tracks_serial,
           i.brand_id, i.base_uom_id, i.warranty_months, i.supplier_warranty_months, i.weight_kg::float as weight_kg,
           ${stockMoved(sql`i.id`)} as has_moved,
           coalesce((select json_agg(json_build_object('barcode', xb.barcode, 'note', coalesce(xb.note, '')) order by xb.created_at)
                       from item_barcode xb where xb.item_id = i.id), '[]'::json) as extra_barcodes,
           (select count(*)::int from item c where c.parent_item_id = i.id) as variant_count,
           (select count(*)::int from item c where c.parent_item_id = i.id and c.tracks_serial) as variants_tracked,
           (select count(*)::int from item c where c.parent_item_id = i.id
              and ${stockMoved(sql`c.id`)}) as variants_moved,
           i.parent_item_id, u.code as uom_code, b.name as brand, g.name as category, pg.name as top_category,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version
      from item i join uom u on u.id = i.base_uom_id join item_group g on g.id = i.item_group_id
      left join item_group pg on pg.id = g.parent_id left join brand b on b.id = i.brand_id
     where i.id = ${id} and i.company_id = ${company.id}`) as any[];
  if (!item) notFound();
  // A variant is edited on its model's table, opened on its own row.
  if (item.parent_item_id) redirect(`/items/${item.parent_item_id}/edit?v=${id}`);
  const isModel = item.variant_count > 0;

  const [brands, uoms, packs, variantRows] = await Promise.all([
    sql`select id, code, name from brand where company_id = ${company.id} order by name` as unknown as Promise<{ id: string; code: string; name: string }[]>,
    sql`select id, code, name, name_my from uom where company_id = ${company.id} and is_active order by code` as unknown as Promise<{ id: string; code: string; name: string; name_my: string | null }[]>,
    sql`select uom_id, factor::float as factor, sale_price::float as price, barcode from v_item_pack where item_id = ${id} and not standard` as unknown as Promise<{ uom_id: string; factor: number; price: number | null; barcode: string | null }[]>,
    // Every variant, hidden ones too (to bring one back), with its options in the model's order.
    isModel ? sql`
      select i.id, i.code, i.name, i.name_is_custom, i.barcode, i.is_active, i.weight_kg::float as weight_kg, i.parent_item_id,
             to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
             to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') as parent_photo_version,
             coalesce(json_agg(json_build_object('attributeId', attr.id, 'attribute', attr.name, 'optionId', o.id, 'option', o.name)
                        order by coalesce(iva.sort_order, 0), attr.name) filter (where o.id is not null), '[]') as parts
        from item i join item p on p.id = i.parent_item_id
        left join item_variant_option ivo on ivo.item_id = i.id
        left join variant_option o on o.id = ivo.option_id
        left join variant_attribute attr on attr.id = o.attribute_id
        left join item_variant_attribute iva on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
       where i.company_id = ${company.id} and i.parent_item_id = ${id}
       group by i.id, p.photo_updated_at
       order by i.is_active desc, i.code` as unknown as Promise<any[]> : Promise.resolve([] as any[]),
  ]);
  const familyIds = [id, ...variantRows.map((v) => v.id as string)];
  const [levels, prices, partNos, locked] = await Promise.all([
    sql`select id, name from price_level where company_id = ${company.id} and branch_id is null
         order by (code = 'RETAIL' and (select retail_mode from company where id = ${company.id})) desc, sort_order, code` as unknown as Promise<{ id: string; name: string }[]>,
    // Today's price per level and unit, for the product and every variant: the piece and each pack (0236).
    sql`select distinct on (ip.item_id, ip.price_level_id, ip.uom_id) ip.item_id, ip.price_level_id, ip.uom_id, ip.price,
               ip.uom_id = i.base_uom_id as is_base
          from item_price ip join item i on i.id = ip.item_id
         where ip.item_id = any(${familyIds}) and ip.valid_from <= fn_shop_today()
         order by ip.item_id, ip.price_level_id, ip.uom_id, ip.valid_from desc` as unknown as Promise<any[]>,
    sql`select item_id, kind, part_no as no, coalesce(maker, '') as maker from item_part_number
         where item_id = any(${familyIds}) order by kind, part_no` as unknown as Promise<(PartNo & { item_id: string })[]>,
    // Counted in already (this product or a variant): the unit holds (lib/actions.ts updateItem refuses too).
    sql`select exists (select 1 from stock_movement where item_id = any(${familyIds}))
            or exists (select 1 from document_line where item_id = any(${familyIds})) as used` as unknown as Promise<{ used: boolean }[]>,
  ]);
  const priceOf = (itemId: string, levelId: string) => {
    const p = prices.find((x) => x.item_id === itemId && x.price_level_id === levelId && x.is_base && x.price != null);
    return p ? String(Number(p.price)) : "";
  };
  const partsFor = (itemId: string) => partNos.filter((p) => p.item_id === itemId).map(({ kind, no, maker }) => ({ kind, no, maker }));

  /* Where the photo comes from (2026-11-25): a model's is every variant's
     default; a variant's is its colour's, shared by every size of it. */
  const photos = variantPhotos(variantRows);
  const modelPhoto = item.photo_version ? `/items/${id}/photo?v=${item.photo_version}` : null;
  const firstParts = (variantRows[0]?.parts ?? []) as { attributeId: string; attribute: string; optionId: string; option: string }[];
  const photoAttr = photos.photoAttributeId ?? firstParts.find((p) => /colou?r|အရောင်/i.test(p.attribute))?.attributeId ?? firstParts[0]?.attributeId ?? null;
  const variants: EditorVariant[] = variantRows.map((v) => {
    const parts = v.parts as { attributeId: string; attribute: string; optionId: string; option: string }[];
    const p = photoAttr ? parts.find((x) => x.attributeId === photoAttr) : undefined;
    const shot = photos.pictureFor(v);
    return {
      id: v.id, code: v.code, name: v.name, nameCustom: !!v.name_is_custom, barcode: v.barcode ?? "", isActive: v.is_active,
      weightKg: v.weight_kg == null ? "" : String(v.weight_kg),
      parts: parts.map((x) => ({ a: x.attribute, o: x.option })),
      photo: photos.srcFor(v),
      photoInfo: {
        modelName: item.name, modelPhoto, colours: [], inherits: !shot || shot.id === id,
        scope: p ? { optionId: p.optionId, option: p.option, attribute: p.attribute,
                     count: variantRows.filter((r) => (r.parts as any[]).some((x) => x.optionId === p.optionId)).length } : null,
      },
      colour: p ? { id: p.optionId, name: p.option } : null,
      prices: levels.map((l) => priceOf(v.id, l.id)),
      partNumbers: partsFor(v.id),
    };
  });
  const colourNames = [...new Set(variants.filter((v) => v.photo && !v.photoInfo.inherits).map((v) => v.colour?.name).filter(Boolean))] as string[];

  const data: EditorItem = {
    id, code: item.code, name: item.name, nameCustom: !!item.name_is_custom, barcode: item.barcode ?? "", weightKg: item.weight_kg == null ? "" : String(item.weight_kg),
    extraBarcodes: item.extra_barcodes ?? [],
    isActive: item.is_active, isStocked: item.is_stocked, identity: item.identity,
    uom: item.uom_code, brand: item.brand,
    category: item.top_category ? `${item.top_category} / ${item.category}` : item.category,
    isModel, nameMy: item.name_my ?? "", shortName: item.short_name ?? "", brandId: item.brand_id ?? "", uomId: item.base_uom_id,
    ownPhoto: modelPhoto,
    photoInfo: { modelName: item.name, scope: null, inherits: false, colours: colourNames, modelPhoto },
    packs: packs.map((p) => ({ uomId: p.uom_id, factor: Number(p.factor), price: p.price, barcode: p.barcode })), brands, uoms,
    buyUomId: (item.purchase_uom_id as string | null) ?? null,
    // Packs show when the shop uses them, or when this product already has some.
    unitPacks: unitPacksOn(company) || packs.length > 0,
    unitLocked: Boolean(locked[0]?.used),
    partNumbers: partsFor(id),
    levels: levels.map((l) => ({ id: l.id, name: l.name, price: priceOf(id, l.id),
      packs: Object.fromEntries(prices.filter((p) => p.item_id === id && !p.is_base && p.price != null && p.price_level_id === l.id)
        .map((p) => [p.uom_id as string, String(Number(p.price))])) })),
    variants, openVariant: openVariant ?? null,
  };

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: "Products", href: "/products" }, { label: item.name }]} />
      {/* Tracking and warranty belong to the product (and so to all its variants). */}
      <ItemEditor item={data} action={saveItemEdit} photosOn={hasModule(company, "product_photos")}
        tracking={item.is_stocked && (serialTrackingOn(company) || company.retail_mode) ? <PhoneSettings item={item} embedded serial={serialTrackingOn(company)} /> : null} />
      <div className="ie4-history"><RecordHistory tables={["item", "item_price"]} id={id} /></div>
    </div>
  );
}
