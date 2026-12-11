import { sql } from "./db";

/**
 * Master-data checks the assistant reads (setup_check lookup, 2026-12-11):
 * fixed rules over products, categories and fixed assets, each with what is
 * wrong and how to fix it. The rules find the problems; the model only
 * explains them, so it cannot invent one. Each rule came from a real
 * mistake on the demo shop (phones without IMEI tracking, an IMEI typed as a
 * product code, the shop's counter set up as a product for sale, ...).
 */
export type SetupProblem = {
  check: string; what_is_wrong: string; how_to_fix: string;
  /** how_to sections that explain the fix, when the manual covers it. */
  manual?: string[];
  count: number; examples: { code: string; name: string }[];
};

const SHOW = 8;

export async function setupCheck(co: string, opts: { products: boolean; assets: boolean; locs: string[] | null }) {
  const out: SetupProblem[] = [];
  const add = (p: Omit<SetupProblem, "count" | "examples">, rows: { code: string; name: string; n: number }[]) => {
    if (rows.length) out.push({ ...p, count: rows[0].n, examples: rows.map(({ code, name }) => ({ code, name })) });
  };

  if (opts.products) {
    // Each category with what it inherits from the ones above it.
    const items = (where: ReturnType<typeof sql>) => sql<{ code: string; name: string; n: number }[]>`
      with recursive up as (
        select id as gid, id as aid, parent_id from item_group where company_id = ${co}
        union all
        select up.gid, p.id, p.parent_id from up join item_group p on p.id = up.parent_id
      ), g as (
        select up.gid,
               bool_or(a.identity in ('IMEI', 'SERIAL')) as tracked_cat,
               bool_or(a.purchase_only) as own_use,
               string_agg(a.name, ' / ') as names
          from up join item_group a on a.id = up.aid group by up.gid
      )
      select i.code, i.name, (count(*) over ())::int as n
        from item i join g on g.gid = i.item_group_id
       where i.company_id = ${co} and i.is_active and ${where}
       order by i.code limit ${SHOW}`;

    add({
      check: "phone_not_tracked",
      what_is_wrong: "Phones or tablets (an IMEI or serial category, or a name like '(8+256)') whose tracking is None, so their purchases and sales record no IMEI.",
      how_to_fix: "Open each product and set Tracking to IMEI (phones, tablets) or Serial (laptops, watches, AirPods). Accessories stay None.",
      manual: ["r1"],
    }, await items(sql`i.identity = 'NONE' and not coalesce(g.own_use, false)
                        and (i.name ~* '\\(\\s*\\d+\\s*\\+\\s*\\d+\\s*\\)'
                             -- An accessory may sit in a phone category with tracking None on purpose.
                             or (g.tracked_cat and i.name !~* '(case|cover|charger|cable|adapt|film|protector|glass|strap|band|pencil|keyboard|mouse|earphone|headphone|power ?bank|holder|stand|sim|part)'))`));

    add({
      check: "imei_as_code",
      what_is_wrong: "A product whose code or barcode is 15 digits: that is one phone's IMEI, not a product code or a box barcode.",
      how_to_fix: "Give the product a model code (e.g. OPPO-A6) and put the box barcode (12-13 digits) in Barcode. Each phone's IMEI is entered on the purchase, one per unit.",
      manual: ["r1"],
    }, await items(sql`(i.code ~ '^\\d{15}$' or coalesce(i.barcode, '') ~ '^\\d{15}$')`));

    add({
      check: "own_use_item_for_sale",
      what_is_wrong: "Something the shop uses itself (furniture, counter, equipment) set up as a product for sale: it is in a for-sale category or has the same name as a fixed asset, so it can show at the till.",
      how_to_fix: "If nothing was bought or sold with it, delete the product (or mark it inactive) and its category. Buy such things with the Fixed asset purchases (FXA) or Office & expenses (OFC) items, then register fixed assets from the purchase.",
      manual: ["s16", "s15"],
    }, await items(sql`not coalesce(g.own_use, false) and (
                         g.names ~* '(fix|asset|furniture|office|equipment)'
                         or exists (select 1 from fixed_asset f where f.company_id = ${co} and f.status <> 'DISPOSED'
                                     and lower(btrim(f.name)) = lower(btrim(i.name))))`));

    add({
      check: "junk_name",
      what_is_wrong: "A product whose name has no letters or digits (e.g. '.....'): usually a test entry.",
      how_to_fix: "Delete it if it was never used, or give it its real name.",
    }, await items(sql`(btrim(i.name) !~ '[A-Za-z0-9\\u1000-\\u109F]')`));

    add({
      check: "no_selling_price",
      what_is_wrong: "Products for sale with no price at any price level, so the till cannot sell them at a set price.",
      how_to_fix: "Add a price in Price levels (Products > Prices).",
      manual: ["s3"],
    }, await items(sql`not coalesce(g.own_use, false) and i.is_stocked
                        and not exists (select 1 from item c where c.parent_item_id = i.id)
                        and not exists (select 1 from item_price p where p.item_id = i.id)`));

    // A not-for-sale category must post somewhere: its own account or one above it.
    const cats = await sql<{ code: string; name: string; n: number }[]>`
      with recursive up as (
        select id as gid, id as aid, parent_id from item_group where company_id = ${co} and purchase_only
        union all
        select up.gid, p.id, p.parent_id from up join item_group p on p.id = up.parent_id
      )
      select g.code, g.name, (count(*) over ())::int as n
        from item_group g
       where g.id in (select gid from up group by gid
                       having not bool_or(exists (select 1 from account_determination d
                                                   where d.item_group_id = up.aid and d.role = 'COGS')))
         and exists (select 1 from item i where i.item_group_id = g.id and i.is_active)
       order by g.code limit ${SHOW}`;
    add({
      check: "own_use_category_without_account",
      what_is_wrong: "A not-for-sale category with no account for its purchases, so buying its items cannot post.",
      how_to_fix: "Products > Categories: open the category and choose the account under 'Purchases post to' (an expense account, or a fixed-asset account).",
    }, cats);
  }

  if (opts.assets) {
    const assets = (where: ReturnType<typeof sql>) => sql<{ code: string; name: string; n: number }[]>`
      select f.code, f.name, (count(*) over ())::int as n
        from fixed_asset f
       where f.company_id = ${co} and f.status in ('ACTIVE', 'DRAFT')
         and (${opts.locs}::uuid[] is null or f.branch_id = any(${opts.locs}::uuid[]))
         and ${where}
       order by f.code limit ${SHOW}`;

    add({
      check: "asset_life_too_short",
      what_is_wrong: "Fixed assets with a useful life under 12 months. Life is in months: 10 means ten months, not ten years, so the asset is written off within the year.",
      how_to_fix: "Open the asset and set Useful life in months (5 years = 60, 10 years = 120), before any depreciation is posted for it.",
      manual: ["s16"],
    }, await assets(sql`f.useful_life_months < 12`));

    add({
      check: "asset_not_in_books",
      what_is_wrong: "Fixed assets in the register with no purchase or opening entry linked: the register shows them, but the balance sheet does not.",
      // No manual section: the manual's "register a fixed asset" makes a new asset, a second copy of these.
      how_to_fix: "The asset is already registered, so do NOT register it again from 'Bought, not registered yet' (that makes a second copy). Instead: if its purchase was posted in the system, open Fixed Assets > Journal reconciliation, pick that purchase line and link it to this asset. If the shop owned it before using the system, post one opening journal to the asset account and link that line the same way. If it was only a test, delete the asset.",
    }, await assets(sql`f.parent_asset_id is null
                         and not exists (select 1 from fa_journal_link k where k.asset_id = f.id and k.kind = 'ACQUISITION')`));
  }

  return {
    checked: [
      ...(opts.products ? ["phone_not_tracked", "imei_as_code", "own_use_item_for_sale", "junk_name", "no_selling_price", "own_use_category_without_account"] : []),
      ...(opts.assets ? ["asset_life_too_short", "asset_not_in_books"] : []),
    ],
    problems: out,
  };
}
