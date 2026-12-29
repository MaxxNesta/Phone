"use server";

/** A transfer on the way, answered from the screens: counted in, came back, or lost. The rules live in lib/transfers.ts. */

import { revalidatePath } from "next/cache";
import { str } from "./input";
import { todayLocal } from "./format";
import { requirePermission } from "./auth";
import { sql } from "./db";
import { assertMyBranch } from "./branch-scope";
import { postOnce } from "./idempotency";
import { receiveTransfer, transferCameBack, transferLost } from "./transfers";

type Result = { error?: string; ok?: string } | null;

async function answer(fd: FormData, end: "to_location_id" | "location_id", run: (tx: Parameters<Parameters<typeof postOnce>[2]>[0], base: { companyId: string; transferId: string; docDate: string }) => Promise<{ id: string; docNo: string }>, ok: (docNo: string) => string): Promise<Result> {
  const u = await requirePermission("inventory.manage");
  try {
    const transferId = str(fd, "transfer_id");
    const [t] = await sql`select location_id, to_location_id from document where id = ${transferId} and company_id = ${u.companyId} and doc_type = 'STOCK_TRANSFER'`;
    if (!t) return { error: "That transfer no longer exists. Refresh the page." };
    // The branch that gets the goods counts them in; the one that sent them takes them back or loses them.
    await assertMyBranch(t[end] as string);
    const key = str(fd, "idempotency_key");
    const done = await postOnce(u.companyId, key && key.length <= 100 ? key : null, (tx) => run(tx, { companyId: u.companyId, transferId, docDate: str(fd, "doc_date") || todayLocal() }));
    for (const p of [`/documents/${transferId}`, "/inventory/transfer", "/items/stock", "/inventory/movements", "/inventory/phones"]) revalidatePath(p);
    return { ok: ok(done.docNo) };
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export async function confirmArrivalAction(_prev: Result, fd: FormData): Promise<Result> {
  let whole = true;
  return answer(fd, "to_location_id", async (tx, base) => {
    const lines = JSON.parse(str(fd, "lines") || "[]") as { lineId: string; qty: number; serials?: string[] }[];
    if (lines.some((l) => !Number.isFinite(Number(l.qty)) || Number(l.qty) < 0)) throw new Error("Enter each quantity as a number.");
    const r = await receiveTransfer(tx, { ...base, memo: str(fd, "memo") || null, lines: lines.map((l) => ({ lineId: String(l.lineId), qty: Number(l.qty), serials: (l.serials ?? []).map(String) })) });
    whole = r.whole;
    return r;
  }, (no) => whole ? `Arrived · ${no}` : `Counted in · ${no}. The rest is still on the way.`);
}

export async function cameBackAction(_prev: Result, fd: FormData): Promise<Result> {
  return answer(fd, "location_id", (tx, base) => transferCameBack(tx, { ...base, reason: str(fd, "reason") }), (no) => `Back on the shelf · ${no}`);
}

export async function lostOnWayAction(_prev: Result, fd: FormData): Promise<Result> {
  return answer(fd, "location_id", (tx, base) => transferLost(tx, { ...base, reason: str(fd, "reason") }), (no) => `Written off · ${no}`);
}
