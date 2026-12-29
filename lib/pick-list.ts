/**
 * Picking lists (0298): the paper between the invoices and the shelf. Choosing
 * invoices and printing keeps a list; it moves no stock. The board says what
 * still waits to be asked for, and how much of each list has gone.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { deliveryBoard, invoiceMoney } from "./delivery-board";
import { todayLocal } from "./format";
import type { PickItem, PickLine } from "./pick-rows";

export type PickInvoice = {
  id: string; no: string; customerId: string; customer: string; date: string;
  warehouseId: string; terms: "COD" | "PAID" | "CASH" | "CREDIT" | "FREE"; amount: number; lines: PickLine[];
  /** On a printed list: still here, gone, or voided since it was printed. */
  state: "WAITING" | "SENT" | "VOIDED";
};
export type PickListRow = { id: string; no: string; date: string; at: string; by: string | null; warehouseId: string; cancelled: boolean; invoices: number; sent: number };
export type OpenPickList = PickListRow & { of: PickInvoice[] };

export const listNo = (n: number) => `PL-${String(n).padStart(2, "0")}`;
const round = (n: number) => Math.round(n * 10000) / 10000;
/** Lists kept in reach on the page. */
const RECENT = 60;

/** Pieces of each invoice line a live list has asked for and that have not gone since. */
async function asked(companyId: string): Promise<Map<string, number>> {
  const rows = await sql`
    with listed as (
      select l.line_id, sum(l.qty) as qty, min(p.created_at) as since
        from pick_list_line l join pick_list p on p.id = l.pick_list_id
       where p.company_id = ${companyId} and p.cancelled_at is null group by l.line_id)
    select s.line_id, (s.qty - coalesce((
             select sum(gl.base_qty) from document_line gl join document g on g.id = gl.document_id left join location t on t.id = g.to_location_id
              where gl.source_line_id = s.line_id and g.status = 'POSTED' and g.created_at >= s.since
                -- Cash on delivery leaves as a parcel; its handover is not a second departure.
                and case when i.ar_on_handover then g.doc_type = 'STOCK_TRANSFER' and t.is_transit else g.doc_type = 'DELIVERY' end), 0))::float as qty
      from listed s join document_line il on il.id = s.line_id join document i on i.id = il.document_id
     where i.status = 'POSTED'`;
  return new Map(rows.map((r) => [r.line_id as string, Math.max(0, r.qty)]));
}

/** What the papers print for these products, in both languages. */
async function itemsOf(ids: string[]): Promise<Record<string, PickItem>> {
  if (!ids.length) return {};
  const rows = await sql`
    select i.id, i.code, i.name as en, coalesce(nullif(i.name_my, ''), i.name) as my,
           coalesce(pg.name || ' / ', '') || coalesce(g.name, '') as "group",
           json_build_object('code', b.code, 'en', b.name, 'my', coalesce(nullif(b.name_my, ''), b.name)) as base,
           coalesce((select json_agg(json_build_object('code', u.code, 'en', u.name, 'my', coalesce(nullif(u.name_my, ''), u.name), 'factor', x.factor::float, 'standard', x.standard) order by x.factor desc)
                       from v_item_pack x join uom u on u.id = x.uom_id where x.item_id = i.id), '[]'::json) as packs
      from item i join uom b on b.id = i.base_uom_id left join item_group g on g.id = i.item_group_id left join item_group pg on pg.id = g.parent_id
     where i.id = any(${ids}::uuid[])`;
  return Object.fromEntries(rows.map((r) => [r.id as string, r as unknown as PickItem]));
}

