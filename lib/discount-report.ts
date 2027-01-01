import { sql } from "./db";
import { counted, sellsGoods } from "./earned-sales";
import { soldUnits, type SoldLine } from "./pack-split";

/** Free lines counted in the units they were given in: "2 CTN · 6 PKT · 3 PCS". Cartons and pieces are never one number. */
const inUnits = (rows: readonly unknown[]) => soldUnits(rows as SoldLine[]).map((u) => `${u.n.toLocaleString("en-US")} ${u.unit}`).join(" · ");

/**
 * Discounts and free goods, for one side of the business (Sales → Discounts
 * & free goods, Purchases → Discounts received). One query module for both so
 * the two reports are the same shape and cannot drift apart.
 *
 *   discounts  every discounted invoice line, by kind (line, volume,
 *              invoice-wide), plus every DISCOUNT note raised after the
 *              invoice, with where the note's money landed in the ledger
 *   free       every free line: with a sale or standalone (sales), or free
 *              units from a supplier (purchases), with reason, quantity,
 *              cost, the account the cost went to, and on a sale the revenue
 *              allocated to it (IFRS 15, 0205)
 *   ledger     the period's balances of the accounts these land in, so the
 *              report can be tied to the books
 *
 * Documents count as the ledger has them (`counted`): one voided on its own day
 * drops out, one voided after its month closed is taken off on the day of the
 * void. Period is inclusive `from`, exclusive `to`.
 */
export type Side = "sales" | "purchases";

