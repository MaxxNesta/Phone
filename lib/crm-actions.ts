"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { sql } from "./db";
import { requirePermission, can } from "./auth";
import { str } from "./input";
import { issueCrmCode } from "./crm-phone";
import { crmSettings } from "./crm";
import { getCompany } from "./queries";
import { crmOnly } from "./features";
import { asActor } from "./actor";
import { postOutsideReceipt } from "./posting";
import { nextWorkingDay, cleanHolidays } from "./crm-days";
import type { ActionResult } from "./actions";
import type { SessionUser } from "./auth-core";

/**
 * Customer follow-up actions (0254). Each asks for its permission first; the
 * crm.* permissions also check the add-on (lib/auth.ts requirePermission).
 * Money is never posted here: a payment a collector records waits until
 * someone who keeps the books has seen it, and the receipt is then made on
 * the usual receipt screen, through the posting engine.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY = /^\d{1,14}(\.\d{1,2})?$/;
const CHANNELS = ["CALL", "VIBER", "MESSENGER", "VISIT", "NOTE"];
const OUTCOMES = ["ANSWERED", "NO_ANSWER", "BUSY", "PROMISED", "WILL_ORDER", "NOT_INTERESTED", "WRONG_NUMBER"];
const METHODS = ["CASH", "KBZPAY", "WAVEPAY", "AYAPAY", "CBPAY", "BANK", "OTHER"];

/** A day for a follow-up, moved off holidays and (if chosen) Sundays to the next working day. */
async function working(co: string, d: string) {
  const s = await crmSettings(co);
  return nextWorkingDay(d, s.holidays, s.sunday_off);
}
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
async function shopToday() { const [{ d }] = await sql`select fn_shop_today()::text as d`; return d as string; }

/**
 * A contact or payment saved on a phone without internet (0258) carries its
 * own id and the time it happened. The id makes a resend harmless; the time is
 * kept when it is believable (the last 7 days, not ahead of now).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function offlineStamp(fd: FormData) {
  const clientId = str(fd, "client_id");
  const at = Date.parse(str(fd, "at"));
  const ok = Number.isFinite(at) && at <= Date.now() + 5 * 60_000 && at >= Date.now() - 7 * 86_400_000;
  return { clientId: UUID.test(clientId) ? clientId : null, at: ok ? new Date(at) : null };
}
const isDuplicate = (e: unknown) => (e as { code?: string })?.code === "23505";

const fail = (e: unknown): ActionResult => ({ error: e instanceof Error ? e.message : String(e) });
const touch = (partnerId?: string) => { revalidatePath("/crm", "layout"); if (partnerId) revalidatePath(`/crm/c/${partnerId}`); };

/** The customer, if it is this company's. */
async function customerOf(u: SessionUser, partnerId: string) {
  const [p] = await sql`select id, owner_user_id from business_partner where id = ${partnerId} and company_id = ${u.companyId} and is_customer`;
  if (!p) throw new Error("That customer is not in this company.");
  return p as { id: string; owner_user_id: string | null };
}
/** A follow-up of this company that this person may act on: their own, nobody's, or anyone's for a manager. */
async function followUpOf(u: SessionUser, id: string) {
  const [f] = await sql`select id, partner_id, owner_user_id, promise_id from crm_followup where id = ${id} and company_id = ${u.companyId} and done_at is null`;
  if (!f) throw new Error("That follow-up is already done.");
  if (f.owner_user_id && f.owner_user_id !== u.id && !can(u, "crm.manage")) throw new Error("This follow-up is someone else's. Ask a manager to give it to you.");
  return f as { id: string; partner_id: string; owner_user_id: string | null; promise_id: string | null };
}

/**
 * Log a call, chat, visit or note, and always the next step: a date for the
 * next follow-up, or "none" on purpose. "Promised to pay" also records the
 * promise (amount and day), checked later against real receipts.
 */
