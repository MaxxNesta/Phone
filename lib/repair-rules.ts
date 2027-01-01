/** Repairs (0304), read by the server and the browser: where a ticket stands and what is left to pay. */

export const DAMAGE = ["SCREEN", "BATTERY", "PORT", "POWER", "CAMERA", "SOUND", "SIGNAL", "BUTTONS", "BODY", "WATER", "SOFTWARE", "LOCK", "OTHER"] as const;
export const LEFT_WITH = ["WARRANTY_CARD", "ADAPTOR", "BATTERY", "USB_WIRE", "SIM", "MEMORY_CARD"] as const;
/** Anything else left with the phone, typed in words: kept in the same list as "OTHER:words", so words like SIM are never taken for a tick. */
export const otherLeft = (left: string[]) => left.find((x) => x.startsWith("OTHER:"))?.slice(6) ?? "";
export const withOther = (left: string[], words: string) => [...left.filter((x) => !x.startsWith("OTHER:")), ...(words ? [`OTHER:${words}`] : [])];
export const WARRANTY = ["NO", "YES", "OTHER"] as const;
export type Warranty = (typeof WARRANTY)[number];

export type RepairState = "REPAIRING" | "READY_PAID" | "READY_UNPAID" | "DONE";
export type RepairPart = { itemId: string; qty: number; price: number };
export type RepairCharge = { fee: number; parts: RepairPart[] };

export const money = (n: number) => Math.round(n * 100) / 100;
export const chargeTotal = (c: RepairCharge) => money(c.fee + c.parts.reduce((s, p) => s + p.qty * p.price, 0));

/**
 * What the customer still has to pay, and what goes back to them.
 * `owed` is what the invoice still owes, or null while there is none.
 */
export function repairMoney(r: { charge: number; held: number; owed: number | null; finished: boolean; notRepaired: boolean }) {
  const due = r.owed ?? (r.notRepaired ? 0 : r.charge);
  const left = money(Math.max(0, due - r.held));
  // Before it is finished the price may still change, so nothing is given back yet.
  const back = r.finished ? money(Math.max(0, r.held - due)) : 0;
  return { left, back };
}

export function repairState(r: { finished: boolean; collected: boolean; left: number }): RepairState {
  if (r.collected) return "DONE";
  if (!r.finished) return "REPAIRING";
  return r.left > 0.005 ? "READY_UNPAID" : "READY_PAID";
}
