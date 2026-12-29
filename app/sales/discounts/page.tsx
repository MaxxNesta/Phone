import { sql } from "@/lib/db";
import { getCompany } from "@/lib/queries";
import { createVolumeDiscount, deactivateVolumeDiscount, activateVolumeDiscount } from "@/lib/actions";
import { VolumeDiscountForm } from "@/components/volume-discount-form";
import { VolumeDiscountRow } from "@/components/volume-discount-row";
import { money } from "@/lib/format";
import { unitParts } from "@/lib/pack-split";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export default async function Discounts() {
  const t = await getTranslations("salesDiscounts");
  const tc = await getTranslations("common");
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  const [bands, items, groups] = await Promise.all([
    sql`select v.id, v.code, v.name, v.basis, v.min_value, v.max_value, v.discount_pct,
               v.is_active, to_char(v.valid_from,'YYYY-MM-DD') as valid_from,
               to_char(v.valid_to,'YYYY-MM-DD') as valid_to,
               (select u.code from uom u where u.id = i.base_uom_id) as base,
               i.name as item_name, g.name as group_name, v.item_id
          from volume_discount v
          left join item i on i.id = v.item_id
          left join item_group g on g.id = v.item_group_id
         where v.company_id = ${company.id}
         order by v.basis, v.min_value`,
    // Sold things only: fixed-asset, office and expense groups are never sold (0267).
    sql`select id, code, name, (select u.code from uom u where u.id = i.base_uom_id) as base from item i where company_id = ${company.id} and is_active
         and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only) order by code`,
    sql`select id, name from item_group where company_id = ${company.id} and is_active and not purchase_only order by code`,
  ]);

  // A band on one product is typed and shown in its own units: "10 CTN", kept as 240 pieces.
  const packs = await sql`select x.item_id, x.uom_id as id, u.code, x.factor::float as factor from item_uom x join uom u on u.id = x.uom_id
     join item i on i.id = x.item_id where i.company_id = ${company.id} order by x.factor desc`;
  const packsOf = (id: string) => packs.filter((x) => x.item_id === id) as unknown as { id: string; code: string; factor: number }[];
  const count = (b: any, v: string | null) => (v === null ? t("andAbove") : !b.item_id ? `${Number(v).toLocaleString("en-US")} ${t("baseUnits")}`
    : unitParts(Number(v), packsOf(b.item_id)).map((x) => `${x.qty.toLocaleString("en-US")} ${x.pack?.code ?? b.base}`).join(" · ") || "0");

  const qtyBands = (bands as any[]).filter((b) => b.basis === "QUANTITY");
  const invBands = (bands as any[]).filter((b) => b.basis === "INVOICE_TOTAL");

  const table = (rows: any[], unit: (b: any, v: string | null) => string) => (
    <div className="tablewrap">
      <table className="pl-table">
        <thead>
          <tr>
            <th>{t("colCode")}</th><th>{t("colName")}</th><th>{t("colAppliesTo")}</th>
            <th className="r">{t("colFrom")}</th><th className="r">{t("colTo")}</th>
            <th className="r">{t("colDiscount")}</th><th>{t("colStatus")}</th><th />
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <VolumeDiscountRow
              key={b.id} band={b} fromLabel={unit(b, b.min_value)} toLabel={unit(b, b.max_value)}
              deactivateAction={deactivateVolumeDiscount}
              activateAction={activateVolumeDiscount}
            />
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint>
          {t.rich("help", { b: (c) => <strong>{c}</strong> })}
        </HelpHint>
      </div>

      <VolumeDiscountForm action={createVolumeDiscount} items={items.map((i) => ({ ...i, packs: packsOf(i.id as string) })) as never} groups={groups as never} />

      <section className="pl-main bal2" style={{ marginTop: 14 }}>
          <div className="pl-head">
            <h2>{t("byQty")}</h2>
            <span className="page-sub">{t("byQtySub")}</span>
          </div>
          {qtyBands.length === 0
            ? <div className="empty">{t("noQtyBands")}</div>
            : table(qtyBands, count)}
      </section>

      <section className="pl-main bal2" style={{ marginTop: 14 }}>
          <div className="pl-head">
            <h2>{t("byInvoice")}</h2>
            <span className="page-sub">{t("byInvoiceSub")}</span>
          </div>
          {invBands.length === 0
            ? <div className="empty">{t("noInvBands")}</div>
            : table(invBands, (_, v) => (v === null ? t("andAbove") : money(v)))}
      </section>
    </>
  );
}
