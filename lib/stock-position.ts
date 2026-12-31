import { bandShares } from "@/lib/expiry-bands";
import { planIncludes } from "@/lib/plans";
import { seenRows, seenLocations } from "@/lib/branch-scope";
import {
  getItems, getBrandsInUse, getReservedQty, getIncomingQty, getReorderPoints, getLocations,
  getStockByLocation, getConsignedStockOnHand, getStockBatches, getExpiryBands, getVariantStock, getCompany,
} from "@/lib/queries";
import { type StockRowItem } from "@/components/stock-row";
import { asVariant } from "@/components/variant-tags";
import { variantPhotos } from "@/lib/variants";
import { type VariantStockRow } from "@/components/variant-stock";
import { loadPlan, lowStockFromPlan } from "@/lib/replenish-data";
import { type ReorderPoint } from "@/components/reorder-point-row";
import { waysBetween } from "@/lib/transfers";
import { inBaskets } from "@/lib/gift-baskets";

export type StockItemRow = {
  id: string; code: string; name: string; name_my: string | null; short_name: string | null;
  item_group_id: string; group_name: string; parent_group_name: string | null;
  brand_name: string | null; barcode: string | null;
  uom_code: string; qty_on_hand: string; value_on_hand: string; is_stocked: boolean;
  tracks_batch: boolean; tracks_expiry: boolean; tracks_serial: boolean; identity: string;
  last_purchase_price: string | null;
  sale_price: string | null;
  last_purchase_document_id: string | null;
  last_purchase_doc_no: string | null;
  last_purchase_date: string | null;
  variant: unknown;
  variant_count: number;
  parent_item_id: string | null;
  photo_version: string | null;
};
type Row = StockItemRow;
type Company = NonNullable<Awaited<ReturnType<typeof getCompany>>>;

/**
 * The Stock position page's figures, searched, filtered and sorted as its URL
 * asks: read once here so the page and its CSV export (./export) can never
 * disagree. Moved unchanged from app/items/stock/page.tsx (2026-12-20).
 */
