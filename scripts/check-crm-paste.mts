// Checks how the follow-up import reads a paste (lib/crm-paste.ts).
// Run: npx tsx scripts/check-crm-paste.mts
import assert from "node:assert/strict";
import { normPhone, parseAmount, parseDate, guessField, nameKey } from "../lib/crm-paste";

assert.equal(normPhone("09 7700 2211"), "0977002211");
assert.equal(normPhone("+959 7700 2211"), "0977002211");
assert.equal(normPhone("959770022 11"), "0977002211");
assert.equal(normPhone("၀၉ ၇၇၀၀ ၂၂၁၁"), "0977002211");
assert.equal(normPhone("123"), "");
assert.equal(parseAmount("1,250,000"), 1250000);
assert.equal(parseAmount("၁၄,၁၀၀,၀၀၀"), 14100000);
assert.equal(parseAmount("2,500,000 ကျပ်"), 2500000);
assert.equal(parseAmount("-5"), null);
assert.equal(parseAmount("abc"), null);
assert.equal(parseDate("2026-12-05"), "2026-12-05");
assert.equal(parseDate("5/12/2026"), "2026-12-05");      // day first
assert.equal(parseDate("05-12-26"), "2026-12-05");
assert.equal(parseDate("31/2/2026"), null);              // no such day
assert.equal(parseDate("46361"), "2026-12-05");          // Excel day number
assert.equal(guessField("ဆိုင်အမည်", "INVOICES"), "customer");
assert.equal(guessField("ဖုန်း", "INVOICES"), "phone");
assert.equal(guessField("ပြေစာအမှတ်", "INVOICES"), "invoice");
assert.equal(guessField("Due date", "INVOICES"), "due");
assert.equal(guessField("ရက်စွဲ", "INVOICES"), "date");
assert.equal(guessField("ငွေပမာဏ", "PAYMENTS"), "amount");
assert.equal(guessField("Township", "INVOICES"), "skip");  // not an invoice column
assert.equal(nameKey("Ko  Aung Min"), nameKey("aung min"));
console.log("crm-paste: ok");