/** Everything the page shows, at the locations given (null = all). `open` is the list being looked at. */
export async function pickBoard(companyId: string, seen: string[] | null, open?: string | null) {
  const [board, held, lists] = await Promise.all([
    deliveryBoard(companyId, seen), asked(companyId),
    sql`select p.id, p.no, p.list_date::text as date, p.created_at as at, u.name as by, p.location_id, p.cancelled_at is not null as cancelled
          from pick_list p left join app_user u on u.id = p.created_by
         where p.company_id = ${companyId} and (${seen}::uuid[] is null or p.location_id = any(${seen}::uuid[]))
         order by p.list_date desc, p.no desc limit ${RECENT}`,
  ]);
  const waiting = board.filter((r) => r.stage === "WAITING" && r.invoiceId && r.send);
  const left = new Map(waiting.flatMap((r) => r.send!.lines.map((l) => [l.lineId, l.qty] as const)));

  const listed = lists.length ? await sql`
    select l.pick_list_id as list, l.line_id as "lineId", l.qty::float as qty, dl.item_id as "itemId", bu.code as base, pu.code as pack, dl.conversion_factor::float as factor,
           d.id, d.doc_no as no, d.doc_date::text as date, d.status, coalesce(d.partner_id::text, d.id::text) as "customerId", coalesce(d.recipient, bp.name) as customer, d.doc_type = 'FREE_GOODS' as free, d.location_id as "warehouseId"
      from pick_list_line l join document_line dl on dl.id = l.line_id join document d on d.id = dl.document_id
      left join business_partner bp on bp.id = d.partner_id join item i on i.id = dl.item_id join uom bu on bu.id = i.base_uom_id
      left join uom pu on pu.id = dl.entered_uom_id
     where l.pick_list_id = any(${lists.map((l) => l.id as string)}::uuid[]) order by d.doc_no, dl.line_no` : [];
  const money = await invoiceMoney([...new Set([...waiting.map((r) => r.invoiceId!), ...listed.map((l) => l.id as string)])]);
  const termsOf = (id: string): PickInvoice["terms"] => { const m = money.get(id); return m?.terms === "COD" ? "COD" : !m || m.owed <= 0.005 ? "PAID" : m.terms; };

  // A line belongs to the newest live list that asked for it: goods brought back and listed again wait there.
  const latest = new Map<string, string>();
  const cancelled = new Set(lists.filter((l) => l.cancelled).map((l) => l.id as string));
  const at = new Map(lists.map((l, i) => [l.id as string, i]));
  for (const l of [...listed].sort((a, b) => at.get(a.list)! - at.get(b.list)!)) if (!cancelled.has(l.list) && !latest.has(l.lineId)) latest.set(l.lineId, l.list);
  const here = (l: (typeof listed)[number]) => latest.get(l.lineId) === l.list && (held.get(l.lineId) ?? 0) > 0 && (left.get(l.lineId) ?? 0) > 0;

  const invoicesOf = (list: string): PickInvoice[] => {
    const by = new Map<string, PickInvoice>();
    for (const l of listed.filter((x) => x.list === list)) {
      const d: PickInvoice = by.get(l.id) ?? { id: l.id, no: l.no, customerId: l.customerId, customer: l.customer, date: l.date, warehouseId: l.warehouseId,
        terms: l.free ? "FREE" : termsOf(l.id), amount: money.get(l.id)?.total ?? 0, lines: [], state: l.status === "POSTED" ? "SENT" : "VOIDED" };
      d.lines.push({ lineId: l.lineId, itemId: l.itemId, qty: l.qty, base: l.base, pack: l.pack, factor: l.factor });
      if (d.state === "SENT" && here(l)) d.state = "WAITING";
      by.set(l.id, d);
    }
    return [...by.values()];
  };
  const rows = lists.map((l) => {
    const of = invoicesOf(l.id as string).filter((d) => d.state !== "VOIDED");
    return { id: l.id as string, no: listNo(l.no as number), date: l.date as string, at: new Date(l.at as string).toISOString(), by: l.by as string | null, warehouseId: l.location_id as string,
             cancelled: !!l.cancelled, invoices: of.length, sent: of.filter((d) => d.state === "SENT").length } satisfies PickListRow;
  });
  const warehouses = new Map((await sql`select id, code, name from location where company_id = ${companyId}`).map((l) => [l.id as string, l.name as string]));
  const at0 = new Map((await sql`select id, location_id, doc_date::text as date from document where id = any(${waiting.map((r) => r.invoiceId!)}::uuid[])`)
    .map((d) => [d.id as string, d]));
  const toPick: PickInvoice[] = waiting.map((r) => ({
    id: r.invoiceId!, no: r.invoiceNo!, customerId: r.customerId || r.invoiceId!, customer: r.customer, date: at0.get(r.invoiceId!)!.date as string,
    warehouseId: at0.get(r.invoiceId!)!.location_id as string, terms: r.money.terms === "FREE" ? "FREE" as const : termsOf(r.invoiceId!), amount: money.get(r.invoiceId!)?.total ?? 0, state: "WAITING" as const,
    lines: r.send!.lines.map((l) => ({ lineId: l.lineId, itemId: l.itemId, base: l.base, pack: l.pack, factor: l.factor, qty: round(l.qty - Math.min(l.qty, held.get(l.lineId) ?? 0)) })).filter((l) => l.qty > 0),
  })).filter((d) => d.lines.length > 0).sort((a, b) => a.no.localeCompare(b.no));
  const found = open ? rows.find((l) => l.id === open) : undefined;
  const shown: OpenPickList | null = found ? { ...found, of: invoicesOf(found.id) } : null;
  const today = todayLocal();
  const [next] = await sql`select coalesce(max(no), 0) + 1 as n from pick_list where company_id = ${companyId} and list_date = ${today}`;
  return {
    toPick, lists: rows, shown, today, next: listNo(next.n as number),
    warehouses: Object.fromEntries(warehouses), items: await itemsOf([...new Set([...toPick, ...(shown?.of ?? [])].flatMap((d) => d.lines.map((l) => l.itemId)))]),
  };
}
export type PickBoard = Awaited<ReturnType<typeof pickBoard>>;

