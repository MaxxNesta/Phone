"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { can, requirePermission } from "./auth";
import { allowedLocations, assertMyBranch } from "./branch-scope";
import { isUuid } from "./input";
import { unitPacksOn } from "./features";
import { getCompany } from "./queries";
import { byShelf, packsOfItems, shelfEvents } from "./item-packs";
import { canPack, shelfUnits, unitsText, type PackSize } from "./pack-split";

export type Shelf = { locationId: string; name: string; units: Record<string, number> };

/** Where this item stands and in which units, at the places this person may work. `names`, `prices` and `barcodes` are by unit code. */
export async function unitShelves(itemId: string): Promise<{ base: string; packs: PackSize[]; names: Record<string, string>; prices: Record<string, number>;
  barcodes: Record<string, string>; canEditItem: boolean; shelves: Shelf[] }> {
  const u = await requirePermission("inventory.view");
  const [item] = isUuid(itemId) ? await sql`
    select i.id, i.barcode, bu.name as unit_name, (select ip.price::float from item_price ip join price_level pl on pl.id = ip.price_level_id and pl.branch_id is null
                   where ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.valid_from <= fn_shop_today()
                   order by pl.sort_order, pl.code, ip.valid_from desc limit 1) as price
      from item i left join uom bu on bu.id = i.base_uom_id where i.id = ${itemId} and i.company_id = ${u.companyId}` : [];
  if (!item) throw new Error("That product no longer exists.");
  const { base, packs } = (await packsOfItems([itemId])).get(itemId)!;
  const mine = await allowedLocations(u);
  const at = byShelf(await shelfEvents([itemId]));
  // The sale price of each unit: a pack's own, or its pieces at the piece price.
  const own = await sql`select u.code, u.name, x.barcode, x.sale_price::float as price from item_uom x join uom u on u.id = x.uom_id where x.item_id = ${itemId}`;
  const prices: Record<string, number> = { [base]: item.price ?? 0 };
  for (const p of packs) prices[p.code] = own.find((x) => x.code === p.code)?.price ?? (item.price ?? 0) * p.factor;
  const names = Object.fromEntries([[base, (item.unit_name as string) || base], ...own.map((x) => [x.code, x.name || x.code])]);
  const barcodes = Object.fromEntries([[base, item.barcode], ...own.map((x) => [x.code, x.barcode])].filter(([, b]) => b));
  const places = await sql`select id, name from location where company_id = ${u.companyId} order by name`;
  return {
    base, packs, names, prices, barcodes, canEditItem: can(u, "items.manage"),
    shelves: places.filter((p) => !mine || mine.has(p.id as string)).map((p) => ({
      locationId: p.id as string, name: p.name as string, units: shelfUnits(at.get(`${itemId} ${p.id}`) ?? [], packs, base),
    })).filter((s) => Object.values(s.units).some((n) => n > 0)),
  };
}

/**
 * Opens packs into a smaller unit, or makes packs from what is smaller. The
 * pieces, their cost and their batches stay as they are: nothing posts. Saved
 * only while the shelf is still the one the preview was drawn from.
 */
export async function convertUnitsAction(input: {
  id: string; itemId: string; locationId: string; kind: "OPEN" | "PACK"; unit: string; into: string | null; qty: number; before: string;
}): Promise<{ ok?: string; error?: string }> {
  const u = await requirePermission("inventory.manage");
  try {
    const { id, itemId, locationId, kind, qty } = input;
    if (![id, itemId, locationId].every(isUuid) || (kind !== "OPEN" && kind !== "PACK")) return { error: "Close this and open it again." };
    if (!unitPacksOn(await getCompany())) return { error: "Packs are not set up for this shop. Ask your provider." };
    if (!Number.isInteger(qty) || qty < 1) return { error: "Type how many, as a whole number." };
    const [here] = await sql`
      select 1 from item i join location l on l.company_id = i.company_id
       where i.id = ${itemId} and l.id = ${locationId} and i.company_id = ${u.companyId}`;
    if (!here) return { error: "That product or warehouse no longer exists." };
    await assertMyBranch(locationId);
    const { base, packs } = (await packsOfItems([itemId])).get(itemId)!;
    const pack = packs.find((p) => p.code === input.unit);
    const into = kind === "PACK" ? null : input.into === base ? { code: base, factor: 1 } : packs.find((p) => p.code === input.into);
    if (!pack || (into && into.factor >= pack.factor) || into === undefined) return { error: "This product's units have changed. Close this and open it again." };

    const done = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`units ${itemId} ${locationId}`}, 0))`;
      // The same press sent twice.
      if ((await tx`select 1 from unit_conversion where id = ${id} and company_id = ${u.companyId}`).length) return null;
      const now = shelfUnits(byShelf(await shelfEvents([itemId], tx)).get(`${itemId} ${locationId}`) ?? [], packs, base);
      if (unitsText(now, packs, base) !== input.before) {
        return `The shelf has changed since you opened this: it now holds ${unitsText(now, packs, base)}. Check the new before and after, then save.`;
      }
      const most = kind === "OPEN" ? now[pack.code] ?? 0 : canPack(now, pack.factor, packs, base);
      if (qty > most) return kind === "OPEN" ? `There are only ${most} ${pack.code} here to open.` : `What is loose here makes only ${most} ${pack.code}.`;
      await tx`
        insert into unit_conversion (id, company_id, item_id, location_id, kind, unit_id, factor, into_unit_id, into_factor, qty, created_by)
        select ${id}, ${u.companyId}, ${itemId}, ${locationId}, ${kind}, f.id, ${pack.factor}, t.id, ${into?.factor ?? null}, ${qty},
               (select id from app_user where id::text = ${u.id})
          from uom f left join uom t on t.company_id = f.company_id and t.code = ${into?.code ?? null}
         where f.company_id = ${u.companyId} and f.code = ${pack.code}`;
      return null;
    });
    revalidatePath("/items/stock");
    revalidatePath("/inventory");
    revalidatePath("/inventory/open-pack");
    return done ? { error: done } : { ok: "saved" };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