export async function logContact(_prev: unknown, fd: FormData): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const partnerId = str(fd, "partner_id");
    const p = await customerOf(u, partnerId);
    const channel = str(fd, "channel");
    const outcome = str(fd, "outcome") || null;
    const note = str(fd, "note", 2000) || null;
    const next = str(fd, "next");
    const followUpId = str(fd, "followup_id") || null;
    if (!CHANNELS.includes(channel)) return { error: "Pick how you were in touch." };
    if (channel !== "NOTE" && (!outcome || !OUTCOMES.includes(outcome))) return { error: "Pick what happened." };
    if (channel === "NOTE" && !note) return { error: "Write the note." };
    if (next !== "none" && !DATE.test(next)) return { error: "Pick when to follow up next, or “No follow-up needed”." };
    let promise: { amount: string; due: string } | null = null;
    if (outcome === "PROMISED") {
      const amount = str(fd, "promise_amount").replace(/,/g, "");
      const due = str(fd, "promise_date");
      if (!MONEY.test(amount) || Number(amount) <= 0) return { error: "Enter how much they promised." };
      if (!DATE.test(due)) return { error: "Pick the day they promised to pay by." };
      promise = { amount, due };
    }
    const { clientId, at } = offlineStamp(fd);
    if (clientId) {
      const [seen] = await sql`select 1 from crm_contact where company_id = ${u.companyId} and client_id = ${clientId}`;
      if (seen) return { ok: true };
    }
    // Sent late from a phone: the follow-up may have been done by someone else meanwhile.
    let closeId = followUpId;
    if (followUpId) {
      try { await followUpOf(u, followUpId); } catch (e) { if (!clientId) throw e; closeId = null; }
    }
    const nextDay = next === "none" ? null : await working(u.companyId, next);
    await sql.begin(async (tx) => {
      const [c] = await tx`insert into crm_contact (company_id, partner_id, channel, outcome, note, user_id, client_id, happened_at)
                           values (${u.companyId}, ${p.id}, ${channel}, ${outcome}, ${note}, ${u.id}, ${clientId}, ${at ?? sql`now()`}) returning id`;
      let promiseId: string | null = null;
      if (promise) {
        // A new promise replaces any still open: the customer's latest word counts.
        await tx`update crm_promise set status = 'CANCELLED', settled_at = now() where partner_id = ${p.id} and status = 'OPEN'`;
        const [pr] = await tx`insert into crm_promise (company_id, partner_id, amount, due_date, contact_id, created_by)
                              values (${u.companyId}, ${p.id}, ${promise.amount}, ${promise.due}, ${c.id}, ${u.id}) returning id`;
        promiseId = pr.id;
      }
      if (closeId) await tx`update crm_followup set done_at = now(), done_by = ${u.id}, contact_id = ${c.id} where id = ${closeId} and done_at is null`;
      if (nextDay) {
        await tx`insert into crm_followup (company_id, partner_id, kind, due_date, reason, owner_user_id, promise_id, created_by)
                 values (${u.companyId}, ${p.id}, ${promise ? "PROMISE" : "CALLBACK"}, ${nextDay},
                         ${promise ? `Promised ${Number(promise.amount).toLocaleString("en-US")} by this day` : note?.slice(0, 200) ?? null},
                         ${p.owner_user_id ?? u.id}, ${promiseId}, ${u.id})
                 on conflict do nothing`;
      }
    });
    touch(p.id);
    return { ok: true };
  } catch (e) { return isDuplicate(e) ? { ok: true } : fail(e); }
}

