"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { requirePermission } from "./auth";
import { sanitizeLabel } from "./label-config";

/** The shop's label setup: the size and what shows, for everyone who prints. */
export async function saveLabelConfig(input: unknown): Promise<{ ok?: string; error?: string }> {
  try {
    const u = await requirePermission("items.manage");
    const cfg = sanitizeLabel(input);
    await sql`update company set label_config = ${sql.json(cfg)} where id = ${u.companyId}`;
    revalidatePath("/items/labels");
    return { ok: "Saved as the shop's label." };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
