"use server";

/**
 * Cash on delivery from the screens (0233): dispatch, the doorstep handover,
 * a partial payment, not home, refused, the return scanned back in, a credit
 * dispatch confirmed delivered, and the cashier receiving a driver's cash.
 * Each checks the branch and calls lib/cod.ts, where the rules live.
 */

import { revalidatePath } from "next/cache";
import { str } from "./input";
import { todayLocal } from "./format";
import { requirePermission } from "./auth";
import { sql } from "./db";
import { assertMyBranch, myLocations } from "./branch-scope";
import { postOnce } from "./idempotency";
import {
  confirmHandover, confirmReceived, lostInTransit, parcel, receiveFromDriver, receiveReturn, recordDeposit, refused, type Payment,
} from "./cod";
import { remitCourier } from "./cod-couriers";
import { markDelivered, sendGoods, tryAgain, tryFailed } from "./send-goods";

type Result = { error?: string; ok?: string } | null;
const fail = (e: unknown): Result => ({ error: e instanceof Error ? e.message : String(e) });
const key = (fd: FormData) => { const k = str(fd, "idempotency_key"); return k && k.length <= 100 ? k : null; };

function refresh(...ids: (string | null | undefined)[]) {
  for (const id of ids) if (id) revalidatePath(`/documents/${id}`);
  revalidatePath("/receivables");
  revalidatePath("/receivables/drivers");
  revalidatePath("/receivables/couriers");
  revalidatePath("/sales/deliver");
  revalidatePath("/sales/deliver/parcels");
  revalidatePath("/sales/deliver/picking");
  revalidatePath("/sales/invoices");
}

/** "D:<driver>", "C:<courier>" or "PICKUP", as the form sends it. */
function collector(fd: FormData) {
  const v = str(fd, "collector");
  return { driverId: v.startsWith("D:") ? v.slice(2) : null, courierId: v.startsWith("C:") ? v.slice(2) : null, pickup: v === "PICKUP" };
}

function payment(fd: FormData): Payment {
  const to = (["DRIVER", "ACCOUNT", "COURIER"] as const).find((t) => t === str(fd, "pay_to")) ?? "DRIVER";
  const amount = Number(str(fd, "amount") || 0);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter the amount as a number.");
  return { to, amount, accountId: str(fd, "account_id") || null, verified: fd.get("verified") !== null, reference: str(fd, "reference") || null };
}

async function parcelInBranch(companyId: string, parcelId: string) {
  const p = await parcel(parcelId);
  if (!p) throw new Error("That delivery no longer exists. Refresh the page.");
  const [i] = await sql`select company_id from document where id = ${p.invoiceId}`;
  if (i?.company_id !== companyId) throw new Error("That delivery no longer exists. Refresh the page.");
  await assertMyBranch(p.warehouseId);
  return p;
}

/** The quantities typed on a send or received dialog. */
function typedLines(fd: FormData) {
  const lines = JSON.parse(str(fd, "lines") || "[]") as { lineId: string; qty: number; serials?: string[] }[];
  if (lines.some((l) => !Number.isFinite(Number(l.qty)) || Number(l.qty) < 0)) throw new Error("Enter each quantity as a number.");
  return lines.map((l) => ({ lineId: String(l.lineId), qty: Number(l.qty), serials: (l.serials ?? []).map(String) }));
}

/** One invoice's goods out with a driver or courier, some of them or all: cash on delivery, paid or on credit. */
export async function sendGoodsAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const invoiceId = str(fd, "invoice_id");
    const [inv] = await sql`select location_id from document where id = ${invoiceId} and company_id = ${u.companyId}`;
    if (!inv) return { error: "That invoice no longer exists." };
    await assertMyBranch(inv.location_id as string);
    const lines = typedLines(fd);
    if (!lines.some((l) => l.qty > 0)) return { error: "Nothing is chosen to send. Enter how many go out on at least one line." };
    const by = collector(fd);
    const t = await postOnce(u.companyId, key(fd), (tx) => sendGoods(tx, {
      companyId: u.companyId, invoiceId, docDate: str(fd, "doc_date") || todayLocal(), by, userId: u.id, lines,
    }));
    refresh(invoiceId);
    return { ok: by.pickup ? `Picked up · ${t.docNo}` : `Sent · ${t.docNo}` };
  } catch (e) { return fail(e); }
}

