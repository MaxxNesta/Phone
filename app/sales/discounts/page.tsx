import { sql } from "@/lib/db";
import { getCompany } from "@/lib/queries";
import { createVolumeDiscount, deactivateVolumeDiscount, activateVolumeDiscount } from "@/lib/actions";
import { VolumeDiscountForm } from "@/components/volume-discount-form";
import { VolumeDiscountRow } from "@/components/volume-discount-row";
import { money } from "@/lib/format";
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
               i.name as item_name, g.name as group_name
          from volume_discount v
          left join item i on i.id = v.item_id
          left join item_group g on g.id = v.item_group_id
         where v.company_id = ${company.id}
         order by v.basis, v.min_value`,
    // Sold things only: fixed-asset, office and expense groups are never sold (0267).
    sql`select id, code, name from item i where company_id = ${company.id} and is_active
         and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only) order by code`,
    sql`select id, name from item_group where company_id = ${company.id} and is_active and not purchase_only order by code`,
  ]);

  const qtyBands = (bands as any[]).filter((b) => b.basis === "QUANTITY");
  const invBands = (bands as any[]).filter((b) => b.basis === "INVOICE_TOTAL");

  const table = (rows: any[], unit: (v: string | null) => string) => (
    <div className="tablewrap">
      <table>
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
              key={b.id} band={b} fromLabel={unit(b.min_value)} toLabel={unit(b.max_value)}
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

      <VolumeDiscountForm action={createVolumeDiscount} items={items as never} groups={groups as never} />

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("byQty")}</h2>
            <span className="page-sub">{t("byQtySub")}</span>
          </div>
          {qtyBands.length === 0
            ? <div className="empty">{t("noQtyBands")}</div>
            : table(qtyBands, (v) => (v === null ? t("andAbove") : String(Number(v))))}
        </div>
      </section>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>{t("byInvoice")}</h2>
            <span className="page-sub">{t("byInvoiceSub")}</span>
          </div>
          {invBands.length === 0
            ? <div className="empty">{t("noInvBands")}</div>
            : table(invBands, (v) => (v === null ? t("andAbove") : money(v)))}
        </div>
      </section>
    </>
  );
}
