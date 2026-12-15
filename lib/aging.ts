import { sql } from "./db";

import { AGING_DEFAULTS, PACE_DEFAULTS, bucketOf, paceOf, type AgingRules, type PaceRules, type Pace, type AgingLot } from "./aging-rules";
export * from "./aging-rules";

export async function agingSettings(co: string) {
  const rows = await sql`select item_group_id, thresholds, labels, pace_fast_days, pace_slow_days
                           from inventory_aging_setting where company_id = ${co}`;
  const base = (rows as any[]).find((r) => !r.item_group_id);
  const rules: AgingRules = base
    ? { thresholds: base.thresholds.map(Number), labels: base.labels } : AGING_DEFAULTS;
  const pace: PaceRules = base ? { fastDays: base.pace_fast_days, slowDays: base.pace_slow_days } : PACE_DEFAULTS;
  const byGroup = new Map<string, AgingRules["thresholds"]>(
    (rows as any[]).filter((r) => r.item_group_id).map((r) => [r.item_group_id, r.thresholds.map(Number)]));
  return { rules, pace, byGroup };
}

/**
 * Stock on hand by variant and branch, each unit's age from the day its lot
 * was received, sorted into the shop's four buckets (by its top category's
 * cut-offs when it has its own), with what sold in the last 30 and 90 days.
 */