/** Several invoices, everything left on each, with one driver or courier. All of them go or none does. */
export async function sendManyAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const ids = [...new Set(fd.getAll("invoice_id").map(String))].slice(0, 50);
    if (!ids.length) return { error: "Tap the deliveries to send first." };
    const by = collector(fd);
    if (!by.driverId && !by.courierId) return { error: "Choose who carries them." };
    const found = await sql`select id, doc_no, location_id from document where id = any(${ids}::uuid[]) and company_id = ${u.companyId}`;
    if (found.length !== ids.length) return { error: "One of those invoices no longer exists. Refresh the page." };
    await assertMyBranch(...found.map((d) => d.location_id as string));
    await postOnce(u.companyId, key(fd), async (tx) => {
      let last = { id: "", docNo: "" };
      for (const id of ids) {
        try { last = await sendGoods(tx, { companyId: u.companyId, invoiceId: id, docDate: todayLocal(), by, userId: u.id }); }
        catch (e) { throw new Error(`${found.find((d) => d.id === id)?.doc_no}: ${e instanceof Error ? e.message : String(e)} Nothing was sent.`); }
      }
      return last;
    });
    refresh(...ids);
    return { ok: ids.length === 1 ? "1 delivery sent" : `${ids.length} deliveries sent` };
  } catch (e) { return fail(e); }
}

/** The parcel or delivery asked for, checked against the reader's branch: its invoice and its warehouse. */
async function carriedInBranch(companyId: string, id: string) {
  const [d] = await sql`select source_document_id, location_id from document where id = ${id} and company_id = ${companyId}`;
  if (!d) throw new Error("That delivery no longer exists.");
  await assertMyBranch(d.location_id as string);
  return d.source_document_id as string | null;
}

export async function sendAgainAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const id = str(fd, "parcel_id");
    const invoiceId = await carriedInBranch(u.companyId, id);
    await tryAgain({ companyId: u.companyId, id, userId: u.id });
    refresh(invoiceId, id);
    return { ok: "Out again" };
  } catch (e) { return fail(e); }
}

export async function handoverAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    const pay = payment(fd);
    const done = await postOnce(u.companyId, key(fd), async (tx) => {
      const r = await confirmHandover(tx, { companyId: u.companyId, parcelId: p.id, docDate: str(fd, "doc_date") || todayLocal(), payment: pay, userId: u.id });
      return { id: r.delivery.id, docNo: r.delivery.docNo };
    });
    refresh(p.invoiceId);
    return { ok: done.repeated ? `Already delivered · ${done.docNo}` : `Paid and delivered · ${done.docNo}` };
  } catch (e) { return fail(e); }
}

/** The customer has it, all or part: the sale and its cost post on the day it was received (0300). */
export async function receivedAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    const lines = typedLines(fd);
    let whole = true;
    const done = await postOnce(u.companyId, key(fd), async (tx) => {
      const r = await confirmReceived(tx, { companyId: u.companyId, parcelId: p.id, docDate: str(fd, "doc_date") || todayLocal(), lines, userId: u.id });
      whole = r.whole;
      return { id: r.id, docNo: r.docNo };
    });
    refresh(p.invoiceId, p.id);
    return { ok: done.repeated ? `Already delivered · ${done.docNo}` : whole ? `Delivered · ${done.docNo}` : `Part delivered · ${done.docNo}. The rest is still on the way.` };
  } catch (e) { return fail(e); }
}

export async function depositAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    const pay = payment(fd);
    const r = await postOnce(u.companyId, key(fd), (tx) => recordDeposit(tx, { companyId: u.companyId, parcelId: p.id, docDate: str(fd, "doc_date") || todayLocal(), payment: pay }));
    refresh(p.invoiceId);
    return { ok: `Partial payment kept as a deposit · ${r.docNo}` };
  } catch (e) { return fail(e); }
}

export async function notHomeAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const id = str(fd, "parcel_id");
    const invoiceId = await carriedInBranch(u.companyId, id);
    await tryFailed({ companyId: u.companyId, id, reason: str(fd, "reason"), retryOn: str(fd, "retry_on") || null, userId: u.id });
    refresh(invoiceId, id);
    return { ok: "Not home · kept for another try" };
  } catch (e) { return fail(e); }
}

export async function refusedAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    await sql.begin((tx) => refused(tx, { companyId: u.companyId, parcelId: p.id, reason: str(fd, "reason"), userId: u.id }));
    refresh(p.invoiceId);
    return { ok: "Refused · coming back to the shop" };
  } catch (e) { return fail(e); }
}

export async function receiveReturnAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    const scanned = str(fd, "scanned").split(/[\s,]+/).filter(Boolean);
    const counted = Object.fromEntries([...fd.keys()].filter((k) => k.startsWith("count_"))
      .map((k) => [k.slice(6), Number(str(fd, k))]));
    const t = await postOnce(u.companyId, key(fd), (tx) => receiveReturn(tx, { companyId: u.companyId, parcelId: p.id, docDate: str(fd, "doc_date") || todayLocal(), scanned, counted, userId: u.id }));
    refresh(p.invoiceId);
    return { ok: `Back in stock · ${t.docNo}` };
  } catch (e) { return fail(e); }
}

