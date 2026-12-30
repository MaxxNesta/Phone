import { cache } from "react";
import { sql } from "./db";
import { todayLocal } from "./format";
import { can } from "./auth-core";
import { moneyAccounts } from "./courier-payables";
import type { requirePermission } from "./auth";
import type { BoardTools } from "@/components/parcel-table";

/** What the delivery pages' buttons need: carriers, tills and banks, and what the reader may do. */
export const boardTools = cache(async (user: Awaited<ReturnType<typeof requirePermission>>): Promise<BoardTools> => {
  const [drivers, couriers, accounts, [co]] = await Promise.all([
    sql`select id, name from driver where company_id = ${user.companyId} and is_active order by name`,
    sql`select id, name from business_partner where company_id = ${user.companyId} and is_courier and is_active order by name`,
    moneyAccounts(user.companyId),
    sql`select base_currency from company where id = ${user.companyId}`,
  ]);
  const label = (a: { id: string; code: string; name: string }) => ({ id: a.id, label: `${a.code} · ${a.name}` });
  return {
    drivers: drivers.map((d) => ({ id: d.id as string, name: d.name as string })), couriers: couriers.map((c) => ({ id: c.id as string, name: c.name as string })),
    banks: accounts.filter((a) => a.is_bank_account).map(label), tills: [...accounts.filter((a) => !a.is_bank_account), ...accounts.filter((a) => a.is_bank_account)].map(label),
    today: todayLocal(), currency: (co?.base_currency as string) ?? "MMK", canPost: can(user, "sales.post"), canAdjust: can(user, "inventory.manage"), canWriteOff: can(user, "documents.void"),
  };
});
