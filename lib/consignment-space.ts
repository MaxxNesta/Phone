import { sql } from "./db";

/**
 * The consignment space (2026-12-08, owner-approved preview): per consignor
 * what they left with the shop, what sold, what is still on the shelf, what
 * the shop was billed for it and what is still owed; this month's sales of
 * their goods with the shop's margin; and the latest receipts, bills and
 * payments. Read from the consignment lots, their consumptions and the
 * settlement bills (purchase invoices raised by a sale, 0028–0050, 0262).
 *
 * Sale value is what the customer paid for those units: the invoice line's
 * price for the item, times the units settled. Branch-limited people see
 * only their branch's lots.
 */
export type SpaceLine = { itemId: string; code: string; name: string; method: string; value: number; received: number; sold: number; onHand: number; billed: number };
export type SpaceConsignor = {
  id: string; code: string; name: string; since: string | null; sellFirst: string | null;
  received: number; sold: number; onHand: number; billed: number; owed: number; paid: number;
  lines: SpaceLine[]; history: { at: string; kind: "RECEIVED" | "BILLED" | "PAID"; no: string; id: string; amount: number; units: number }[];
};

export async function consignmentSpace(co: string, locs: string[] | null, monthStart: string) {
  const [lots, settled, owed, months, history] = await Promise.all([
    sql`
      select rd.partner_id as consignor_id, cl.item_id, cl.pricing_method as method, cl.pricing_value::float as value,
             sum(cl.qty_received)::float as received, coalesce(sum(u.qty), 0)::float as sold, min(cl.received_date)::text as since
        from consignment_lot cl
        join document rd on rd.id = cl.receipt_document_id
        left join lateral (select sum(c.qty) as qty from consignment_lot_consumption c where c.lot_id = cl.id) u on true
       where cl.company_id = ${co} and (${locs}::uuid[] is null or cl.location_id = any(${locs}::uuid[]))
       group by rd.partner_id, cl.item_id, cl.pricing_method, cl.pricing_value`,
    sql`
      select sd.partner_id as consignor_id, cl.item_id, sum(sl.qty)::float as qty, sum(sl.amount)::float as amount
        from consignment_settlement_line sl
        join document sd on sd.id = sl.settlement_document_id and sd.status = 'POSTED'
        join consignment_lot_consumption c on c.id = sl.consumption_id
        join consignment_lot cl on cl.id = c.lot_id
       where sl.company_id = ${co} and (${locs}::uuid[] is null or cl.location_id = any(${locs}::uuid[]))
       group by sd.partner_id, cl.item_id`,
    sql`
      select o.partner_id as consignor_id, sum(o.outstanding)::float as owed
        from v_open_item o
       where o.company_id = ${co} and o.doc_type = 'PURCHASE_INVOICE'
         and exists (select 1 from consignment_settlement_line sl where sl.settlement_document_id = o.document_id)
       group by o.partner_id`,
    // Sales of consigned units by week, the last eight weeks, and this month: value and the consignor's share.
    sql`
      select date_trunc('week', sd.doc_date)::date::text as week, (sd.doc_date >= ${monthStart}::date) as this_month,
             sum(sl.amount)::float as share,
             sum(sl.qty * coalesce((select avg(dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1)) from document_line dl
                                      where dl.document_id = sd.source_document_id and dl.item_id = cl.item_id), 0))::float as value,
             sum(sl.qty)::float as units
        from consignment_settlement_line sl
        join document sd on sd.id = sl.settlement_document_id and sd.status = 'POSTED'
        join consignment_lot_consumption c on c.id = sl.consumption_id
        join consignment_lot cl on cl.id = c.lot_id
       where sl.company_id = ${co} and sd.doc_date >= (current_date - interval '8 weeks')
         and (${locs}::uuid[] is null or cl.location_id = any(${locs}::uuid[]))
       group by 1, 2`,
    sql`
      select * from (
        select d.partner_id as consignor_id, d.doc_date::text as at, 'RECEIVED' as kind, d.doc_no as no, d.id, 0::float as amount,
               (select coalesce(sum(qty_received), 0)::float from consignment_lot where receipt_document_id = d.id) as units
          from document d where d.company_id = ${co} and d.doc_type = 'CONSIGNMENT_RECEIPT' and d.status = 'POSTED' and d.reverses_document_id is null
        union all
        select d.partner_id, d.doc_date::text, 'BILLED', d.doc_no, d.id, d.gross_total::float, 0
          from document d where d.company_id = ${co} and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
           and exists (select 1 from consignment_settlement_line sl where sl.settlement_document_id = d.id)
        union all
        select p.partner_id, p.doc_date::text, 'PAID', p.doc_no, p.id, sum(a.amount)::float, 0
          from document p join payment_allocation a on a.payment_id = p.id
          join document i on i.id = a.invoice_id
         where p.company_id = ${co} and p.status = 'POSTED'
           and exists (select 1 from consignment_settlement_line sl where sl.settlement_document_id = i.id)
         group by p.partner_id, p.doc_date, p.doc_no, p.id
      ) h order by at desc, no desc limit 300`,
  ]);

  const ids = [...new Set(lots.map((l) => l.consignor_id as string))];
  const [partners, items] = await Promise.all([
    ids.length ? sql`select p.id, p.code, p.name, ag.sell_first from business_partner p
                       left join consignment_agreement ag on ag.partner_id = p.id and ag.company_id = ${co}
                      where p.id = any(${ids}::uuid[])` : Promise.resolve([] as never[]),
    lots.length ? sql`select id, code, name from item where id = any(${[...new Set(lots.map((l) => l.item_id as string))]}::uuid[])` : Promise.resolve([] as never[]),
  ]);
  const itemBy = new Map(items.map((i) => [i.id as string, i]));
  const consignors: SpaceConsignor[] = partners.map((p) => {
    const mine = lots.filter((l) => l.consignor_id === p.id);
    const lines: SpaceLine[] = mine.map((l) => {
      const it = itemBy.get(l.item_id as string);
      const b = settled.find((s) => s.consignor_id === p.id && s.item_id === l.item_id);
      return { itemId: l.item_id, code: it?.code ?? "", name: it?.name ?? "", method: l.method, value: Number(l.value),
               received: Number(l.received), sold: Number(l.sold), onHand: Number(l.received) - Number(l.sold), billed: Number(b?.amount ?? 0) };
    }).sort((a, b) => b.onHand - a.onHand);
    const billed = settled.filter((s) => s.consignor_id === p.id).reduce((a, s) => a + Number(s.amount), 0);
    const owe = Number(owed.find((o) => o.consignor_id === p.id)?.owed ?? 0);
    return {
      id: p.id, code: p.code, name: p.name, sellFirst: p.sell_first ?? null,
      since: mine.map((l) => l.since as string).sort()[0] ?? null,
      received: lines.reduce((a, l) => a + l.received, 0), sold: lines.reduce((a, l) => a + l.sold, 0),
      onHand: lines.reduce((a, l) => a + l.onHand, 0), billed, owed: owe, paid: Math.max(0, billed - owe), lines,
      history: (history as unknown as SpaceConsignor["history"] & { consignor_id: string }[])
        .filter((h) => (h as unknown as { consignor_id: string }).consignor_id === p.id).slice(0, 12),
    };
  }).sort((a, b) => b.owed - a.owed || b.onHand - a.onHand);

  const month = months.filter((m) => m.this_month).reduce<{ value: number; share: number; units: number }>((a, m) => ({ value: a.value + Number(m.value), share: a.share + Number(m.share), units: a.units + Number(m.units) }), { value: 0, share: 0, units: 0 });
  const byWeek = new Map<string, number>();
  for (const m of months) byWeek.set(m.week, (byWeek.get(m.week) ?? 0) + Number(m.value));
  const weeks = [...byWeek.entries()].sort().map(([week, value]) => ({ week, value }));
  return { consignors, month, weeks };
}