export async function agingReport(co: string, locs: string[] | null, f: { q?: string; groupId?: string; branchId?: string }) {
  const settings = await agingSettings(co);
  const like = f.q ? `%${f.q.trim()}%` : null;
  const [held, sold] = await Promise.all([
    /*
     * Age runs from the day the goods first came into the shop: moving them
     * does not make them new (owner, 2026-12-03). A transfer lands as a fresh
     * layer dated the transfer, so its age is traced back through the layers
     * that transfer drew from, weighted by what it took from each, as far as
     * the chain goes. A phone keeps the receipt it was first bought on
     * (stock_serial.stock_movement_id), the same date the IMEI page shows,
     * so a sold-and-returned or moved phone keeps its age too. A landed
     * cost bill that arrives later only revalues the layer (or, for a phone
     * sharing one, gives it its own layer at the same received date), so it
     * never resets the age either. A customer
     * return of other goods starts again: nothing records which layer it
     * left from.
     */
    sql`
      with recursive open as (
        select l.lot_id, l.item_id, l.location_id, l.qty_remaining, l.unit_cost
          from v_stock_lot_open l
         where l.company_id = ${co}
           ${locs ? sql`and l.location_id = any(${locs})` : sql``}
      ), link as (
        select li.id as lot_id, c.lot_id as src_id,
               c.qty / nullif(sum(c.qty) over (partition by li.id), 0) as frac
          from stock_lot li
          join stock_movement mi on mi.id = li.stock_movement_id and mi.qty > 0
          join document d on d.id = mi.document_id and d.doc_type = 'STOCK_TRANSFER'
          join stock_movement mo on mo.document_id = mi.document_id and mo.document_line_id = mi.document_line_id and mo.qty < 0
          join stock_lot_consumption c on c.stock_movement_id = mo.id
         where li.company_id = ${co}
      ), walk (root, lot_id, frac, depth) as (
        select lot_id, lot_id, 1::numeric, 0 from open
        union all
        select w.root, k.src_id, w.frac * k.frac, w.depth + 1
          from walk w join link k on k.lot_id = w.lot_id
         where w.depth < 12 and k.frac is not null
      ), traced as (
        select w.root, sum(w.frac * ((now() at time zone 'Asia/Yangon')::date - (sl.received_date at time zone 'Asia/Yangon')::date)) as age
          from walk w join stock_lot sl on sl.id = w.lot_id
         where not exists (select 1 from link k where k.lot_id = w.lot_id and k.frac is not null)
         group by w.root
      ), phone as (
        select s.stock_lot_id as lot_id, max(fn_shop_today() - rd.posting_date) as age,
               (array_agg(rd.id order by rd.posting_date))[1] as doc_id
          from stock_serial s join stock_movement m on m.id = s.stock_movement_id
          join document rd on rd.id = m.document_id
         where s.company_id = ${co} and s.stock_lot_id in (select lot_id from open)
         group by 1
      )
      select o.item_id, coalesce(br.id, loc.id) as branch_id, coalesce(br.name, loc.name) as branch,
             round(coalesce(p.age, t.age, 0))::int as age,
             coalesce(pd.doc_no, d.doc_no) as doc_no, coalesce(pd.id, d.id) as doc_id, coalesce(pd.doc_type, d.doc_type) as doc_type,
             sum(o.qty_remaining)::float as qty, sum(o.qty_remaining * o.unit_cost)::float as value
        from open o
        join stock_lot sl on sl.id = o.lot_id
        left join stock_movement m on m.id = sl.stock_movement_id
        left join document d on d.id = m.document_id
        left join phone p on p.lot_id = o.lot_id
        -- A phone names the receipt it was bought on, not the landed cost
        -- that later gave it a layer of its own: that only changed its value.
        left join document pd on pd.id = p.doc_id
        left join traced t on t.root = o.lot_id
        join location loc on loc.id = o.location_id
        left join location br on br.id = loc.parent_id
       where true
         ${f.branchId ? sql`and coalesce(br.id, loc.id) = ${f.branchId}` : sql``}
       group by 1, 2, 3, 4, 5, 6, 7`,
    sql`
      select sm.item_id, coalesce(br.id, loc.id) as branch_id,
             sum(-sm.qty) filter (where sm.movement_date > fn_shop_today() - 30)::float as sold_30,
             sum(-sm.qty)::float as sold_90
        from stock_movement sm join document d on d.id = sm.document_id
        join location loc on loc.id = sm.location_id left join location br on br.id = loc.parent_id
       where sm.company_id = ${co} and d.status = 'POSTED' and d.reverses_document_id is null and sm.kind is null
         and d.doc_type in ('SALES_INVOICE', 'DELIVERY', 'SALES_RETURN')
         and sm.movement_date > fn_shop_today() - 90
         ${locs ? sql`and sm.location_id = any(${locs})` : sql``}
       group by 1, 2`,
  ]);
  const ids = [...new Set((held as any[]).map((h) => h.item_id))];
  const items = ids.length ? await sql`
    select i.id, i.code, i.name, coalesce(p.name, i.name) as model, b.name as brand,
           coalesce(gp.id, g.id) as top_id, coalesce(gp.name, g.name) as category,
           case when i.photo_updated_at is not null
                  then '/items/' || i.id || '/photo?v=' || to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS')
                when p.photo_updated_at is not null
                  then '/items/' || p.id || '/photo?v=' || to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') end as photo,
           (select string_agg(o.name, ' · ' order by coalesce(iva.sort_order, 0), a.name)
              from item_variant_option ivo join variant_option o on o.id = ivo.option_id
              join variant_attribute a on a.id = o.attribute_id
              left join item_variant_attribute iva on iva.item_id = i.parent_item_id and iva.attribute_id = a.id
             where ivo.item_id = i.id) as variant
      from item i left join item p on p.id = i.parent_item_id
      left join brand b on b.id = coalesce(p.brand_id, i.brand_id)
      join item_group g on g.id = i.item_group_id left join item_group gp on gp.id = g.parent_id
     where i.id = any(${ids})
       and (${like}::text is null or i.name ilike ${like} or i.code ilike ${like} or p.name ilike ${like})
       and (${f.groupId ?? null}::uuid is null or g.id = ${f.groupId ?? null} or g.parent_id = ${f.groupId ?? null})` : [];
  const itemBy = new Map((items as any[]).map((i) => [i.id as string, i]));
  const soldBy = new Map((sold as any[]).map((s) => [`${s.item_id}|${s.branch_id}`, s]));

  type Row = { key: string; id: string; code: string; name: string; model: string; variant: string | null;
    brand: string | null; category: string; photo: string | null; branch: string; units: number; value: number;
    units4: number[]; value4: number[]; ageSum: number; avgAge: number; oldest: number;
    sold30: number; sold90: number; pace: Pace; cover: number | null; thresholds: AgingRules["thresholds"];
    /** What the units came in on, oldest first: one entry per document and age. */
    lots: AgingLot[] };
  const rows = new Map<string, Row>();
  for (const h of held as any[]) {
    const it = itemBy.get(h.item_id);
    if (!it) continue;
    const key = `${h.item_id}|${h.branch_id}`;
    const t = settings.byGroup.get(it.top_id) ?? settings.rules.thresholds;
    let r = rows.get(key);
    if (!r) {
      r = { key, id: it.id, code: it.code, name: it.name, model: it.model, variant: it.variant, brand: it.brand,
            category: it.category, photo: it.photo, branch: h.branch, units: 0, value: 0, units4: [0, 0, 0, 0],
            value4: [0, 0, 0, 0], ageSum: 0, avgAge: 0, oldest: 0, sold30: 0, sold90: 0, pace: "NONE", cover: null, thresholds: t, lots: [] };
      rows.set(key, r);
    }
    const b = bucketOf(h.age, t);
    r.units += h.qty; r.value += h.value; r.units4[b] += h.qty; r.value4[b] += h.value;
    r.ageSum += h.age * h.qty; r.oldest = Math.max(r.oldest, h.age);
    const lot = r.lots.find((x) => x.docId === h.doc_id && x.age === h.age);
    if (lot) { lot.units += h.qty; lot.value += h.value; }
    else r.lots.push({ docId: h.doc_id ?? null, docNo: h.doc_no ?? null, docType: h.doc_type ?? null, age: h.age, units: h.qty, value: h.value });
  }
  const out = [...rows.values()].map((r) => {
    const s = soldBy.get(r.key);
    const sold30 = Math.max(0, Number(s?.sold_30 ?? 0)), sold90 = Math.max(0, Number(s?.sold_90 ?? 0));
    r.lots.sort((a, b) => b.age - a.age);
    return { ...r, avgAge: r.units ? Math.round(r.ageSum / r.units) : 0, sold30, sold90, ...paceOf(r.units, sold90, settings.pace) };
  }).sort((a, b) => b.value - a.value || b.units - a.units);
  return { rows: out, ...settings };
}
