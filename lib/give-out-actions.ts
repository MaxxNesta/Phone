"use server";

import { revalidatePath } from "next/cache";
import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { can, requirePermission, type SessionUser } from "./auth";
import { assertMyBranch, seenLocations } from "./branch-scope";
import { ordersAndDeliveriesOn, unitPacksOn } from "./features";
import { todayLocal } from "./format";
import { GIVE_WHY, OUT_WHY, type OutWhy, type Who } from "./give-out-why";
import { outPlaces } from "./give-out";
import { postOnce } from "./idempotency";
import { isUuid } from "./input";
import { byShelf, shelfEvents } from "./item-packs";
import { heldUnits, shelfUnits, type PackSize } from "./pack-split";
import { costOfGoing, postFreeGoods, postStockAdjustment } from "./posting";
import { getCompany, getReservedQty } from "./queries";
import { reservedProblem } from "./reserved-guard";

export type OutLine = { itemId: string; uomId: string | null; qty: number; serials?: string[] };
export type OutShelf = {
  base: string; packs: (PackSize & { uomId: string })[]; serial: boolean;
  /** What stands at each place, by unit: `free` leaves out what is reserved for orders and invoices. */
  at: Record<string, { all: Record<string, number>; free: Record<string, number>; serials: string[] }>;
};

/** One product at the places this person may take goods from. */
export async function outShelf(itemId: string): Promise<OutShelf | null> {
  const u = await requirePermission("inventory.manage");
  if (!isUuid(itemId)) return null;
  const [item] = await sql`
    select i.id, i.tracks_serial, b.code as base,
           coalesce((select json_agg(json_build_object('uomId', p.id, 'code', p.code, 'factor', x.factor::float) order by x.factor desc)
                       from item_uom x join uom p on p.id = x.uom_id where x.item_id = i.id), '[]'::json) as packs
      from item i join uom b on b.id = i.base_uom_id where i.id = ${itemId} and i.company_id = ${u.companyId} and i.is_stocked`;
  if (!item) return null;
  const packs = (unitPacksOn(await getCompany()) ? item.packs : []) as OutShelf["packs"];
  const [places, onHand, reserved, events, serials] = await Promise.all([
    outPlaces(u),
    sql`select location_id, qty_on_hand::float as q from v_stock_on_hand where company_id = ${u.companyId} and item_id = ${itemId}`,
    getReservedQty(u.companyId, [itemId]),
    packs.length ? shelfEvents([itemId]) : [],
    item.tracks_serial ? sql`
      select a.location_id, a.serial_no from v_stock_serial_available a
       where a.company_id = ${u.companyId} and a.item_id = ${itemId}
         and not exists (select 1 from stock_serial_hold h where h.serial_id = a.serial_id and h.released_at is null) order by a.serial_no` : [],
  ]);
  const shelf = byShelf(events), at: OutShelf["at"] = {};
  for (const p of places) {
    const q = onHand.find((r) => r.location_id === p.id)?.q ?? 0;
    if (q <= 0) continue;
    const ev = shelf.get(`${itemId} ${p.id}`) ?? [];
    // Stock the movements do not account for in full is split from the total, as the stock page does.
    const known = Math.abs(ev.reduce((t, e) => t + (e.kind === "MOVE" ? e.qty : 0), 0) - q) < 0.001;
    const all = known ? shelfUnits(ev, packs, item.base) : shelfUnits([{ kind: "MOVE", qty: q, factor: null }], packs, item.base);
    const held = Math.min(q, Number(reserved.find((r) => r.location_id === p.id)?.reserved_qty ?? 0));
    const h = heldUnits(held, all, packs, item.base);
    const free = Object.fromEntries(Object.entries(all).map(([k, n]) => [k, Math.max(0, n - (h.units[k] ?? 0) - (h.part === k ? 1 : 0))]));
    at[p.id] = { all, free, serials: serials.filter((s) => s.location_id === p.id).map((s) => s.serial_no as string) };
  }
  return { base: item.base as string, packs, serial: !!item.tracks_serial, at };
}

const pieces = async (tx: TransactionSql | typeof sql, lines: OutLine[]) => {
  const rows = lines.length ? await tx`select item_id, uom_id, factor::float as factor from v_item_pack where item_id = any(${[...new Set(lines.map((l) => l.itemId))]}::uuid[])` : [];
  const by = new Map<string, { itemId: string; qty: number; serials: string[] }>();
  for (const l of lines) {
    const x = by.get(l.itemId) ?? { itemId: l.itemId, qty: 0, serials: [] };
    x.qty += l.qty * (l.uomId ? rows.find((r) => r.item_id === l.itemId && r.uom_id === l.uomId)?.factor ?? 1 : 1);
    x.serials.push(...(l.serials ?? []));
    by.set(l.itemId, x);
  }
  return [...by.values()];
};

