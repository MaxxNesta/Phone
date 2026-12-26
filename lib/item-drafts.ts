import { sql } from "./db";
import type { VariantSeed } from "@/components/variant-picker";

/**
 * A new product someone started and has not finished (item_draft, 0263): the
 * form as it stood. Read by components/item-form.tsx to carry on where it was
 * left; nothing here is an item, so no stock, price or code query sees it.
 */
export type ItemDraftPayload = {
  v: 1;
  chain: string[];
  itemName: string;
  nameMy: string;
  /** Older drafts have none. */
  shortName?: string;
  brandId: string;
  baseUomId: string;
  salePrice: string;
  /** Where the shop also asks its Retail list (0263 drafts before 2026-12-26 have none). */
  retailPrice?: string;
  packs: { uomId: string; factor: number; price?: number | null; retailPrice?: number | null }[];
  stocked: boolean;
  hasVariants: boolean;
  showWarranty: boolean;
  trackOverride: { root: string; v: string } | null;
  codeMode: "model" | "manual";
  modelCode: string;
  manualCode: string;
  warrantyMonths: string;
  supplierWarrantyMonths: string;
  weightKg: string;
  tracksBatch: boolean;
  tracksExpiry: boolean;
  variants: VariantSeed | null;
};

export type ItemDraftRow = { id: string; name: string; category: string | null; by: string | null; updated_at: string };

/** Unfinished products, newest first — the "to finish" list on All products. */
export async function itemDrafts(companyId: string): Promise<ItemDraftRow[]> {
  return (await sql`
    select d.id, d.name, g.name as category, u.name as by, d.updated_at::text
      from item_draft d
      left join item_group g on g.id = d.item_group_id
      left join app_user u on u.id = d.created_by
     where d.company_id = ${companyId}
     order by d.updated_at desc
     limit 50`) as unknown as ItemDraftRow[];
}

/** One draft to carry on with, or null when it is gone (saved, deleted) or another company's. */
export async function itemDraft(companyId: string, id: string): Promise<{ id: string; payload: ItemDraftPayload } | null> {
  const [d] = await sql`select id, payload from item_draft where id = ${id} and company_id = ${companyId}`;
  if (!d) return null;
  // A payload stored as JSON text rather than an object (the first drafts on DEV, 2026-12-09) reads the same.
  let payload: unknown = d.payload;
  if (typeof payload === "string") { try { payload = JSON.parse(payload); } catch { payload = null; } }
  return payload && typeof payload === "object" ? { id: d.id as string, payload: payload as ItemDraftPayload } : null;
}
