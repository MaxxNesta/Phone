"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { can, requirePermission, type SessionUser } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { todayLocal } from "./format";
import { serverT } from "./i18n-server";
import { cleanNum, cleanStr, isUuid } from "./input";
import { partnerByPhone, PhoneTaken } from "./new-customer";
import type { TenderIn } from "./payment-channels";
import { priceFacts, priceProblem } from "./price-guard";
import { chargeOf, editRepair, once, partFor, repairPlaces, RepairStop, sameCharge, saveCharge, settleRepair, takeIn, undoStep, type PartLine, type RepairDetails } from "./repairs";
import { DAMAGE, LEFT_WITH, otherLeft, WARRANTY, withOther, type RepairCharge } from "./repair-rules";

const RELOAD = "Could not read this. Reload the page and try again.";
export type Refused = { error: string; fix?: { label: string; href: string }; use?: { id: string; name: string } };
const says = (e: unknown): Refused => ({ error: e instanceof Error ? e.message : String(e), ...(e instanceof RepairStop ? { fix: e.fix } : {}), ...(e instanceof PhoneTaken ? { use: e.use } : {}) });

function refresh() {
  for (const p of ["/repairs", "/documents"]) revalidatePath(p, "layout");
  for (const p of ["/", "/sales", "/sales/invoices", "/receivables", "/inventory", "/items/stock"]) revalidatePath(p);
}

/** The repair, if it is at a branch this person works at. */
async function mine(u: SessionUser, ticketId: string): Promise<{ partnerId: string; locationId: string }> {
  if (!isUuid(ticketId)) throw new Error(RELOAD);
  const [t] = await sql`select partner_id as "partnerId", location_id as "locationId" from repair_ticket where id = ${ticketId} and company_id = ${u.companyId}`;
  if (!t) throw new Error("That repair no longer exists. Reload the page.");
  await assertMyBranch(t.locationId);
  return t as unknown as { partnerId: string; locationId: string };
}

const chosen = (given: unknown, from: readonly string[]) => (Array.isArray(given) ? from.filter((x) => given.includes(x)) : []);
const readDetails = (d: RepairDetails): RepairDetails => ({
  device: cleanStr(d.device, "The phone", 120), colour: cleanStr(d.colour, "The colour", 60), imei: cleanStr(d.imei, "The IMEI", 40), damage: chosen(d.damage, DAMAGE),
  problem: cleanStr(d.problem, "What is wrong", 1000), leftWith: withOther(chosen(d.leftWith, LEFT_WITH), cleanStr(Array.isArray(d.leftWith) ? otherLeft(d.leftWith.map(String)) : "", "What was left with it", 120)), warranty: WARRANTY.find((w) => w === d.warranty) ?? "NO", note: cleanStr(d.note, "The note", 1000), technician: cleanStr(d.technician, "The technician", 60),
});
function readTenders(given: unknown): TenderIn[] {
  if (!Array.isArray(given) || given.length > 10) throw new Error(RELOAD);
  return given.map((t: TenderIn) => {
    const amount = cleanNum(t.amount, "The amount");
    if (!isUuid(t.channelId) || (t.accountId && !isUuid(t.accountId))) throw new Error(RELOAD);
    if (amount < 0) throw new Error("The amount cannot be below zero.");
    return { channelId: t.channelId, amount, reference: t.reference ? cleanStr(t.reference, "The transaction ID", 80) : null, accountId: t.accountId || null };
  }).filter((t) => t.amount > 0);
}
function readCharge(c: RepairCharge): RepairCharge {
  if (!Array.isArray(c?.parts) || c.parts.length > 100 || c.parts.some((p) => !isUuid(p.itemId))) throw new Error(RELOAD);
  return { fee: cleanNum(c.fee, "The repair fee"), parts: c.parts.map((p) => ({ itemId: p.itemId.toLowerCase(), qty: cleanNum(p.qty, "The quantity"), price: cleanNum(p.price, "The price") })) };
}

/** Whose phone number this is, asked as it is typed. */
export async function repairCustomer(phone: string): Promise<{ id: string; name: string; code: string } | null> {
  const u = await requirePermission("pos.sell");
  const p = await partnerByPhone(sql, u.companyId, String(phone).slice(0, 40));
  return p && { id: p.id, name: p.name, code: p.code };
}

export type TakeInForm = RepairDetails & { id: string; locationId: string; partnerId: string | null; customer: { name: string; phone: string } | null; tenders: TenderIn[] };

