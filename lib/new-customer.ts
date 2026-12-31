import type { Sql, TransactionSql } from "postgres";

export class PhoneTaken extends Error { constructor(readonly use: { id: string; name: string }, phone: string) { super(`${phone} already belongs to ${use.name}. Use that customer, or type another number.`); } }

export type KnownPhone = { id: string; code: string; name: string; isCustomer: boolean; isActive: boolean; atCost: boolean };
/** Whose number this is, customers first. 09 400…, 9 400… and +95 9 400… are one number. */
export async function partnerByPhone(db: Sql | TransactionSql, companyId: string, phone: string): Promise<KnownPhone | null> {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6) return null;
  const [p] = await db`
    select id, code, name, is_customer as "isCustomer", is_active as "isActive", at_cost as "atCost" from business_partner
     where company_id = ${companyId} and phone is not null
       and regexp_replace(regexp_replace(phone, '\\D', '', 'g'), '^(95)?0?', '') = regexp_replace(${digits}::text, '^(95)?0?', '')
     order by is_customer desc, is_active desc limit 1`;
  return (p as unknown as KnownPhone) ?? null;
}

/** A new customer from their name and phone. A number another customer has is refused, so nobody is saved twice. */
export async function newCustomer(tx: TransactionSql, companyId: string, name: string, phone: string, address: string | null): Promise<string> {
  if (!name) throw new Error("Type the customer's name.");
  if (phone.replace(/\D/g, "").length < 6) throw new Error("Type the customer's phone number, so you find them next time.");
  // One at a time, so two people cannot save the same person, or the same code, at once.
  await tx`select pg_advisory_xact_lock(hashtextextended('customer:' || ${companyId}, 0))`;
  const same = await partnerByPhone(tx, companyId, phone);
  if (same) throw new PhoneTaken({ id: same.id, name: same.name }, phone);
  const [p] = await tx`
    insert into business_partner (company_id, code, name, is_customer, phone, address)
    select ${companyId}, 'C' || lpad((coalesce(max(substring(code from '^C([0-9]{1,8})$')::int), 0) + 1)::text, 4, '0'), ${name.slice(0, 120)}, true, ${phone}, ${address}
      from business_partner where company_id = ${companyId}
    returning id`;
  return p.id as string;
}
