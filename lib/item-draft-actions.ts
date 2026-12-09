"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { requirePermission } from "./auth";
import { cleanStr, isUuid } from "./input";
import type { ActionResult } from "./actions";

/** A draft is a form, not a catalogue: a few kilobytes. Anything near this is not one. */
const DRAFT_MAX = 200_000;

/**
 * Keeps the new-product form as it stands (item_draft, 0263), so it can be
 * finished later from All products. Saving again updates the same draft.
 *
 * The payload comes from the browser and is only ever read back into that
 * same form; saving the product itself still goes through createItem and
 * every check there. Here it is bounded, its name cleaned for the list, and
 * the category kept only if it is this company's.
 */
export async function saveItemDraft(input: { id?: string | null; payload: unknown }): Promise<ActionResult> {
  const me = await requirePermission("items.manage");
  try {
    const p = input?.payload;
    if (!p || typeof p !== "object" || Array.isArray(p)) return { error: "Nothing to keep in this draft." };
    const json = JSON.stringify(p);
    if (json.length > DRAFT_MAX) return { error: "This draft is too large to keep." };

    const raw = p as { itemName?: unknown; chain?: unknown };
    let name = "";
    try { name = cleanStr(raw.itemName, "name", 200); } catch { name = String(raw.itemName ?? "").slice(0, 200); }
    const chain = Array.isArray(raw.chain) ? raw.chain.filter(isUuid) : [];
    const last = chain.length ? chain[chain.length - 1] : null;
    const [group] = last
      ? await sql`select id from item_group where id = ${last} and company_id = ${me.companyId}`
      : [];
    const groupId = (group?.id as string | undefined) ?? null;

    if (input.id && isUuid(input.id)) {
      const [row] = await sql`
        update item_draft set name = ${name}, item_group_id = ${groupId}, payload = ${sql.json(p as never)}, updated_at = now()
         where id = ${input.id} and company_id = ${me.companyId}
        returning id`;
      if (row) { revalidatePath("/products"); return { ok: true, draftId: row.id as string }; }
      // Gone meanwhile (saved or deleted elsewhere): keep this one as a new draft.
    }
    const [row] = await sql`
      insert into item_draft (company_id, name, item_group_id, payload, created_by)
      values (${me.companyId}, ${name}, ${groupId}, ${sql.json(p as never)}, ${me.id})
      returning id`;
    revalidatePath("/products");
    return { ok: true, draftId: row.id as string };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Throws an unfinished product away. Nothing else refers to a draft, so nothing else changes. */
export async function deleteItemDraft(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const me = await requirePermission("items.manage");
  const id = String(fd.get("id") ?? "");
  if (!isUuid(id)) return { error: "That draft could not be found." };
  await sql`delete from item_draft where id = ${id} and company_id = ${me.companyId}`;
  revalidatePath("/products");
  return { ok: true };
}