export async function takeInAction(input: TakeInForm): Promise<{ id: string; no: string } | Refused> {
  const u = await requirePermission("pos.sell");
  try {
    if (!isUuid(input.id) || !isUuid(input.locationId) || (input.partnerId && !isUuid(input.partnerId))) return { error: RELOAD };
    if (input.customer && !can(u, "partners.manage")) return { error: "Only someone who may add customers can save a new one. Ask them, or use a customer you already have." };
    if (!(await repairPlaces(u)).some((p) => p.id === input.locationId)) return { error: "Phones are not taken in at this branch. Reload the page, or ask an administrator (Settings, Branches & warehouses)." };
    const tr = await serverT("pos"), tenders = readTenders(input.tenders);
    const made = await sql.begin((tx) => takeIn(tx, u, {
      ...readDetails(input), id: input.id, locationId: input.locationId, partnerId: input.partnerId, tenders,
      customer: input.customer && { name: cleanStr(input.customer.name, "The name", 120), phone: cleanStr(input.customer.phone, "The phone number", 40) },
    }, tr));
    refresh();
    return made;
  } catch (e) {
    return says(e);
  }
}

export async function editRepairAction(ticketId: string, d: RepairDetails): Promise<{ ok: true } | Refused> {
  const u = await requirePermission("pos.sell");
  try {
    await mine(u, ticketId);
    await sql.begin((tx) => editRepair(tx, u.companyId, ticketId, readDetails(d)));
    refresh();
    return { ok: true };
  } catch (e) {
    return says(e);
  }
}

export async function repairPart(ticketId: string, itemId: string): Promise<PartLine | null> {
  const u = await requirePermission("pos.sell");
  if (!isUuid(itemId)) return null;
  await mine(u, ticketId);
  return partFor(u.companyId, ticketId, itemId);
}

/** A price typed here is a price given away as much as one typed at the POS, so the same rule holds. Already agreed prices are not asked about again. */
async function mayCharge(u: SessionUser, ticketId: string, c: RepairCharge, at: { partnerId: string; locationId: string }) {
  if (sameCharge(await chargeOf(sql, ticketId), c)) return;
  const no = await priceProblem(u, u.companyId, c.parts.map((p) => ({ itemId: p.itemId, unitPrice: p.price })), at.partnerId, (ids) => priceFacts(u.companyId, ids, at.partnerId, at.locationId));
  if (no) throw new Error((await serverT("pos"))(no.key, no.values));
}

export type SettleForm = {
  key: string; ticketId: string;
  /** What the page has as the price, saved first when it changed. Null leaves it. */
  charge: RepairCharge | null;
  finish?: boolean; notRepaired?: boolean; technician?: string; take?: boolean; tenders: TenderIn[]; back?: TenderIn | null; dueDate?: string | null;
};

/** Everything the counter does to a repair after taking it in: its price, finishing it, money either way, handing it over. */
export async function settleRepairAction(input: SettleForm): Promise<{ no: string; invoice: { id: string; no: string } | null } | { done: true } | Refused> {
  const u = await requirePermission("pos.sell");
  try {
    if (!isUuid(input.key)) return { error: RELOAD };
    const at = await mine(u, input.ticketId);
    const tenders = readTenders(input.tenders), back = input.back ? readTenders([input.back])[0] ?? null : null;
    // Money out of the drawer is a refund here too, whoever takes the deposits.
    if (back && !can(u, "sales.return")) return { error: (await serverT("repairs"))("askRefund") };
    const charge = input.charge && readCharge(input.charge);
    const due = input.dueDate || null;
    if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) return { error: RELOAD };
    if (due && due < todayLocal()) return { error: "The day they will pay cannot be in the past." };
    if (charge) await mayCharge(u, input.ticketId, charge, at);
    const tr = await serverT("pos");
    const r = await once(u.companyId, input.key, async (tx) => {
      if (charge) await saveCharge(tx, u.companyId, input.ticketId, charge);
      return settleRepair(tx, u, { ticketId: input.ticketId, finish: !!input.finish, notRepaired: !!input.notRepaired, technician: input.technician === undefined ? undefined : cleanStr(input.technician, "The technician", 60), take: !!input.take, tenders, back, dueDate: due }, tr);
    });
    refresh();
    return r ? { no: r.no, invoice: r.invoice } : { done: true };
  } catch (e) {
    return says(e);
  }
}

export async function undoStepAction(ticketId: string): Promise<{ ok: true } | Refused> {
  const u = await requirePermission("pos.sell");
  try {
    await mine(u, ticketId);
    await sql.begin((tx) => undoStep(tx, u.companyId, ticketId));
    refresh();
    return { ok: true };
  } catch (e) {
    return says(e);
  }
}
