"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { requirePermission, can } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { asActor } from "./actor";
import { classify, countState, expectedUnits, countItems, REASONS, type ScanKind, type SummaryRow } from "./stock-count";

/**
 * Stock counts (0261): the actions. Counting needs inventory.count; settling
 * (reopening, closing, marking a difference handled) needs inventory.manage,
 * the right that posts the adjustment anyway. Nothing here touches the
 * ledger: the count's differences are settled by the documents that do.
 */

const fail = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

async function openCount(id: string, perm: "inventory.count" | "inventory.manage" = "inventory.count") {
  const u = await requirePermission(perm);
  const [c] = await sql`select id, company_id, location_id, item_group_id, status, count_no from stock_count where id = ${id} and company_id = ${u.companyId}`;
  if (!c) throw new Error("That count is not in this company.");
  await assertMyBranch(c.location_id);
  return { u, c };
}

export async function startCount(_prev: unknown, fd: FormData): Promise<{ error: string }> {
  const u = await requirePermission("inventory.count");
  const loc = String(fd.get("location_id") ?? "");
  const group = String(fd.get("item_group_id") ?? "") || null;
  const [ok] = await sql`select 1 from location where id = ${loc} and company_id = ${u.companyId} and is_stock_location`;
  if (!ok) return { error: "Choose where to count." };
  try { await assertMyBranch(loc); } catch (e) { return fail(e); }
  if (group) {
    const [g] = await sql`select 1 from item_group where id = ${group} and company_id = ${u.companyId}`;
    if (!g) return { error: "Choose what to count." };
  }
  // Staff count blind unless they may settle stock; a manager may choose.
  const blind = can(u, "inventory.manage") ? fd.get("blind") === "on" : true;
  const id = await asActor(u.id, () => sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('stock_count:' || ${u.companyId}))`;
    const [{ n }] = await tx`select count(*)::int + 1 as n from stock_count where company_id = ${u.companyId}`;
    const [c] = await tx`insert into stock_count (company_id, count_no, location_id, item_group_id, blind, started_by)
                         values (${u.companyId}, ${`SC-${String(n).padStart(4, "0")}`}, ${loc}, ${group}, ${blind}, ${u.id}) returning id`;
    return c.id as string;
  }));
  revalidatePath("/inventory/counts");
  redirect(`/inventory/counts/${id}`);
}

export type ScanIn = { clientId: string; value: string; at: string; qty?: number; itemId?: string };
export type ScanOut = { clientId: string; kind: ScanKind; itemId: string | null; serial: string | null; qty: number; note: string | null };

/**
 * Scans from one phone, sent together (and again after no signal: the
 * client id makes a resend harmless). A +/− on an untracked product comes as
 * a QTY scan with its own quantity and product. Each scan is judged here.
 */
export async function sendScans(countId: string, scans: ScanIn[]): Promise<{ ok: true; results: ScanOut[]; state: Awaited<ReturnType<typeof countState>> } | { error: string }> {
  try {
    const { u, c } = await openCount(countId);
    if (c.status !== "OPEN") return { error: `${c.count_no} was already sent; scans are closed.` };
    const results: ScanOut[] = [];
    for (const s of scans.slice(0, 500)) {
      const value = String(s.value ?? "").trim().slice(0, 64);
      const clientId = String(s.clientId ?? "").slice(0, 64);
      if (!clientId || (!value && !s.itemId)) continue;
      let r: Omit<ScanOut, "clientId">;
      if (s.itemId && typeof s.qty === "number" && Number.isFinite(s.qty)) {
        // A +/− from the screen: only an untracked product in this count's scope.
        const [it] = await sql`select i.id from item i where i.id = ${s.itemId} and i.company_id = ${u.companyId} and not i.tracks_serial`;
        if (!it) continue;
        r = { kind: "QTY", itemId: it.id, serial: null, qty: Math.max(-9999, Math.min(9999, Math.trunc(s.qty))), note: null };
      } else {
        r = await classify(u.companyId, c as never, value);
      }
      const at = Number.isNaN(Date.parse(s.at)) ? new Date() : new Date(Math.min(Date.parse(s.at), Date.now()));
      await sql`insert into stock_count_scan (count_id, company_id, value, kind, item_id, serial, qty, user_id, scanned_at, client_id)
                values (${countId}, ${u.companyId}, ${value || r.itemId}, ${r.kind}, ${r.itemId}, ${r.serial}, ${r.qty}, ${u.id}, ${at}, ${clientId})
                on conflict (count_id, client_id) do nothing`;
      results.push({ clientId, ...r });
    }
    return { ok: true, results, state: await countState(countId) };
  } catch (e) { return fail(e); }
}

export async function readCount(countId: string) {
  try {
    await openCount(countId);
    return { ok: true as const, state: await countState(countId) };
  } catch (e) { return fail(e); }
}

/**
 * Finished: the books as they are now against everything counted. A phone
 * sold while the count ran is no longer expected, so its scan is ignored; a
 * unit moved here meanwhile counts as found. The differences are written down.
 */
export async function sendCount(countId: string, note: string) {
  try {
    const { u, c } = await openCount(countId);
    if (c.status !== "OPEN") return { error: `${c.count_no} was already sent.` };
    const [expected, items, scans] = await Promise.all([
      expectedUnits(u.companyId, c.location_id, c.item_group_id),
      countItems(u.companyId, c.location_id, c.item_group_id),
      sql`select kind, item_id, serial, value, sum(qty)::float as qty from stock_count_scan where count_id = ${countId} group by kind, item_id, serial, value`,
    ]);
    const exp = new Map(expected.map((x) => [x.serial, x]));
    const found = new Set(scans.filter((s) => s.kind === "FOUND" && exp.has(s.serial)).map((s) => s.serial as string));
    // Extras, judged again now: one moved here since counts as found.
    const extraSerials = [...new Set(scans.filter((s) => s.kind === "ELSEWHERE" || s.kind === "UNKNOWN").map((s) => (s.serial ?? s.value) as string))];
    const extras: { serial: string; itemId: string | null; bookedAt: string | null }[] = [];
    const notHere = extraSerials.filter((s) => !exp.has(s));
    for (const s of extraSerials) if (exp.has(s)) found.add(s);
    const units = notHere.length ? await sql`select distinct on (imei) imei, item_id, location_id, status from v_stock_serial
                                              where company_id = ${u.companyId} and imei = any(${notHere}) order by imei, (status = 'IN_STOCK') desc` : [];
    const unitBy = new Map(units.map((x) => [x.imei as string, x]));
    for (const serial of notHere) {
      const un = unitBy.get(serial);
      extras.push({ serial, itemId: un?.item_id ?? null, bookedAt: un?.status === "IN_STOCK" ? un.location_id : null });
    }
    const qtyBy = new Map<string, number>();
    for (const s of scans) if (s.kind === "QTY" && s.item_id) qtyBy.set(s.item_id, (qtyBy.get(s.item_id) ?? 0) + Number(s.qty));

    const lines: { item_id: string | null; serial: string | null; kind: string; qty: number; unit_cost: number | null; booked_at: string | null; reason: string }[] = [];
    for (const x of expected) if (!found.has(x.serial)) lines.push({ item_id: x.item_id, serial: x.serial, kind: "MISSING", qty: -1, unit_cost: x.cost, booked_at: null, reason: REASONS.MISSING[0] });
    for (const x of extras) lines.push({ item_id: x.itemId, serial: x.serial, kind: "EXTRA", qty: 1, unit_cost: null, booked_at: x.bookedAt,
                                         reason: x.bookedAt ? REASONS.EXTRA_ELSEWHERE[0] : REASONS.EXTRA_HERE[0] });
    const summary: SummaryRow[] = [];
    for (const it of items) {
      if (it.serial) {
        const system = expected.filter((x) => x.item_id === it.id).length;
        const counted = expected.filter((x) => x.item_id === it.id && found.has(x.serial)).length + extras.filter((x) => x.itemId === it.id).length;
        if (system || counted) summary.push({ item_id: it.id, name: it.name, model: it.model, serial: true, system, counted, cost: it.cost || (expected.find((x) => x.item_id === it.id)?.cost ?? 0) });
      } else {
        const counted = Math.max(0, qtyBy.get(it.id) ?? 0);
        if (!it.system && !counted) continue;
        summary.push({ item_id: it.id, name: it.name, model: it.model, serial: false, system: it.system, counted, cost: it.cost });
        const d = counted - it.system;
        if (d < 0) lines.push({ item_id: it.id, serial: null, kind: "SHORT", qty: d, unit_cost: it.cost, booked_at: null, reason: REASONS.SHORT[0] });
        if (d > 0) lines.push({ item_id: it.id, serial: null, kind: "OVER", qty: d, unit_cost: it.cost || null, booked_at: null, reason: REASONS.OVER[0] });
      }
    }
    // Phones found here that the books keep somewhere else, or nowhere, have no row yet.
    const stray = [...new Set(extras.map((x) => x.itemId).filter((id): id is string => !!id && !summary.some((r) => r.item_id === id)))];
    if (stray.length) {
      const names = await sql`select i.id, i.name, coalesce(p.name, i.name) as model from item i left join item p on p.id = i.parent_item_id where i.id = any(${stray}::uuid[])`;
      for (const n of names) summary.push({ item_id: n.id, name: n.name, model: n.model, serial: true, system: 0, counted: extras.filter((x) => x.itemId === n.id).length, cost: 0 });
    }
    const unknown = extras.filter((x) => !x.itemId).length;
    if (unknown) summary.push({ item_id: "", name: "Not in the books", model: "Not in the books", serial: true, system: 0, counted: unknown, cost: 0 });

    await asActor(u.id, () => sql.begin(async (tx) => {
      const [locked] = await tx`select status from stock_count where id = ${countId} for update`;
      if (locked.status !== "OPEN") throw new Error(`${c.count_no} was already sent.`);
      // One statement for every difference, a thousand at a time.
      for (let i = 0; i < lines.length; i += 1000) {
        await tx`insert into stock_count_line ${tx(lines.slice(i, i + 1000).map((l) => ({ ...l, count_id: countId, company_id: u.companyId })),
          "count_id", "company_id", "item_id", "serial", "kind", "qty", "unit_cost", "booked_at", "reason")}`;
      }
      await tx`update stock_count set status = 'SENT', sent_by = ${u.id}, sent_at = now(), note = ${note.trim().slice(0, 500) || null},
                 summary = ${tx.json(summary as never)} where id = ${countId}`;
    }));
    revalidatePath("/inventory/counts");
    return { ok: true as const };
  } catch (e) { return fail(e); }
}

/** What is to be done about one difference. Counters may suggest it; anyone counting may change it until it is settled. */
export async function setReason(countId: string, lineId: string, reason: string) {
  try {
    const { u, c } = await openCount(countId);
    if (c.status !== "SENT") return { error: "Reasons are chosen once the count is sent and before it is closed." };
    const [l] = await sql`select kind, booked_at, resolved_document_id, handled_at from stock_count_line where id = ${lineId} and count_id = ${countId}`;
    if (!l) return { error: "That line is not in this count." };
    if (l.resolved_document_id || l.handled_at) return { error: "This difference is already settled." };
    const fit = l.kind === "EXTRA" ? (l.booked_at ? REASONS.EXTRA_ELSEWHERE : REASONS.EXTRA_HERE) : REASONS[l.kind as "MISSING" | "SHORT" | "OVER"];
    if (!fit.includes(reason)) return { error: "That reason does not fit this difference." };
    await asActor(u.id, () => sql`update stock_count_line set reason = ${reason} where id = ${lineId}`);
    revalidatePath(`/inventory/counts/${countId}`);
    return { ok: true as const };
  } catch (e) { return fail(e); }
}

/** Sold, moved, at repair or bought-not-entered differences are settled by their own documents; a manager ticks them handled. */
export async function markHandled(countId: string, lineIds: string[]) {
  try {
    const { u, c } = await openCount(countId, "inventory.manage");
    if (c.status !== "SENT") return { error: "Only a sent count is settled." };
    await asActor(u.id, () => sql`update stock_count_line set handled_by = ${u.id}, handled_at = now()
                                    where count_id = ${countId} and id = any(${lineIds}::uuid[]) and resolved_document_id is null and handled_at is null
                                      and reason in ('SOLD', 'MOVED', 'REPAIR', 'PURCHASE')`);
    revalidatePath(`/inventory/counts/${countId}`);
    return { ok: true as const };
  } catch (e) { return fail(e); }
}

/** Back to counting: its differences are dropped (none may be settled yet) and scanning goes on. */
export async function reopenCount(countId: string) {
  try {
    const { u, c } = await openCount(countId, "inventory.manage");
    if (c.status !== "SENT") return { error: "Only a sent count can be counted again." };
    const [done] = await sql`select 1 from stock_count_line where count_id = ${countId} and (resolved_document_id is not null or handled_at is not null) limit 1`;
    if (done) return { error: "Some differences are already settled. Close this count and start a new one instead." };
    await asActor(u.id, () => sql.begin(async (tx) => {
      await tx`delete from stock_count_line where count_id = ${countId}`;
      await tx`update stock_count set status = 'OPEN', sent_by = null, sent_at = null, summary = null where id = ${countId}`;
    }));
    revalidatePath(`/inventory/counts/${countId}`);
    return { ok: true as const };
  } catch (e) { return fail(e); }
}

export async function closeCount(countId: string) {
  try {
    const { u, c } = await openCount(countId, "inventory.manage");
    if (c.status === "CLOSED") return { ok: true as const };
    if (c.status !== "SENT") return { error: "Send the count before closing it." };
    await asActor(u.id, () => sql`update stock_count set status = 'CLOSED', closed_by = ${u.id}, closed_at = now() where id = ${countId}`);
    revalidatePath("/inventory/counts");
    revalidatePath(`/inventory/counts/${countId}`);
    return { ok: true as const };
  } catch (e) { return fail(e); }
}
