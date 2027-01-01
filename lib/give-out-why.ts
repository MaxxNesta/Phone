/** Why goods leave with no sale (0299), by reason code. Which account each one charges is kept on the reason itself. */
export const GIVE_WHY = { CUSTOMER: ["SAMPLE", "PROMOTION", "REWARD"], EVENT: ["EVENT"], DONATION: ["DONATION"] } as const;
export type Who = keyof typeof GIVE_WHY;
/** Taken out by the shop itself, on Stock adjustment. */
export const OUT_WHY = ["OFFICE", "STAFF", "DONATION", "DAMAGED"] as const;
export type OutWhy = (typeof OUT_WHY)[number];
/** What a sales invoice with nothing sold hands over, kept in the browser's session storage under this name. */
export const GIVE_START = "give-free-start";
export type GiveStart = { customerId: string; locationId: string; send: boolean; why: string; goods: { itemId: string; unit: string; qty: number; serials: string[] }[] };
export type Reason = { id: string; code: string; accountId: string; account: string };
/** A warehouse, and the branch it stands under in Branches & warehouses. */
export type Place = { id: string; name: string; branchId: string; branch: string };