function readLines(raw: OutLine[]): OutLine[] {
  if (!Array.isArray(raw) || raw.length > 200) throw new Error("Could not read the items. Refresh the page and try again.");
  return raw.filter((l) => l.qty > 0).map((l) => {
    if (!isUuid(l.itemId) || (l.uomId && !isUuid(l.uomId)) || !Number.isFinite(l.qty)) throw new Error("Could not read the items. Refresh the page and try again.");
    return { itemId: l.itemId, uomId: l.uomId || null, qty: l.qty, serials: (l.serials ?? []).map((s) => String(s).trim()).filter(Boolean) };
  });
}

export type OutCost = { costs: Record<string, number>; total: number | null; debit: { code: string; name: string; amount: number | null }; credit: { code: string; name: string; amount: number | null }[] };

/** The journal these goods will post, at stock cost. Amounts only for someone who may see costs. */
export async function outCost(input: { why: string; locationId: string; lines: OutLine[] }): Promise<OutCost | null> {
  const u = await requirePermission("inventory.manage");
  if (!isUuid(input.locationId)) return null;
  await assertMyBranch(input.locationId);
  const lines = readLines(input.lines);
  const [r] = await sql`select id from foc_reason where company_id = ${u.companyId} and code = ${input.why} and applies_to <> 'PURCHASE'`;
  if (!r) return null;
  const c = await sql.begin(async (tx) => costOfGoing(tx, { companyId: u.companyId, locationId: input.locationId, focReasonId: r.id as string, lines: await pieces(tx, lines) }));
  const see = can(u, "cost.view");
  return {
    costs: see ? Object.fromEntries(c.costs.map((x) => [x.itemId, x.cost])) : {}, total: see ? c.total : null,
    debit: { ...c.debit, amount: see ? c.debit.amount : null }, credit: c.credit.map((x) => ({ ...x, amount: see ? x.amount : null })),
  };
}

type RewardInvoice = { no: string; date: string; amount: number | null };
/** The customer's last invoices, for a reward that belongs to one. What they came to is shown only to someone who may see sales. */
export async function rewardInvoices(partnerId: string): Promise<RewardInvoice[]> {
  const u = await requirePermission("inventory.manage");
  if (!isUuid(partnerId)) return [];
  const locs = await seenLocations();
  return await sql`
    select doc_no as no, doc_date::text as date, ${can(u, "sales.view") ? sql`gross_total::float` : sql`null::float`} as amount from document
     where company_id = ${u.companyId} and partner_id = ${partnerId} and doc_type = 'SALES_INVOICE' and status = 'POSTED' and reverses_document_id is null
       ${locs ? sql`and location_id = any(${locs})` : sql``}
     order by doc_date desc, created_at desc limit 30` as unknown as RewardInvoice[];
}

class PhoneTaken extends Error { constructor(readonly use: { id: string; name: string }, phone: string) { super(`${phone} already belongs to ${use.name}. Use that customer, or type another number.`); } }

/** A new customer from their name and phone. A number another customer has is refused, so nobody is saved twice. */
async function newCustomer(tx: TransactionSql, companyId: string, name: string, phone: string, address: string | null): Promise<string> {
  if (!name) throw new Error("Type the customer's name.");
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6) throw new Error("Type the customer's phone number, so you find them next time.");
  // One at a time, so two people cannot save the same person, or the same code, at once.
  await tx`select pg_advisory_xact_lock(hashtextextended('customer:' || ${companyId}, 0))`;
  // 09 400…, 9 400… and +95 9 400… are one number.
  const [same] = await tx`
    select id, name from business_partner
     where company_id = ${companyId} and phone is not null
       and regexp_replace(regexp_replace(phone, '\\D', '', 'g'), '^(95)?0?', '') = regexp_replace(${digits}::text, '^(95)?0?', '')
     order by is_customer desc, is_active desc limit 1`;
  if (same) throw new PhoneTaken({ id: same.id as string, name: same.name as string }, phone);
  const [p] = await tx`
    insert into business_partner (company_id, code, name, is_customer, phone, address)
    select ${companyId}, 'C' || lpad((coalesce(max(substring(code from '^C([0-9]{1,8})$')::int), 0) + 1)::text, 4, '0'), ${name.slice(0, 120)}, true, ${phone}, ${address}
      from business_partner where company_id = ${companyId}
    returning id`;
  return p.id as string;
}

/** The reason and the warehouse, checked: a live reason of this shop's, and a shelf this person may take from. */
async function outFrom(u: SessionUser, why: string, locationId: string, allowed: readonly string[]) {
  if (!allowed.includes(why)) throw new Error("Choose why.");
  if (!(await outPlaces(u)).some((p) => p.id === locationId)) throw new Error("Choose the warehouse the goods come from.");
  await assertMyBranch(locationId);
  const [r] = await sql`select id from foc_reason where company_id = ${u.companyId} and code = ${why} and applies_to <> 'PURCHASE'`;
  if (!r) throw new Error("This reason is not set up yet. Open Stock adjustment, Setup.");
  return r.id as string;
}

type Done = { ok: true; no: string } | { error: string; use?: { id: string; name: string } };
const refused = (e: unknown): Done => ({ error: e instanceof Error ? e.message : String(e), ...(e instanceof PhoneTaken ? { use: e.use } : {}) });
const refresh = () => ["/inventory", "/items/stock", "/inventory/movements", "/documents", "/inventory/give-free", "/inventory/adjustments", "/sales/deliver"].forEach((p) => revalidatePath(p));