/** Move a follow-up to another day. */
export async function snoozeFollowUp(id: string, days: number): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const f = await followUpOf(u, id);
    const d = Math.max(1, Math.min(60, Math.round(days)));
    const [{ base }] = await sql`select greatest(due_date, fn_shop_today())::text as base from crm_followup where id = ${f.id}`;
    await sql`update crm_followup set due_date = ${await working(u.companyId, plusDays(base, d))} where id = ${f.id}`;
    touch(f.partner_id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** Give a follow-up to a teammate (managers), or take an unowned one. */
export async function giveFollowUp(id: string, userId: string): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const f = await followUpOf(u, id);
    if (userId !== u.id && !can(u, "crm.manage")) return { error: "Only a manager can give follow-ups to someone else." };
    const [t] = await sql`select id from app_user where id = ${userId} and company_id = ${u.companyId} and is_active`;
    if (!t) return { error: "That person is not in this company." };
    await sql`update crm_followup set owner_user_id = ${userId} where id = ${f.id}`;
    touch(f.partner_id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** A follow-up for a customer on a day, by hand. */
export async function addFollowUp(_prev: unknown, fd: FormData): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const p = await customerOf(u, str(fd, "partner_id"));
    const due = str(fd, "due");
    if (!DATE.test(due)) return { error: "Pick a day." };
    await sql`insert into crm_followup (company_id, partner_id, kind, due_date, reason, owner_user_id, created_by)
              values (${u.companyId}, ${p.id}, 'CALLBACK', ${await working(u.companyId, due)}, ${str(fd, "reason", 500) || null}, ${p.owner_user_id ?? u.id}, ${u.id})`;
    touch(p.id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** The note everyone reads before calling. */
export async function setPin(_prev: unknown, fd: FormData): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const p = await customerOf(u, str(fd, "partner_id"));
    await sql`update business_partner set crm_pin = ${str(fd, "pin", 300) || null} where id = ${p.id}`;
    touch(p.id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** Can't reach: no reminders, out of overdue totals and routes; nothing written off. */
export async function setPaused(partnerId: string, paused: boolean, note: string): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const p = await customerOf(u, partnerId);
    await sql`update business_partner set crm_paused_at = ${paused ? sql`now()` : null}, crm_pause_note = ${paused ? note.slice(0, 300) || null : null} where id = ${p.id}`;
    touch(p.id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** Who looks after customers: managers only. Open follow-ups move with them. */
export async function setOwner(partnerIds: string[], userId: string | null): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.manage");
    if (!partnerIds.length || partnerIds.length > 2000) return { error: "Pick the customers." };
    if (userId) {
      const [t] = await sql`select id from app_user where id = ${userId} and company_id = ${u.companyId} and is_active`;
      if (!t) return { error: "That person is not in this company." };
    }
    await sql.begin(async (tx) => {
      await tx`update business_partner set owner_user_id = ${userId} where company_id = ${u.companyId} and id = any(${partnerIds})`;
      await tx`update crm_followup set owner_user_id = ${userId} where company_id = ${u.companyId} and partner_id = any(${partnerIds}) and done_at is null`;
    });
    touch();
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** A follow-up for each customer in a list, for their owner, spread over the next days. */
export async function followUpMany(partnerIds: string[], reason: string): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.manage");
    if (!partnerIds.length || partnerIds.length > 500) return { error: "Pick up to 500 customers." };
    // Spread over the next five working days.
    const s = await crmSettings(u.companyId);
    const days: string[] = [];
    for (let d = nextWorkingDay(await shopToday(), s.holidays, s.sunday_off); days.length < 5; d = nextWorkingDay(plusDays(d, 1), s.holidays, s.sunday_off)) days.push(d);
    await sql`
      insert into crm_followup (company_id, partner_id, kind, due_date, reason, owner_user_id, created_by)
      select ${u.companyId}, bp.id, 'CALLBACK', (${days}::date[])[((row_number() over (order by bp.name) - 1) % 5) + 1], ${reason.slice(0, 200) || null}, bp.owner_user_id, ${u.id}
        from business_partner bp where bp.company_id = ${u.companyId} and bp.id = any(${partnerIds}) and bp.is_customer`;
    touch();
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** Money a collector says came in. Waits for a check before it counts. */
export async function recordPayment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.use");
    const p = await customerOf(u, str(fd, "partner_id"));
    const amount = str(fd, "amount").replace(/,/g, "");
    const method = str(fd, "method");
    if (!MONEY.test(amount) || Number(amount) <= 0) return { error: "Enter the amount received." };
    if (!METHODS.includes(method)) return { error: "Pick how it was paid." };
    const ref = str(fd, "reference", 80) || null;
    if (method !== "CASH" && !ref) return { error: "Enter the transaction ID from the slip, so the accountant can find it." };
    const { clientId, at } = offlineStamp(fd);
    await sql`insert into crm_payment (company_id, partner_id, amount, method, reference, note, received_by, client_id, received_at)
              values (${u.companyId}, ${p.id}, ${amount}, ${method}, ${ref}, ${str(fd, "note", 500) || null}, ${u.id}, ${clientId}, ${at ?? sql`now()`})
              on conflict (company_id, client_id) where client_id is not null do nothing`;
    touch(p.id);
    return { ok: true };
  } catch (e) { return isDuplicate(e) ? { ok: true } : fail(e); }
}

/** The accountant's tick: seen in the account (then make the receipt), or not found. */
export async function checkPayment(id: string, seen: boolean): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.payments.check");
    const company = await getCompany();
    // A CRM-only shop has no receipt screen: seen means it goes into the books
    // now, as a payment received outside (posting engine, oldest invoice first).
    if (seen && company && crmOnly(company)) {
      const done = await asActor(u.id, () => sql.begin(async (tx) => {
        const [m] = await tx`select partner_id, amount::float as amount, method, reference, received_at from crm_payment
                              where id = ${id} and company_id = ${u.companyId} and status = 'WAITING' for update`;
        if (!m) return null;
        const [loc] = await tx`select id from location where company_id = ${u.companyId} and (${u.branchId}::uuid is null or id = ${u.branchId}) order by created_at limit 1`;
        const [{ d }] = await tx`select (${m.received_at}::timestamptz at time zone 'Asia/Yangon')::date::text as d`;
        const r = await postOutsideReceipt({ companyId: u.companyId, partnerId: m.partner_id, locationId: loc.id, docDate: d, amount: m.amount,
          reference: m.reference, memo: `Payment received · ${String(m.method).toLowerCase()}` }, tx);
        await tx`update crm_payment set status = 'SEEN', checked_by = ${u.id}, checked_at = now(), receipt_document_id = ${r.id} where id = ${id}`;
        return m.partner_id as string;
      }));
      if (!done) return { error: "That payment was already checked." };
      touch(done);
      return { ok: true };
    }
    const [m] = await sql`update crm_payment set status = ${seen ? "SEEN" : "REJECTED"}, checked_by = ${u.id}, checked_at = now()
                           where id = ${id} and company_id = ${u.companyId} and status = 'WAITING' returning partner_id`;
    if (!m) return { error: "That payment was already checked." };
    touch(m.partner_id);
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** Collection steps, default credit term and the dollar reference rate. */
export async function saveCrmSettings(_prev: unknown, fd: FormData): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.manage");
    const steps = [...new Set(str(fd, "steps").split(/[\s,]+/).filter(Boolean).map(Number))].filter((n) => Number.isInteger(n) && n > 0 && n <= 365).sort((a, b) => a - b).slice(0, 6);
    const terms = Number(str(fd, "default_terms"));
    const rateS = str(fd, "usd_rate").replace(/,/g, "");
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) return { error: "Credit term is a number of days, 0 to 365." };
    if (rateS && !MONEY.test(rateS)) return { error: "The dollar rate is a number, like 4245." };
    const name = str(fd, "statement_name", 80) || null;
    const payTo = str(fd, "pay_to", 160) || null;
    const sunday = str(fd, "sunday_off") === "on";
    await sql`insert into crm_setting (company_id, steps, default_terms, usd_rate, statement_name, pay_to, sunday_off, updated_at)
              values (${u.companyId}, ${steps}, ${terms}, ${rateS || null}, ${name}, ${payTo}, ${sunday}, now())
              on conflict (company_id) do update set steps = excluded.steps, default_terms = excluded.default_terms, usd_rate = excluded.usd_rate,
                statement_name = excluded.statement_name, pay_to = excluded.pay_to, sunday_off = excluded.sunday_off, updated_at = now()`;
    touch();
    return { ok: true };
  } catch (e) { return fail(e); }
}