export async function discountReport(companyId: string, side: Side, from: string, to: string, locs: string[] | null,
  /** A test passes its transaction, to read what it has not committed. */
  db: typeof sql = sql) {
  const sales = side === "sales";
  const invType = sales ? "SALES_INVOICE" : "PURCHASE_INVOICE";
  const noteType = sales ? "CREDIT_NOTE" : "DEBIT_NOTE";
  const inScope = locs ? db`and d.location_id = any(${locs})` : db``;
  const docs = (type: string) => counted(companyId, type, sql`${from}::date`, sql`${to}::date - 1`);

  const [lines, notes, free, ledger, ledgerByMonth, [held]] = await Promise.all([
    db`
      select dl.id, d.id as document_id, d.doc_no, to_char(c.day, 'YYYY-MM-DD') as date,
             d.partner_id, coalesce(p.name, 'Walk-in') as partner, i.code as item_code, i.name as item_name,
             (c.sign * dl.base_qty)::float as qty, eu.code as pack, coalesce(dl.conversion_factor, 1)::float as factor, bu.code as base,
             (c.sign * coalesce(dl.discount_amount, 0))::float as line_d,
             (c.sign * coalesce(dl.volume_discount_amount, 0))::float as volume_d,
             (c.sign * coalesce(dl.invoice_discount_amount, 0))::float as invoice_d,
             (c.sign * dl.net_amount)::float as net,
             -- Purchases: whether the bill's discount lowered the goods' cost
             -- (NET) or was credited to Purchase Discounts (GROSS).
             ${sales ? db`null` : db`exists (select 1 from journal_line jl
                join system_account sa on sa.account_id = jl.account_id and sa.role = 'PURCHASE_DISCOUNT_RECEIVED'
               where jl.journal_entry_id = d.journal_entry_id)`} as credited
        from ${docs(invType)} c
        join document d on d.id = c.id
        join document_line dl on dl.document_id = d.id
        join item i on i.id = dl.item_id
        join uom bu on bu.id = i.base_uom_id
        left join uom eu on eu.id = dl.entered_uom_id
        left join business_partner p on p.id = d.partner_id
       where true ${inScope}
         and coalesce(dl.discount_amount, 0) + coalesce(dl.volume_discount_amount, 0)
             + coalesce(dl.invoice_discount_amount, 0) > 0
       order by c.day desc, d.doc_no desc, dl.line_no`,
    db`
      select d.id as document_id, d.doc_no, to_char(c.day, 'YYYY-MM-DD') as date,
             d.partner_id, coalesce(p.name, 'Walk-in') as partner, (c.sign * d.net_total)::float as amount,
             d.memo as reason, src.id as against_id, src.doc_no as against,
             -- Where it landed: the note's own journal, the side that is not
             -- the customer or supplier (sales: debits; purchases: credits).
             (select coalesce(json_agg(json_build_object('code', a.code, 'name', a.name, 'amount', abs(x.v)) order by a.code), '[]')
                from (select jl.account_id, sum(jl.base_amount) as v from journal_line jl
                       where jl.journal_entry_id = d.journal_entry_id group by jl.account_id
                      having ${sales ? db`sum(jl.base_amount) > 0` : db`sum(jl.base_amount) < 0`}) x
                join account a on a.id = x.account_id) as landed
        from ${docs(noteType)} c
        join document d on d.id = c.id
        left join document src on src.id = d.source_document_id
        left join business_partner p on p.id = d.partner_id
       where d.adjustment_reason = 'DISCOUNT' ${inScope}
       order by c.day desc, d.doc_no desc`,
    sales ? db`
      -- A free line counts where its goods moved: on the invoice that issued
      -- them, or on the delivery. A deliver-later invoice's free line is
      -- counted by its delivery, never twice.
      select dl.id, d.id as document_id, d.doc_type, d.doc_no, to_char(c.day, 'YYYY-MM-DD') as date,
             coalesce(p.name, d.recipient, src.recipient, 'Walk-in') as partner, i.code as item_code, i.name as item_name,
             (c.sign * dl.base_qty)::float as qty, eu.code as pack, coalesce(dl.conversion_factor, 1)::float as factor, bu.code as base, r.code as reason_code, r.name as reason,
             -- Sent out for Give free (0299), or on an invoice that bills only the transport: no sale behind it.
             case when src.doc_type = 'FREE_GOODS' or (d.doc_type = 'SALES_INVOICE' and not ${sellsGoods(db`d.id`)})
                       or (src.doc_type = 'SALES_INVOICE' and not ${sellsGoods(db`src.id`)}) then 'STANDALONE'
                  when d.doc_type = 'SALES_INVOICE' or d.source_document_id is not null
                       or exists (select 1 from document_line o where o.document_id = d.id and o.foc_reason_id is null)
                  then 'WITH_SALE' else 'STANDALONE' end as category,
             (c.sign * coalesce((select -sum(sm.total_cost) from stock_movement sm where sm.document_line_id = dl.id), 0))::float as cost,
             (select string_agg(distinct a.code || ' ' || a.name, ', ')
                from stock_movement sm join stock_lot_consumption lot on lot.stock_movement_id = sm.id
                join account a on a.id = lot.expense_account_id where sm.document_line_id = dl.id) as charged_to,
             (c.sign * dl.revenue_amount)::float as revenue
        from (select * from ${docs(invType)} i union all select * from ${docs(sales ? "DELIVERY" : "GOODS_RECEIPT")} g) c
        join document d on d.id = c.id
        join document_line dl on dl.document_id = d.id and dl.foc_reason_id is not null
        join foc_reason r on r.id = dl.foc_reason_id
        join item i on i.id = dl.item_id
        join uom bu on bu.id = i.base_uom_id
        left join uom eu on eu.id = dl.entered_uom_id
        left join business_partner p on p.id = d.partner_id
        left join document src on src.id = d.source_document_id
       where exists (select 1 from stock_movement sm where sm.document_line_id = dl.id) ${inScope}
       order by c.day desc, d.doc_no desc` : db`
      select dl.id, d.id as document_id, d.doc_type, d.doc_no, to_char(c.day, 'YYYY-MM-DD') as date,
             coalesce(p.name, '—') as partner, i.code as item_code, i.name as item_name,
             (c.sign * dl.base_qty)::float as qty, eu.code as pack, coalesce(dl.conversion_factor, 1)::float as factor, bu.code as base, r.code as reason_code, r.name as reason,
             -- Beside goods that were paid for, or on their own: those share no
             -- price, so they stand on the shelf at nothing (IAS 2).
             case when exists (select 1 from document_line o where o.document_id = d.id and o.foc_reason_id is null)
                  then 'FROM_SUPPLIER' else 'ALONE' end as category,
             -- The share of the price these units carry (0204); bills from
             -- before it put free units on stock at nothing.
             (c.sign * coalesce(dl.stock_cost, 0))::float as cost, null as charged_to, null::float as revenue
        from (select * from ${docs(invType)} i union all select * from ${docs(sales ? "DELIVERY" : "GOODS_RECEIPT")} g) c
        join document d on d.id = c.id
        join document_line dl on dl.document_id = d.id and dl.foc_reason_id is not null
        join foc_reason r on r.id = dl.foc_reason_id
        join item i on i.id = dl.item_id
        join uom bu on bu.id = i.base_uom_id
        left join uom eu on eu.id = dl.entered_uom_id
        left join business_partner p on p.id = d.partner_id
       -- On the bill, or on the receipt when the goods came first: a free line
       -- is never billed, so the receipt is the only paper it is on.
       where true ${inScope}
         and (d.doc_type = 'PURCHASE_INVOICE'
              or (d.doc_type = 'GOODS_RECEIPT'
                  and not exists (select 1 from document b where b.id = d.source_document_id and b.doc_type = 'PURCHASE_INVOICE')
                  and not exists (select 1 from document_line bl join document b on b.id = bl.document_id
                                   where bl.source_line_id = dl.id and b.doc_type = 'PURCHASE_INVOICE' and b.status = 'POSTED')))
       order by c.day desc, d.doc_no desc`,
    db`
      select sa.role, a.code, a.name,
             coalesce((select sum(jl.base_amount) from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
                        where jl.account_id = a.id and je.entry_date >= ${from}::date and je.entry_date < ${to}::date
                          ${locs ? db`and jl.location_id = any(${locs})` : db``}), 0)::float as v
        from system_account sa join account a on a.id = sa.account_id
       where sa.company_id = ${companyId}
         and sa.role in (${sales ? "SALES_DISCOUNT_ALLOWED" : "PURCHASE_DISCOUNT_RECEIVED"})`,
    db`
      select to_char(je.entry_date, 'YYYY-MM') as month, sum(jl.base_amount)::float as v
        from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
        join system_account sa on sa.account_id = jl.account_id and sa.company_id = ${companyId}
             and sa.role = ${sales ? "SALES_DISCOUNT_ALLOWED" : "PURCHASE_DISCOUNT_RECEIVED"}
       where je.entry_date >= ${from}::date and je.entry_date < ${to}::date
         ${locs ? db`and jl.location_id = any(${locs})` : db``}
       group by 1`,
    // Given in the period on goods not delivered in it: posts to the ledger with the delivery.
    sales ? db`
      select coalesce(sum(c.sign * r.discount), 0)::float as v
        from (select * from ${docs(invType)} i union all select * from ${docs("DELIVERY")} g union all select * from ${docs(noteType)} n) c
        join sales_revenue_deferred r on r.document_id = c.id
        join document_line dl on dl.id = r.invoice_line_id
        join document d on d.id = dl.document_id
       where true ${inScope}` : [{ v: 0 }],
  ]);

  const sum = (rows: readonly Record<string, unknown>[], k: string) => rows.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  const onLines = sum(lines, "line_d") + sum(lines, "volume_d") + sum(lines, "invoice_d");
  const afterwards = sum(notes, "amount");

  // Per customer or supplier: what came off on invoices and afterwards.
  const by = new Map<string, { partner: string; docs: Set<string>; onLines: number; afterwards: number; gross: number }>();
  const at = (id: string | null, name: string) => {
    const k = id ?? "-";
    if (!by.has(k)) by.set(k, { partner: name, docs: new Set(), onLines: 0, afterwards: 0, gross: 0 });
    return by.get(k)!;
  };
  for (const l of lines) {
    const b = at(l.partner_id as string | null, l.partner as string);
    b.docs.add(l.document_id as string);
    const d = Number(l.line_d) + Number(l.volume_d) + Number(l.invoice_d);
    b.onLines += d; b.gross += Number(l.net) + d;
  }
  for (const nt of notes) at(nt.partner_id as string | null, nt.partner as string).afterwards += Number(nt.amount);

  // Month by month (2026-12-02): the same rows, so each month adds up to the period's totals.
  const months = new Map<string, { month: string; onLines: number; afterwards: number; ledger: number; free: SoldLine[]; freeCost: number }>();
  const mo = (date: string) => {
    const k = date.slice(0, 7);
    if (!months.has(k)) months.set(k, { month: k, onLines: 0, afterwards: 0, ledger: 0, free: [], freeCost: 0 });
    return months.get(k)!;
  };
  for (const l of lines) mo(l.date as string).onLines += Number(l.line_d) + Number(l.volume_d) + Number(l.invoice_d);
  for (const nt of notes) mo(nt.date as string).afterwards += Number(nt.amount);
  for (const f of free) { const m = mo(f.date as string); m.free.push(f as unknown as SoldLine); m.freeCost += Number(f.cost); }
  for (const g of ledgerByMonth) mo(g.month as string).ledger = sales ? Number(g.v) : -Number(g.v);

  return {
    lines: lines as unknown as DiscountLine[],
    notes: notes as unknown as DiscountNote[],
    free: free as unknown as FreeLine[],
    ledger: ledger as unknown as { role: string; code: string; name: string; v: number }[],
    totals: {
      onLines, afterwards, total: onLines + afterwards, waiting: Number(held.v),
      grossOfDiscounted: sum(lines, "net") + onLines,
      freeUnits: inUnits(free), freeCost: sum(free, "cost"),
      freeWithSale: free.filter((f) => f.category === "WITH_SALE").reduce((t, f) => t + Number(f.cost), 0),
      freeStandalone: free.filter((f) => f.category === "STANDALONE").reduce((t, f) => t + Number(f.cost), 0),
      freeRevenue: sum(free, "revenue"),
    },
    byPartner: [...by.values()].map((b) => ({ partner: b.partner, docs: b.docs.size, onLines: b.onLines,
      afterwards: b.afterwards, total: b.onLines + b.afterwards, gross: b.gross }))
      .sort((a, b) => b.total - a.total),
    byMonth: [...months.values()].map(({ free: f, ...m }) => ({ ...m, freeUnits: inUnits(f), total: m.onLines + m.afterwards }))
      .sort((a, b) => (a.month < b.month ? 1 : -1)),
  };
}

export type DiscountLine = {
  id: string; document_id: string; doc_no: string; date: string; partner_id: string | null; partner: string;
  item_code: string; item_name: string; qty: number; pack: string | null; factor: number; base: string; line_d: number; volume_d: number; invoice_d: number;
  net: number; credited: boolean | null;
};
export type DiscountNote = {
  document_id: string; doc_no: string; date: string; partner_id: string | null; partner: string; amount: number;
  reason: string | null; against_id: string | null; against: string | null;
  landed: { code: string; name: string; amount: number }[];
};
export type FreeLine = {
  id: string; document_id: string; doc_type: string; doc_no: string; date: string; partner: string;
  item_code: string; item_name: string; qty: number; pack: string | null; factor: number; base: string; reason_code: string; reason: string;
  category: "WITH_SALE" | "STANDALONE" | "FROM_SUPPLIER" | "ALONE"; cost: number; charged_to: string | null; revenue: number | null;
};
