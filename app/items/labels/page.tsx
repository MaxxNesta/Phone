import { sql } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { allCategories } from "@/lib/tree";
import { salePriceAt } from "@/lib/phone";
import { sanitizeLabel } from "@/lib/label-config";
import { LabelPrinter, type LabelItem } from "@/components/label-printer";

export const metadata = { title: "Print labels" };

/**
 * Products → Print labels (0272). Pick products and how many stickers, see
 * one at its real proportions, print. Opened from a product (?add=) or a
 * goods receipt (?doc=), the list starts filled.
 */
export default async function LabelsPage({ searchParams }: { searchParams: Promise<{ add?: string; doc?: string }> }) {
  const user = await requirePermission("inventory.view");
  const co = user.companyId;
  const { add, doc } = await searchParams;
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

  const [items, categories, [company]] = await Promise.all([
    sql`
      select i.id, i.code, i.name, i.name_my, i.is_stocked, i.item_group_id, i.barcode,
             (select array_agg(xb.barcode) from item_barcode xb where xb.item_id = i.id) as barcodes,
             coalesce(h.qty, 0)::text as on_hand, coalesce(${salePriceAt(user.branchId)}, 0)::text as sale_price, '0' as next_cost,
             (select u.code from uom u where u.id = i.base_uom_id) as uom_code,
             p.name as model,
             (select json_agg(json_build_object('a', a.name, 'o', o.name) order by a.sort_order, a.name)
                from item_variant_option ivo
                join variant_option o on o.id = ivo.option_id
                join variant_attribute a on a.id = o.attribute_id
               where ivo.item_id = i.id) as variant,
             (select b.name from brand b where b.id = coalesce(p.brand_id, i.brand_id)) as brand
        from item i
        left join item p on p.id = i.parent_item_id
        left join (select item_id, sum(qty_on_hand) as qty from v_stock_on_hand where company_id = ${co} group by item_id) h
          on h.item_id = i.id
       where i.company_id = ${co} and i.is_active
         -- Shelf goods only: no services, and nothing from a not-for-sale
         -- group (fixed assets, office and expense items, 0267).
         and i.is_stocked
         and not coalesce((select g.purchase_only from item_group g where g.id = i.item_group_id), false)
         -- A model with variants is a heading: its variants get the stickers.
         and not exists (select 1 from item c where c.parent_item_id = i.id)
       order by i.code`,
    allCategories(co),
    sql`select name, label_config from company where id = ${co}`,
  ]);

  // A receipt's lines in their order, one sticker per unit received.
  let picks: { id: string; qty: number }[] = [];
  if (uuid(doc)) {
    const rows = await sql`
      select dl.item_id as id, sum(dl.base_qty)::float as qty, min(dl.line_no) as n
        from document_line dl join document d on d.id = dl.document_id
        join item i on i.id = dl.item_id and i.is_stocked
       where d.id = ${uuid(doc)} and d.company_id = ${co} and dl.base_qty > 0
         and not coalesce((select g.purchase_only from item_group g where g.id = i.item_group_id), false)
       group by dl.item_id order by n`;
    picks = rows.map((r) => ({ id: r.id as string, qty: Math.ceil(Number(r.qty)) }));
  } else if (uuid(add)) {
    picks = [{ id: uuid(add)!, qty: 1 }];
  }

  return (
    <LabelPrinter
      items={items as unknown as LabelItem[]}
      categories={categories}
      shop={company.name as string}
      config={sanitizeLabel(company.label_config)}
      canSave={can(user, "items.manage")}
      initial={picks.filter((p) => items.some((i) => i.id === p.id))}
    />
  );
}