/** The holiday list: [{from, to, name}], replaced whole. */
export async function saveHolidays(list: unknown): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.manage");
    const clean = cleanHolidays(list);
    await sql`insert into crm_setting (company_id, holidays, updated_at) values (${u.companyId}, ${sql.json(clean as never)}, now())
              on conflict (company_id) do update set holidays = excluded.holidays, updated_at = now()`;
    touch();
    return { ok: true };
  } catch (e) { return fail(e); }
}

// ----------------------------------------------------------------- phones --

export type CrmCode = { ok: true; code: string; qr: string; payload: string; name: string } | { error: string };

/**
 * A ten-minute QR that signs a phone in as this person (the HR staff app's
 * pairing, 2026-11-30): the phone's camera opens /crm/pair with the code
 * after "#" (never sent in a request line), asks "Sign in as …?", and keeps
 * a device key so it can sign in again until a manager disconnects it.
 */
export async function issueCrmPhoneCode(userId: string): Promise<CrmCode> {
  try {
    const u = await requirePermission("crm.manage");
    const [t] = await sql`select id, name, role from app_user where id = ${userId} and company_id = ${u.companyId} and is_active`;
    if (!t) return { error: "Only an active login can connect a phone." };
    if (!can({ role: t.role }, "crm.use")) return { error: `${t.name}'s role has no follow-up access.` };
    const code = await issueCrmCode(u.companyId, userId, u.id);
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https");
    const payload = `${proto}://${host}/crm/pair#code=${code}`;
    const qr = await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { ok: true, code, qr, payload, name: t.name };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export async function revokeCrmPhone(deviceId: string): Promise<ActionResult> {
  try {
    const u = await requirePermission("crm.manage");
    const [d] = await sql`update crm_device set revoked_at = now() where id = ${deviceId} and company_id = ${u.companyId} and revoked_at is null returning user_id`;
    if (!d) return { error: "That phone is already disconnected." };
    // Its session ends too: a lost phone stops working at once (0255).
    await sql`delete from user_session where user_id = ${d.user_id} and token_hash = (select session_hash from crm_device where id = ${deviceId})`;
    touch();
    return { ok: true };
  } catch (e) { return fail(e); }
}
