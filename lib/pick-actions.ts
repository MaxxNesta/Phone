"use server";

/** Printing and cancelling a picking list (lib/pick-list.ts). Neither moves stock. */

import { revalidatePath } from "next/cache";
import { requirePermission } from "./auth";
import { assertMyBranch, myLocations, seenLocations } from "./branch-scope";
import { sql } from "./db";
import { str } from "./input";
import { makePickList } from "./pick-list";

const UUID = /^[0-9a-f-]{36}$/i;
const said = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

export async function printPickList(invoiceIds: string[]): Promise<{ error: string } | { id: string }> {
  const u = await requirePermission("sales.post");
  try {
    if (!Array.isArray(invoiceIds) || invoiceIds.length > 200 || !invoiceIds.every((x) => typeof x === "string" && UUID.test(x))) return { error: "Choose the invoices again: refresh the page." };
    const [seen, mine] = await Promise.all([seenLocations(), myLocations()]);
    const list = await sql.begin((tx) => makePickList(tx, { companyId: u.companyId, seen, mine: mine && [...mine], invoiceIds, userId: u.id }));
    revalidatePath("/sales/deliver/picking");
    return { id: list.id };
  } catch (e) { return said(e); }
}

export async function cancelPickList(_prev: unknown, fd: FormData): Promise<{ error: string } | { ok: true }> {
  const u = await requirePermission("sales.post");
  try {
    const id = str(fd, "id");
    const [list] = UUID.test(id) ? await sql`select location_id from pick_list where id = ${id} and company_id = ${u.companyId}` : [];
    if (!list) return { error: "That list no longer exists." };
    await assertMyBranch(list.location_id as string);
    await sql`update pick_list set cancelled_at = now(), cancelled_by = ${u.id} where id = ${id} and company_id = ${u.companyId} and cancelled_at is null`;
    revalidatePath("/sales/deliver/picking");
    return { ok: true };
  } catch (e) { return said(e); }
}
