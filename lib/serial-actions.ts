"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "./auth";
import { addReceiptSerials } from "./posting";
import { redirect } from "next/navigation";

/**
 * Serials added to a posted receipt (2026-11-29): units of a product whose
 * serial is optional, received without one, given one later. Done by whoever
 * manages stock, as reporting a faulty unit is. One serial per line of the
 * box, or separated by commas or spaces.
 */
export async function addReceiptSerialsAction(_prev: unknown, fd: FormData): Promise<{ error: string } | void> {
  const user = await requirePermission("inventory.manage");
  const receiptId = String(fd.get("receipt_id") ?? "");
  const lines = fd.getAll("line_id").map(String).map((id) => ({
    receiptLineId: id,
    serials: String(fd.get(`serials_${id}`) ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean),
  }));
  let added = 0;
  try {
    added = (await addReceiptSerials({ companyId: user.companyId, receiptId, userId: user.id, lines })).added;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath(`/documents/${receiptId}`);
  revalidatePath("/inventory");
  // Back to the receipt with a one-shot confirmation, as the other actions do.
  redirect(`/documents/${receiptId}?toast=${encodeURIComponent(`${added} serial${added === 1 ? "" : "s"} added`)}`);
}
