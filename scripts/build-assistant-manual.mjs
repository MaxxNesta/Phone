// Builds lib/assistant-manual.json, the text the assistant's how_to lookup
// reads, from the shop manual's HTML (manuals/shop/index.html, built by
// manuals/shop/build.py). Run again whenever the manual changes:
//   node scripts/build-assistant-manual.mjs ../manuals/shop/index.html
import { readFileSync, writeFileSync } from "node:fs";

const src = process.argv[2];
if (!src) { console.error("Usage: node scripts/build-assistant-manual.mjs <manual index.html>"); process.exit(1); }
const html = readFileSync(src, "utf8");
const body = html.slice(html.indexOf("<body"));

// English names for the model to choose from (the manual is in Myanmar).
// Keyed by the Myanmar heading; a heading not listed keeps only its Myanmar title.
const EN = {
  "က. မျိုးကွဲ မပါသော ပစ္စည်း": "Add a product without variants",
  "ခ. မျိုးကွဲ ပါသော ပစ္စည်း": "Add a product with variants (colour, storage)",
  "ဂ. ဈေး ထည့်ခြင်း": "Set a selling price",
  "ဃ. ဈေး ပြင်ခြင်း": "Change a price",
  "င. ဈေး အများကြီး တစ်ခါတည်း ပြောင်းခြင်း": "Change many prices at once",
  "မေးလေ့ရှိသော မေးခွန်းများ": "Products and prices: common questions",
  "အကြွေးဝယ် → ပစ္စည်းလက်ခံ → ငွေပေး": "Buy on credit (purchase invoice), goods receipt with IMEIs, pay the supplier",
  "က. ကားခ ထည့်သွင်းခြင်း": "Record carriage / landed cost",
  "ခ. စစ်ဆေးခြင်း": "Check the landed cost spread",
  "ဂ. ကားခ ပေးချေခြင်း": "Pay the carriage bill",
  "ခွဲဝေနည်း ၄ မျိုး": "The 4 ways to spread landed cost",
  "စာရင်းထဲ ဘာဝင်လဲ": "What landed cost posts to the books",
  "မေးလေ့ရှိတာတွေ": "Landed cost: common questions",
  "အကြွေးရောင်း → ငွေလက်ခံ": "Sell on credit (sales invoice), then receive the customer's payment",
  "ရုံးသုံးပစ္စည်း (စာရေးကိရိယာ၊ သန့်ရှင်းရေး)": "Buy office supplies (stationery, cleaning) on credit or by voucher",
  "ပုံသေပိုင်ပစ္စည်း (Fixed asset) — ကွန်ပျူတာ၊ အဲကွန်း၊ ပရိဘောဂ": "Buy and register a fixed asset (computer, aircon, furniture)",
};

const text = (x) => x
  .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, "")
  .replace(/<img[^>]*>/g, "")
  .replace(/<(br|\/p|\/li|\/h3|\/h4|\/tr|\/div)[^>]*>/g, "\n")
  .replace(/<li[^>]*>/g, "\n- ")
  .replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

const parts = body.split(/(<h2[^>]*>[\s\S]*?<\/h2>)/);
const out = [];
let chapter = "";
for (let i = 1; i < parts.length; i += 2) {
  const title = text(parts[i]), words = text(parts[i + 1] ?? "");
  // A chapter heading carries no text of its own: it names the sections under it.
  if (/^အခန်း/.test(title) && words.length < 200) { chapter = title; continue; }
  out.push({ id: `s${out.length + 1}`, chapter, title, en: EN[title] ?? null, text: words });
}
const missing = out.filter((s) => !s.en).map((s) => s.title);
if (missing.length) console.warn("No English name for:", missing.join(" | "));
writeFileSync(new URL("../lib/assistant-manual.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`${out.length} sections, ${out.reduce((t, s) => t + s.text.length, 0)} characters`);
