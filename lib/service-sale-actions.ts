"use server";

import { revalidatePath } from "next/cache";
import { requirePermission, type SessionUser } from "./auth";
import { allowedLocations, assertMyBranch } from "./branch-scope";
import { todayLocal } from "./format";
import { serverT } from "./i18n-server";
import { cleanNum, cleanStr, isUuid } from "./input";
import type { TenderIn } from "./payment-channels";
import { once } from "./repairs";
import { payForParts, saleLeft, SaleStop, sellToService, servicePairs, takePartsBack, type BackLine } from "./service-sales";

const RELOAD = "Could not read this. Reload the page and try again.";
export type Refused = { error: string; fix?: { label: string; href: string } };
const says = (e: unknown): Refused => ({ error: e instanceof Error ? e.message : String(e), ...(e instanceof SaleStop ? { fix: e.fix } : {}) });

function refresh() {
  for (const p of ["/sales/service", "/documents", "/repairs"]) revalidatePath(p, "layout");
  for (const p of ["/", "/inventory", "/items/stock", "/inventory/transfer", "/sales/reports"]) revalidatePath(p);
}

const readDay = (d: unknown) => {
  const day = String(d ?? "") || todayLocal();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new Error("Choose the day.");
  return day;
};
async function pairOf(companyId: string, serviceId: string) {
  const p = isUuid(serviceId) ? (await servicePairs(companyId)).find((x) => x.serviceId === serviceId.toLowerCase()) : null;
  if (!p) throw new Error("No branch buys its parts here. An administrator says which one does under Settings, Branches & warehouses.");
  return p;
}

/** The shop sells parts to Service. The price is read on the server, so none is taken from here. */
export async function sellToServiceAction(input: { key: string; serviceId: string; day: string; lines: { itemId: string; qty: number }[] }): Promise<{ id: string; no: string } | Refused> {
  const u = await requirePermission("pos.sell");
  try {
    if (!isUuid(input.key) || !Array.isArray(input.lines) || input.lines.length > 200 || input.lines.some((l) => !isUuid(l.itemId))) return { error: RELOAD };
    const p = await pairOf(u.companyId, input.serviceId);
    // Goods may be sold to the other branch, never taken out of it.
    await assertMyBranch(p.fromId);
    const day = readDay(input.day), lines = input.lines.map((l) => ({ itemId: l.itemId.toLowerCase(), qty: cleanNum(l.qty, "The quantity") }));
    const done = await once(u.companyId, input.key, (tx) => sellToService(tx, u, p, day, lines));
    if (!done) return { error: "This sale was saved already. It is in the list on Parts for Service." };
    refresh();
    return { id: done.id, no: done.docNo };
  } catch (e) { return says(e); }
}

const atEitherEnd = async (u: SessionUser, p: { fromId: string; toId: string }) => {
  const mine = await allowedLocations(u);
  if (mine && !mine.has(p.fromId) && !mine.has(p.toId)) throw new Error("That sale belongs to other branches.");
};

/** What of a sale can still come back. */
export async function saleLeftAction(serviceId: string, saleId: string): Promise<BackLine[]> {
  const u = await requirePermission("sales.return");
  const p = await pairOf(u.companyId, serviceId);
  await atEitherEnd(u, p);
  return isUuid(saleId) ? saleLeft(u.companyId, p, saleId) : [];
}

/** Parts of a sale come back, as a customer's do: a wrong part, or one too many. */
export async function takePartsBackAction(input: { key: string; serviceId: string; saleId: string; day: string; lines: { lineId: string; qty: number }[] }): Promise<{ no: string } | Refused> {
  const u = await requirePermission("sales.return");
  try {
    if (!isUuid(input.key) || !isUuid(input.saleId) || !Array.isArray(input.lines) || input.lines.length > 200 || input.lines.some((l) => !isUuid(l.lineId))) return { error: RELOAD };
    const p = await pairOf(u.companyId, input.serviceId);
    await atEitherEnd(u, p);
    const day = readDay(input.day), lines = input.lines.map((l) => ({ lineId: l.lineId.toLowerCase(), qty: cleanNum(l.qty, "The quantity") }));
    const done = await once(u.companyId, input.key, (tx) => takePartsBack(tx, u, p, input.saleId.toLowerCase(), day, lines));
    if (!done) return { error: "This was saved already. It is in the list." };
    refresh();
    return { no: done.docNo };
  } catch (e) { return says(e); }
}

/** Service pays the shop. Recorded by Service, or by someone over every branch: money is never taken out of another branch's drawer. */
export async function payForPartsAction(input: { key: string; serviceId: string; day: string; tenders: TenderIn[] }): Promise<{ no: string } | Refused> {
  const u = await requirePermission("sales.post");
  try {
    if (!isUuid(input.key) || !Array.isArray(input.tenders) || !input.tenders.length || input.tenders.length > 5) return { error: RELOAD };
    const p = await pairOf(u.companyId, input.serviceId);
    await assertMyBranch(p.toId);
    const day = readDay(input.day), tr = await serverT("pos"), tenders = input.tenders.map((t) => {
      if (!isUuid(t.channelId) || (t.accountId && !isUuid(t.accountId))) throw new Error(RELOAD);
      return { channelId: t.channelId, amount: cleanNum(t.amount, "The amount"), reference: t.reference ? cleanStr(t.reference, "The transaction ID", 80) : null, accountId: t.accountId || null };
    });
    const done = await once(u.companyId, input.key, (tx) => payForParts(tx, u, p, day, tenders, tr as never));
    if (!done) return { error: "This payment was saved already. It is in the list." };
    refresh();
    return { no: done.no };
  } catch (e) { return says(e); }
}