/** Gives goods free: now, or held in stock until a driver takes them. */
export async function giveFree(input: {
  key: string; who: Who; partnerId: string | null; customer: { name: string; phone: string } | null; recipient: string; why: string; invoiceNo: string | null;
  send: boolean; address: string; locationId: string; lines: OutLine[];
}): Promise<Done> {
  const u = await requirePermission("inventory.manage");
  try {
    if (!(input.who in GIVE_WHY)) throw new Error("Say who gets it.");
    const reasonId = await outFrom(u, input.why, input.locationId, GIVE_WHY[input.who]);
    const lines = readLines(input.lines);
    if (!lines.length) throw new Error("Add at least one item, with a quantity.");
    const send = input.send === true && ordersAndDeliveriesOn(await getCompany());
    const address = String(input.address ?? "").trim().slice(0, 300) || null, recipient = String(input.recipient ?? "").trim().slice(0, 160);
    const toCustomer = input.who === "CUSTOMER";
    if (toCustomer && !input.customer && !isUuid(input.partnerId)) throw new Error("Choose the customer, or add a new one.");
    if (toCustomer && input.customer && !can(u, "partners.manage")) throw new Error("Your account cannot add customers. Choose one from the list, or ask a manager to add them.");
    if (!toCustomer && !recipient) throw new Error(input.who === "EVENT" ? "Type the name of the event." : "Type who receives the donation.");
    if (send && !address) throw new Error("Type the address, so the driver knows where to go.");
    let reference: string | null = null;
    if (input.why === "REWARD") {
      const inv = !input.customer && input.partnerId && input.invoiceNo ? (await rewardInvoices(input.partnerId)).find((i) => i.no === input.invoiceNo) : null;
      if (!inv) throw new Error("Choose the invoice this reward is for.");
      reference = inv.no;
    }
    const r = await postOnce(u.companyId, isUuid(input.key) ? input.key : null, async (tx) => {
      const partnerId = !toCustomer ? null
        : input.customer ? await newCustomer(tx, u.companyId, String(input.customer.name ?? "").trim(), String(input.customer.phone ?? "").trim(), address) : input.partnerId;
      const held = await reservedProblem(tx, u.companyId, input.locationId, lines);
      if (held) throw new Error(held);
      return postFreeGoods({ companyId: u.companyId, partnerId, recipient, focReasonId: reasonId, locationId: input.locationId, docDate: todayLocal(),
                             reference, shipTo: send ? address : null, toDeliver: send, lines }, tx);
    });
    refresh();
    return { ok: true, no: r.docNo };
  } catch (e) { return refused(e); }
}

/** Takes goods out of stock for the shop itself: office use, staff, a donation handed over, or damage. */
export async function takeOut(input: { key: string; why: OutWhy; who: string; note: string; locationId: string; lines: OutLine[] }): Promise<Done> {
  const u = await requirePermission("inventory.manage");
  try {
    const reasonId = await outFrom(u, input.why, input.locationId, OUT_WHY);
    const lines = readLines(input.lines);
    if (!lines.length) throw new Error("Add at least one item, with a quantity.");
    const who = String(input.who ?? "").trim().slice(0, 160);
    if (!who) throw new Error(input.why === "DAMAGED" ? "Say what happened: broken, expired." : "Say who took it.");
    const r = await postOnce(u.companyId, isUuid(input.key) ? input.key : null, async (tx) => {
      // Broken is broken, whoever it was kept for: that order then shows as short.
      const held = input.why === "DAMAGED" ? null : await reservedProblem(tx, u.companyId, input.locationId, lines);
      if (held) throw new Error(held);
      return postStockAdjustment({ companyId: u.companyId, locationId: input.locationId, docDate: todayLocal(), memo: String(input.note ?? "").trim().slice(0, 500) || null,
                                   focReasonId: reasonId, recipient: who, lines: lines.map((l) => ({ ...l, qty: -l.qty })) }, tx);
    });
    refresh();
    return { ok: true, no: r.docNo };
  } catch (e) { return refused(e); }
}

/** The account a reason charges from now on. What is posted stays where it is. */
export async function saveReasonAccount(reasonId: string, accountId: string): Promise<{ ok: true } | { error: string }> {
  const u = await requirePermission("settings.manage");
  if (!isUuid(reasonId) || !isUuid(accountId)) return { error: "Choose an account." };
  const done = await sql`
    update foc_reason r set account_id = a.id from account a
     where r.id = ${reasonId} and r.company_id = ${u.companyId} and r.applies_to <> 'PURCHASE'
       and a.id = ${accountId} and a.company_id = r.company_id and a.is_postable and a.account_type in ('EXPENSE', 'COGS') returning r.id`;
  if (!done.length) return { error: "Choose an expense or cost of sales account." };
  revalidatePath("/inventory/adjustments");
  return { ok: true };
}