/** Keeps the chosen invoices as one list. Whatever another list took first is refused, not asked for twice. */
export async function makePickList(tx: TransactionSql, input: { companyId: string; seen: string[] | null; mine?: string[] | null; invoiceIds: string[]; userId?: string | null }) {
  // One at a time for the company: the board below is read after any other list has been kept. Not waited
  // for: the board reads on other connections, which a queue of waiting requests would use up.
  const [turn] = await tx`select pg_try_advisory_xact_lock(hashtextextended('pick_list:' || ${input.companyId}, 0)) as ok`;
  if (!turn.ok) throw new Error("Somebody else is printing a list at this moment. Press Print list again.");
  const ids = [...new Set(input.invoiceIds)];
  if (!ids.length) throw new Error("Choose at least one invoice.");
  const { toPick, today } = await pickBoard(input.companyId, input.seen);
  const chosen = toPick.filter((d) => ids.includes(d.id));
  if (chosen.length !== ids.length) throw new Error("One of these invoices is already on a list, or has been sent or voided. The page now shows what is left: choose again.");
  // Seeing another branch's invoices is not being allowed to send them.
  if (input.mine && chosen.some((d) => !input.mine!.includes(d.warehouseId))) throw new Error("These invoices belong to another branch. You can only print lists for your own branch.");
  if (new Set(chosen.map((d) => d.warehouseId)).size > 1) throw new Error("These invoices are in different warehouses. Print one list for each warehouse.");
  const [list] = await tx`
    insert into pick_list (company_id, location_id, list_date, no, created_by)
    select ${input.companyId}, ${chosen[0].warehouseId}, ${today}, coalesce(max(no), 0) + 1, ${input.userId ?? null} from pick_list
     where company_id = ${input.companyId} and list_date = ${today} returning id, no`;
  await tx`insert into pick_list_line ${tx(chosen.flatMap((d) => d.lines.map((l) => ({ pick_list_id: list.id as string, line_id: l.lineId, qty: l.qty }))))}`;
  return { id: list.id as string, no: listNo(list.no as number) };
}
