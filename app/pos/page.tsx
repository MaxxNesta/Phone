import { onlyMyLocations } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { requirePermission, can, DISCOUNT_CEILING_PCT } from "@/lib/auth";
import { PosTill } from "@/components/pos-till";
import { channelsAt } from "@/lib/payment-channels";
import { getTranslations } from "next-intl/server";
import { offersOn } from "@/lib/offers";
import { reviewTiers } from "@/lib/members";

export async function generateMetadata() {
  return { title: (await getTranslations("pos"))("title") };
}

export default async function PosPage() {
  const user = await requirePermission("pos.sell");
  const co = user.companyId;
  // Tiers move on the 1st of the month: the first page that asks does it (0271).
  await reviewTiers(co);

  const [locations, customers, salesmen, taxCodes, focReasons, volumeDiscounts] = await Promise.all([
    sql`select l.id, l.name, p.name as branch from location l
          left join location p on p.id = l.parent_id
         where l.company_id = ${co} and l.is_stock_location and l.is_active and not l.is_quarantine and not l.is_transit
         -- The shop's main stock first: the one with the most stock on hand.
         order by (select coalesce(sum(qty_on_hand), 0) from v_stock_on_hand v
                    where v.location_id = l.id) desc, l.code`,
    // A card holder shows their tier beside their name (0271).
    sql`select bp.id, bp.name, bp.code,
               case when nullif(trim(bp.member_card_id), '') is not null then coalesce(t.name,
                 (select x.name from member_tier x where x.company_id = bp.company_id and x.is_active order by x.sort_order, x.min_spend limit 1)) end as tier
          from business_partner bp left join member_tier t on t.id = bp.member_tier_id
         where bp.company_id = ${co} and bp.is_customer and bp.is_active and bp.code <> 'WALKIN'
           -- Sold at purchase price (0295): by sales invoice only.
           and not bp.at_cost order by bp.name`,
    sql`select id, name from salesman where company_id = ${co} and is_active order by name`,
    sql`select t.id, t.code, t.name, fn_tax_rate_on(t.id, fn_shop_today())::float as rate
          from tax_code t where t.company_id = ${co} order by t.code`,
    sql`select id, name from foc_reason where company_id = ${co} and applies_to = 'SALE' order by name`,
    // The bands the sale will be priced with, so the till shows the same total.
    sql`select id, code, name, basis, item_id, item_group_id, min_value, max_value, discount_pct
          from volume_discount
         where company_id = ${co} and is_active
           and valid_from <= fn_shop_today() and (valid_to is null or valid_to >= fn_shop_today())`,
  ]);

  const offers = await offersOn(sql, co, (await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d as string);
  const mine = (await onlyMyLocations(locations as unknown as { id: string }[])) as { id: string }[];
  // Each location's branch may pay into its own accounts.
  const channels = Object.fromEntries(await Promise.all(mine.map(async (l) => [l.id, await channelsAt(co, l.id)])));

  return (
    <>
      <PosTill
        cashierId={user.id} cashierName={user.name}
        locations={mine as never}
        channels={channels}
        customers={customers as never}
        salesmen={salesmen as never}
        taxCodes={taxCodes as never}
        focReasons={focReasons as never}
        volumeDiscounts={volumeDiscounts as never}
        offers={offers}
        showCost={can(user, "cost.view")}
        discountCeiling={can(user, "discount.unlimited") ? null : DISCOUNT_CEILING_PCT}
        defaultSalesman={null}
      />
    </>
  );
}
