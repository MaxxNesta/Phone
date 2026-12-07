/**
 * Reading a paste from Excel for the follow-up import (2026-12-07). Pure, so
 * the screen and the server read a row the same way. Myanmar habits first:
 * day-first dates, Myanmar digits, phone numbers written 09… / +959… / 959….
 */

export type ImportKind = "CUSTOMERS" | "INVOICES" | "PAYMENTS";
export type Field = "customer" | "phone" | "township" | "terms" | "invoice" | "date" | "due" | "amount" | "method" | "reference" | "skip";

export const FIELDS: Record<ImportKind, Field[]> = {
  CUSTOMERS: ["customer", "phone", "township", "terms", "skip"],
  INVOICES: ["customer", "phone", "invoice", "date", "due", "amount", "skip"],
  PAYMENTS: ["customer", "phone", "date", "amount", "method", "reference", "invoice", "skip"],
};
export const NEEDED: Record<ImportKind, Field[]> = {
  CUSTOMERS: ["customer"], INVOICES: ["customer", "invoice", "date", "amount"], PAYMENTS: ["customer", "date", "amount"],
};
export const FIELD_LABEL: Record<Field, string> = {
  customer: "Customer", phone: "Phone", township: "Township", terms: "Credit days", invoice: "Invoice no.",
  date: "Date", due: "Due date", amount: "Amount", method: "Paid by", reference: "Reference", skip: "Leave out",
};

const MYD = "၀၁၂၃၄၅၆၇၈၉";
export const asciiDigits = (s: string) => s.replace(/[၀-၉]/g, (d) => String(MYD.indexOf(d)));

/** 09 7700 2211 → "0977002211"; +959…, 959… and 9… become 09…; "" when there are too few digits. */
export function normPhone(s: string | null | undefined): string {
  let d = asciiDigits(String(s ?? "")).replace(/\D/g, "");
  if (d.startsWith("959")) d = "0" + d.slice(2);
  else if (d.startsWith("9") && d.length >= 8) d = "0" + d;
  return d.length >= 7 ? d : "";
}

/** 1,250,000 / ၁,၂၅၀,၀၀၀ / "1250000.50" → number; null when it is not a positive amount. */
export function parseAmount(s: string | null | undefined): number | null {
  const t = asciiDigits(String(s ?? "")).replace(/[,\s]|ks|kyat|mmk|ကျပ်/gi, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 && n < 1e13 ? n : null;
}

/** 2026-12-05, 5/12/2026, 5-12-26, 5.12.2026 (day first), or an Excel day number → "YYYY-MM-DD"; null when unreadable. */
export function parseDate(s: string | null | undefined): string | null {
  const t = asciiDigits(String(s ?? "").trim());
  if (!t) return null;
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (r) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t))) { d = +r[1]; m = +r[2]; y = +r[3] < 100 ? 2000 + +r[3] : +r[3]; }
  else if (/^\d{5}$/.test(t)) { // Excel's day number (1900 system)
    const dt = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000);
    return dt.toISOString().slice(0, 10);
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 2000 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}

/** Which field a header names, from Myanmar or English words. */
export function guessField(header: string, kind: ImportKind): Field {
  const h = header.toLowerCase();
  const pick = (f: Field) => (FIELDS[kind].includes(f) ? f : "skip");
  if (/ဖုန်း|phone|mobile|tel/.test(h)) return pick("phone");
  if (/မြို့နယ်|township|town|city|region/.test(h)) return pick("township");
  if (/ကြွေးရက်|credit|terms|days/.test(h)) return pick("terms");
  if (/ပြေစာ|ဘောက်ချာ|invoice|inv|voucher|bill no/.test(h)) return pick("invoice");
  if (/ပေးရမည့်|due/.test(h)) return pick("due");
  if (/ရက်|date/.test(h)) return pick("date");
  if (/ငွေ|ပမာဏ|amount|total|balance|paid|kyat|mmk/.test(h)) return pick("amount");
  if (/ပေးချေပုံ|method|kbz|wave|aya|bank|cash|via/.test(h)) return pick("method");
  if (/ref|txn|transaction|slip|အမှတ်/.test(h)) return pick("reference");
  if (/ဆိုင်|အမည်|name|customer|shop|ဝယ်သူ/.test(h)) return pick("customer");
  return "skip";
}

/** Tab-separated paste → rows of cells; the first row is the header. */
export function splitPaste(text: string): string[][] {
  return text.replace(/\r/g, "").split("\n").filter((l) => l.trim()).map((l) => l.split("\t").map((c) => c.trim()));
}

/** A customer name for matching: case, spaces and the honorifics U/Daw/Ko/Ma/Maung set aside. */
export function nameKey(s: string): string {
  return s.toLowerCase().replace(/[\s.()]+/g, " ").trim().replace(/^(u|daw|ko|ma|maung|ဦး|ဒေါ်|ကို|မ|မောင်)\s+/i, "");
}
