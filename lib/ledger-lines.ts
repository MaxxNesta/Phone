"use server";

import { requirePermission } from "./auth";
import { getCompany } from "./queries";
import { scopedBranch } from "./branch-scope";
import { getPartnerLedger, type Side, type LedgerRow } from "./partner-ledger";

/**
 * One partner's ledger lines for the period, read when their row on the
 * outstanding summary is opened (2026-12-05): the same function, filters and
 * branch limit as the ledger page, so the band adds up to the row it opens
 * under. Read-only.
 */
export async function partnerLedgerLines(side: Side, partnerId: string, f: { from?: string; to?: string; branch?: string; voided?: boolean }):
  Promise<{ opening: number; rows: LedgerRow[]; closing: number } | null> {
  await requirePermission(side === "CUSTOMER" ? "sales.view" : "accounting.view");
  const company = await getCompany();
  if (!company || !/^[0-9a-f-]{36}$/i.test(partnerId)) return null;
  const [g] = await getPartnerLedger(company.id, side, {
    partnerIds: [partnerId], from: f.from || null, to: f.to || null,
    branchId: await scopedBranch(f.branch || null), showVoided: Boolean(f.voided),
  });
  return g ? { opening: g.opening, rows: g.rows, closing: g.closing } : { opening: 0, rows: [], closing: 0 };
}