export async function loadStockPosition(company: Company, sp: Record<string, string | undefined>, seeCost: boolean) {
  const { location, zeros, view } = sp;
  const showZeros = zeros === "1";
  const alerts = planIncludes(company.plan, "low_stock_alerts");

  // A branch-limited reader: every figure from their own warehouses, "all" included.
  const mine = await seenLocations();
  const [items, reserved, incoming, lowPlan, reorderPoints, locations, stockByLocation, consigned,
         batches, expiryBands, variantStock, ways, basketed] = await Promise.all([
    getItems(company.id) as unknown as Promise<Row[]>,
    getReservedQty(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as Promise<Array<{ item_id: string; location_id: string; reserved_qty: string }>>,
    getIncomingQty(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as Promise<Array<{ item_id: string; location_id: string; incoming_qty: string }>>,
    // Below the calculated reorder point (lib/replenish-data): the same plan
    // Replenishment and the dashboard read, for the warehouse in view.
    alerts ? loadPlan(company.id, { windowDays: 30, coverDays: 30, fallbackLeadDays: company.default_lead_time_days,
                                    location: location && location !== "all" ? location : null })
      : Promise.resolve({ rows: [] } as unknown as Awaited<ReturnType<typeof loadPlan>>),
    (alerts ? getReorderPoints(company.id) : Promise.resolve([])) as unknown as Promise<Array<{
      id: string; item_id: string; location_id: string; min_qty: string;
      item_code: string; item_name: string; location_code: string;
    }>>,
    getLocations(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[], "id")) as unknown as Promise<Array<{ id: string; code: string; name: string; is_stock_location: boolean }>>,
    getStockByLocation(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as Promise<Array<{
      item_id: string; location_id: string; qty_on_hand: string; value_on_hand: string;
    }>>,
    getConsignedStockOnHand(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as Promise<Array<{
      item_id: string; location_id: string; on_hand: string; consignor_name: string;
    }>>,
    // Only the items that keep lots return anything here, so this costs
    // nothing on a catalogue that tracks none.
    getStockBatches(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as Promise<Array<{
      item_id: string; location_id: string; location_code: string;
      batch_no: string | null; expiry_date: string | null;
      days_left: number | null; qty: string;
    }>>,
    getExpiryBands(company.id, mine) as unknown as Promise<Array<{
      band: string; batches: number; qty: string; value: string;
    }>>,
    getVariantStock(company.id, null, mine) as unknown as Promise<VariantStockRow[]>,
    waysBetween(company.id),
    inBaskets(company.id).then((r) => seenRows(r as unknown as Record<string, unknown>[])) as unknown as ReturnType<typeof inBaskets>,
  ]);

  /**
   * The picture each line shows.
   *
   * For a variant that is its colour's photograph, whichever size it was
   * uploaded against — resolved once here from the same rule the folded
   * view uses, so a row and its group can never show different shirts.
   * For an ordinary item it is simply its own.
   */
  const photos = variantPhotos(variantStock);
  const variantSrc = new Map(variantStock.map((v) => [v.id, photos.srcFor(v)]));
  const photoSrcOf = (i: Row): string | null => {
    const own = variantSrc.get(i.id) ??
      (i.photo_version ? `/items/${i.id}/photo?v=${i.photo_version}` : null);
    if (own) return own;
    // A product has no picture of its own — it is a name for a group. Its
    // line borrows the first of its variants that has one, so the row shows
    // a garment rather than an empty frame.
    for (const k of childrenOf.get(i.id) ?? []) {
      const kid = variantSrc.get(k.id);
      if (kid) return kid;
    }
    return null;
  };

  /**
   * Which of the three ways of reading the same stock is on screen.
   *
   * Offered only once something has variants: a catalogue of tins has
   * nothing to fold and nothing to lay out as a grid, and two tabs that
   * both say "nothing here" are worse than no tabs at all.
   */
  const hasVariants = variantStock.length > 0;
  // Grouped and Matrix: Standard and Advanced (owner, 2026-12-04). Essential
  // gets the list whatever ?view= asks for.
  const views = planIncludes(company.plan, "stock_views");
  const mode = hasVariants && views && (view === "grouped" || view === "matrix") ? view : "list";

  const reorderableLocations = locations.filter((l) => l.is_stock_location);
  const lowWhere = location && location !== "all"
    ? reorderableLocations.find((l) => l.id === location) ?? { id: "all", code: "All" }
    : reorderableLocations.length === 1 ? reorderableLocations[0] : { id: "all", code: "All" };
  const lowStock = lowStockFromPlan(lowPlan.rows, lowWhere);

  // Every product's reorder point, from the same plan as the Low stock list:
  // calculated, or set by hand (a floor, or Min–max). Hand-set rows carry
  // their item_reorder id so they can be edited and removed.
  const setOf = new Map(reorderPoints
    .filter((p) => lowWhere.id === "all" || p.location_id === lowWhere.id)
    .map((p) => [p.item_id, p.id]));
  const points: ReorderPoint[] = lowPlan.rows
    .filter((r) => r.rop > 0 || setOf.has(r.id) || r.method === "MANUAL")
    .map((r) => ({
      id: setOf.get(r.id) ?? null, item_id: r.id,
      // Editing needs one warehouse; with several in view and none chosen it waits for a choice.
      location_id: lowWhere.id === "all" ? null : lowWhere.id,
      item_code: r.code, item_name: r.name, location_code: lowWhere.code,
      rop: r.rop, min: r.min, max: r.method === "MINMAX" ? r.max : null,
      source: r.method === "MANUAL" ? "manual" as const : r.method === "MINMAX" ? "minmax" as const
        : r.min !== null && r.min >= r.rop ? "floor" as const : "calc" as const,
    }))
    .sort((a, b) => Number(!!b.id) - Number(!!a.id) || a.item_code.localeCompare(b.item_code));
  const setByHand = points.filter((p) => p.id).length;

  const selectedLocationId = location && reorderableLocations.some((l) => l.id === location) ? location : "all";
  const allLocations = selectedLocationId === "all";

  /*
   * Each list indexed once by item, then by warehouse, so a row is a lookup
   * rather than a scan of every row of every list — a catalogue of 2,000
   * variants against 6,000 stock rows was twelve million comparisons a load.
   */
  const index = <R extends { item_id: string; location_id: string }>(rows: R[], val: (r: R) => number) => {
    const m = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const per = m.get(r.item_id) ?? new Map<string, number>();
      per.set(r.location_id, (per.get(r.location_id) ?? 0) + val(r));
      m.set(r.item_id, per);
    }
    return m;
  };
  const qtyAt = index(stockByLocation, (r) => Number(r.qty_on_hand));
  const valueAt = index(stockByLocation, (r) => Number(r.value_on_hand));
  const reservedAt = index(reserved, (r) => Number(r.reserved_qty));
  const incomingAt = index(incoming, (r) => Number(r.incoming_qty));
  const basketedAt = index(basketed, (r) => r.qty);
  // Company-wide: the sum over every warehouse. One warehouse: that one, or 0.
  const pick = (m: Map<string, Map<string, number>>, itemId: string) => {
    const per = m.get(itemId);
    if (!per) return 0;
    if (!allLocations) return per.get(selectedLocationId) ?? 0;
    let s = 0; for (const v of per.values()) s += v; return s;
  };
  const onHandOf = (itemId: string, companyWide: number) => allLocations && !mine ? companyWide : pick(qtyAt, itemId);
  const valueOf = (itemId: string, companyWide: number) => allLocations && !mine ? companyWide : pick(valueAt, itemId);
  const reservedOf = (itemId: string) => pick(reservedAt, itemId);
  // Defective units in a warehouse's quarantine bin (0218): still stock,
  // never for sale. All warehouses: inside on hand, so out of available.
  // One warehouse: its bin is a location of its own, counted beside it.
  const binParent = new Map((locations as unknown as { id: string; parent_id: string | null; is_quarantine: boolean }[])
    .filter((l) => l.is_quarantine).map((l) => [l.id, l.parent_id]));
  const quarantineAt = index(stockByLocation.filter((r) => binParent.has(r.location_id)), (r) => Number(r.qty_on_hand));
  const quarantineOf = (itemId: string) => {
    const per = quarantineAt.get(itemId);
    if (!per) return 0;
    let q = 0;
    for (const [bin, n] of per) if (allLocations || binParent.get(bin) === selectedLocationId) q += n;
    return q;
  };
  /*
   * On the way between warehouses (0300). It left the sending shelf and is not
   * on the receiving one, so for one warehouse it stands beside on hand. All
   * warehouses count the bins themselves: inside on hand, never for sale, as
   * is a customer's parcel no invoice holds back.
   */
  const inScope = (loc: string) => (allLocations ? !mine || mine.includes(loc) : loc === selectedLocationId);
  const wayOf = (counts: (w: (typeof ways)[number]) => boolean) => {
    const m = new Map<string, number>();
    for (const w of ways) if (counts(w)) m.set(w.item_id, (m.get(w.item_id) ?? 0) + w.qty);
    return m;
  };
  // Between two warehouses both in view it is one figure, sent: coming in is only what enters from outside.
  const goingOut = wayOf((w) => inScope(w.from_id)), landing = wayOf((w) => inScope(w.to_id)), comingIn = wayOf((w) => inScope(w.to_id) && !inScope(w.from_id));
  const bins = new Set((locations as unknown as { id: string; is_transit: boolean }[]).filter((l) => l.is_transit).map((l) => l.id));
  const transitOf = (itemId: string) => {
    let q = 0;
    for (const [loc, n] of qtyAt.get(itemId) ?? []) if (bins.has(loc) && (allLocations || loc === selectedLocationId)) q += Math.max(0, n - (reservedAt.get(itemId)?.get(loc) ?? 0));
    return q;
  };
  const incomingOf = (itemId: string) => pick(incomingAt, itemId);
  // Every consigned row visible under the current location choice. The KPI
  // counts these rather than the whole company's, or picking a warehouse
  // would leave the tile reading the same number for every warehouse.
  const consignedHere = allLocations
    ? consigned
    : consigned.filter((r) => r.location_id === selectedLocationId);
  const consignedAt = index(consignedHere, (r) => Number(r.on_hand));
  const consignedOf = (itemId: string) => pick(consignedAt, itemId);
  const consignorsByItem = new Map<string, Set<string>>();
  for (const r of consignedHere) consignorsByItem.set(r.item_id, (consignorsByItem.get(r.item_id) ?? new Set()).add(r.consignor_name));
  const batchesByItem = new Map<string, typeof batches>();
  for (const b of batches) batchesByItem.set(b.item_id, [...(batchesByItem.get(b.item_id) ?? []), b]);
  const locationById = new Map(locations.map((l) => [l.id, l]));

  // A product with variants is a name for a group and cannot hold stock —
  // fn_document_line_not_parent refuses it on any document line — so the
  // line is each variant on its own, named by its product.
  const childrenOf = new Map<string, Row[]>();
  for (const i of items) {
    if (!i.parent_item_id) continue;
    const list = childrenOf.get(i.parent_item_id) ?? [];
    list.push(i);
    childrenOf.set(i.parent_item_id, list);
  }
  const byId = new Map(items.map((i) => [i.id, i]));

  /** What gets a line: anything that can sit on a shelf. */
  const sellable = items.filter((i) => i.is_stocked && i.variant_count === 0);
  const lowIds = new Set(lowStock.map((r) => r.item_id));

  const stocked = sellable.map((i) => {
    const onHand = onHandOf(i.id, Number(i.qty_on_hand));
    const valueOnHand = seeCost ? valueOf(i.id, Number(i.value_on_hand)) : 0;
    const reservedQty = reservedOf(i.id);
    const incomingQty = incomingOf(i.id);
    const consignedQty = consignedOf(i.id);
    const quarantineQty = quarantineOf(i.id);
    const available = onHand - reservedQty - (allLocations ? quarantineQty : 0) - transitOf(i.id);
    const wayIn = comingIn.get(i.id) ?? 0, wayOut = goingOut.get(i.id) ?? 0;
    return { ...i, onHand, valueOnHand, reservedQty, incomingQty, consignedQty, available, quarantineQty,
             quarantineInOnHand: allLocations, wayIn, wayOut, inBaskets: pick(basketedAt, i.id),
             projected: available + incomingQty + (landing.get(i.id) ?? 0),
             model: (i.parent_item_id && byId.get(i.parent_item_id)?.name) || i.name,
             status: (onHand <= 0 ? "OUT" : lowIds.has(i.id) ? "LOW" : "IN") as StockRowItem["status"] };
  });
  // Held, reserved, on its way, in a gift basket or on consignment is a position; none of them
  // is the catalogue restated, which is a screen of its own.
  const visible = showZeros
    ? stocked
    : stocked.filter((i) =>
        i.onHand !== 0 || i.reservedQty !== 0 || i.incomingQty !== 0 || i.consignedQty !== 0
        || i.wayIn !== 0 || i.wayOut !== 0 || i.inBaskets !== 0);

  const totalValue = visible.reduce((s, i) => s + i.valueOnHand, 0);
  const totalOnHand = visible.reduce((s, i) => s + i.onHand, 0);

  const consignorsOf = (itemId: string) => Array.from(consignorsByItem.get(itemId) ?? []);

  /**
   * Where an item actually sits — owned or consigned — and only the chosen
   * warehouse when one is picked.
   */
  const warehousesOf = (itemId: string) => {
    const here = (locId: string) => allLocations || locId === selectedLocationId;
    const owned = qtyAt.get(itemId), held = consignedAt.get(itemId), res = reservedAt.get(itemId);
    const ids = new Set<string>();
    for (const [loc, q] of owned ?? []) if (here(loc) && q !== 0) ids.add(loc);
    for (const [loc, q] of held ?? []) if (here(loc) && q !== 0) ids.add(loc);
    return [...ids]
      .map((locationId) => {
        const loc = locationById.get(locationId);
        return {
          locationId, code: loc?.code ?? "—", name: loc?.name ?? "",
          onHand: owned?.get(locationId) ?? 0,
          consigned: held?.get(locationId) ?? 0,
          reserved: res?.get(locationId) ?? 0,
          sellable: !bins.has(locationId) && !binParent.has(locationId),
        };
      })
      .sort((a, b) => a.code.localeCompare(b.code));
  };

  /** The first date anything of this item on hand here expires, how much of it, and how many more dates follow. */
  const batchesHere = (itemId: string) => (batchesByItem.get(itemId) ?? [])
    .filter((b) => allLocations || b.location_id === selectedLocationId)
    .map((b) => ({ days: b.days_left === null ? null : Number(b.days_left), qty: Number(b.qty) }));
  const shelfLife = (itemId: string, onHand: number) => bandShares(batchesHere(itemId), onHand);
  const nearestExpiry = (itemId: string): number | null => {
    const days = batchesHere(itemId).filter((b) => b.days !== null && b.qty > 0).map((b) => b.days as number);
    return days.length ? Math.min(...days) : null;
  };
  const expiryBand = (itemId: string) => {
    const days = nearestExpiry(itemId);
    return days === null ? "" : days <= 30 ? "SOON" : days <= 90 ? "D90" : "OVER";
  };
  const anyExpiry = stocked.some((i) => nearestExpiry(i.id) !== null);
  const expiringSoon = stocked.filter((i) => expiryBand(i.id) === "SOON").length;

  const anyConsigned = stocked.some((i) => i.consignedQty > 0);
  const multiBrand = (await getBrandsInUse(company.id)).length > 1;

  /*
   * Searched, filtered, sorted and cut to one page here, so the browser gets
   * the page it shows and not the catalogue: 1,849 rows with their detail was
   * 3.2 MB a load. The table's controls write q, f_<key>, sort, dir, page and
   * size to the URL and this reads them back.
   */
  const lite = visible.map((i) => {
    const consignors = consignorsOf(i.id);
    const variant = asVariant(i.variant);
    return {
      i, consignors, variant,
      searchText: [i.code, i.name, i.model, i.name_my, i.short_name, i.group_name, i.parent_group_name, i.barcode, i.brand_name,
                   ...(variant ?? []).flatMap((v) => [v.a, v.o]), ...consignors].filter(Boolean).join(" ").toLowerCase(),
      facet: {
        status: i.status,
        category: i.parent_group_name ?? i.group_name,
        ownership: consignors.length > 0 ? "consigned" : "owned",
        brand: i.brand_name ?? "",
        expiry: expiryBand(i.id),
        way: i.wayIn || i.wayOut ? "WAY" : "",
      } as Record<string, string>,
      sort: {
        name: `${i.model} ${(variant ?? []).map((v) => v.o).join(" ")}`,
        code: i.code,
        onHand: i.onHand, consignedQty: i.consignedQty, reservedQty: i.reservedQty, available: i.available,
        avg_cost: i.onHand > 0 ? i.valueOnHand / i.onHand : 0,
        value_on_hand: i.valueOnHand,
        expiry: nearestExpiry(i.id) ?? 1e9,
        status: i.status === "OUT" ? 0 : i.status === "LOW" ? 1 : 2,
      } as Record<string, string | number>,
    };
  });
  const needle = (sp.q ?? "").trim().toLowerCase();
  const chosen = Object.fromEntries(Object.entries(sp)
    .filter(([k, v]) => k.startsWith("f_") && v).map(([k, v]) => [k.slice(2), v as string]));
  const matched = lite.filter((r) => (!needle || r.searchText.includes(needle))
    && Object.entries(chosen).every(([k, v]) => r.facet[k] === v));
  const sortKey = sp.sort && sp.sort in (lite[0]?.sort ?? { name: 1 }) ? sp.sort : "name";
  const sortDir: "asc" | "desc" = sp.sort ? (sp.dir === "desc" ? "desc" : "asc") : "asc";
  matched.sort((a, b) => {
    const x = a.sort[sortKey] ?? "", y = b.sort[sortKey] ?? "";
    const k = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sortDir === "asc" ? k : -k;
  });
  // The whole company sees one figure: every parcel leaves one branch and enters another.
  const wholeCompany = allLocations && !mine;
  // Worth a figure, even a zero, once goods can go to another warehouse.
  const showWay = !!mine || (reorderableLocations as unknown as { is_transit: boolean; is_quarantine: boolean }[]).filter((l) => !l.is_transit && !l.is_quarantine).length > 1;
  return { wholeCompany, showWay, incoming, reserved, alerts, lowStock, points, setByHand, reorderPoints, reorderableLocations, selectedLocationId, allLocations, visible, totalValue, totalOnHand, warehousesOf, photoSrcOf, batchesByItem, anyConsigned, multiBrand, stocked, matched, chosen, sortKey, sortDir, hasVariants, views, mode, variantStock, expiryBands, shelfLife, anyExpiry, expiringSoon };
}