/** A credit sale's delivery reached the customer: the one event that says so. */
export async function confirmDeliveredAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const id = str(fd, "delivery_id");
    const [d] = await sql`
      select d.id, d.source_document_id, d.location_id, d.status from document d
       where d.id = ${id} and d.company_id = ${u.companyId} and d.doc_type = 'DELIVERY'`;
    if (!d || d.status !== "POSTED") return { error: "That delivery is not posted." };
    await assertMyBranch(d.location_id as string);
    await markDelivered({ companyId: u.companyId, id: d.id as string, userId: u.id });
    refresh(d.source_document_id as string, d.id as string);
    return { ok: "Delivered" };
  } catch (e) { return fail(e); }
}

export async function receiveFromDriverAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("sales.post");
  try {
    const locationId = str(fd, "location_id") || null;
    await assertMyBranch(locationId);
    const counted = Number(str(fd, "counted") || 0);
    if (!Number.isFinite(counted)) return { error: "Enter the cash counted as a number." };
    const receiptIds = fd.getAll("receipt_id").map(String);
    const at = await sql`select location_id from document where id = any(${receiptIds}::uuid[]) and company_id = ${u.companyId}`;
    await assertMyBranch(...at.map((d) => d.location_id as string));
    const mine = await myLocations();
    const v = await postOnce(u.companyId, key(fd), (tx) => receiveFromDriver({
      mine: mine && [...mine], companyId: u.companyId, driverId: str(fd, "driver_id"), docDate: str(fd, "doc_date") || todayLocal(), locationId,
      tillAccountId: str(fd, "till_account_id"), counted, receiptIds, memo: str(fd, "memo") || null,
    }, tx));
    refresh();
    return { ok: `Delivered · ${v.docNo}` };
  } catch (e) { return fail(e); }
}

/**
 * Cash stolen or lost with a driver or courier (0301). For managers and
 * admins, whoever may void a posted document: a driver must not be able to
 * write off the cash they hold.
 */
export async function cashLostAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("documents.void");
  try {
    const locationId = str(fd, "location_id") || null;
    await assertMyBranch(locationId);
    const amount = Number(str(fd, "amount") || 0);
    if (!Number.isFinite(amount)) return { error: "Enter how much was stolen or lost." };
    const receiptIds = fd.getAll("receipt_id").map(String);
    const at = await sql`select location_id from document where id = any(${receiptIds}::uuid[]) and company_id = ${u.companyId}`;
    await assertMyBranch(...at.map((d) => d.location_id as string));
    const locations = await myLocations(), reason = str(fd, "reason");
    const base = { mine: locations && [...locations], companyId: u.companyId, docDate: str(fd, "doc_date") || todayLocal(), locationId };
    const courierId = str(fd, "courier_id"), bearer = str(fd, "bearer");
    if (!courierId && bearer !== "SHOP" && bearer !== "CARRIER") return { error: "Choose who pays for it: the company or the driver." };
    const v = await postOnce(u.companyId, key(fd), (tx) => courierId
      ? remitCourier({ ...base, courierId, moneyAccountId: "", received: amount, fee: 0, collectParcelIds: [], lostReason: reason }, tx)
      : receiveFromDriver({ ...base, driverId: str(fd, "driver_id"), tillAccountId: "", counted: amount, receiptIds,
          lost: { reason, bearer: bearer as "SHOP" | "CARRIER" } }, tx));
    refresh();
    return { ok: `Saved · ${v.docNo}` };
  } catch (e) { return fail(e); }
}

/** Lost in transit (0235): a stock loss, so it is for whoever may adjust stock. */
export async function lostInTransitAction(_prev: Result, fd: FormData): Promise<Result> {
  const u = await requirePermission("inventory.manage");
  try {
    const p = await parcelInBranch(u.companyId, str(fd, "parcel_id"));
    const bearer = str(fd, "bearer") === "CARRIER" ? "CARRIER" as const : "SHOP" as const;
    const adj = await postOnce(u.companyId, key(fd), (tx) => lostInTransit(tx, {
      companyId: u.companyId, parcelId: p.id, docDate: str(fd, "doc_date") || todayLocal(),
      reason: str(fd, "reason"), bearer, userId: u.id }));
    refresh(p.invoiceId);
    return { ok: `Written off · ${adj.docNo}` };
  } catch (e) { return fail(e); }
}
