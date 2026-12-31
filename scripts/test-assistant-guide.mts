// The assistant's how-to sections against the app itself: every menu page has
// a section, every menu path named is in the menu, and every “quoted” word is
// on a screen. Reads files only: no database, no AI.
//   npx tsx scripts/test-assistant-guide.mts
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { GUIDE, guideForScreen, noContacts, noNames } from "../lib/assistant-guide.ts";
import { HOWTO_MORE } from "../lib/assistant-howto-more.ts";

let failed = 0;
const check = (name: string, bad: string[]) => {
  if (bad.length) failed++;
  console.log(`  ${bad.length ? "FAIL" : "PASS"}  ${name}${bad.length ? `\n        ${bad.join("\n        ")}` : ""}`);
};
const plain = (s: string) => s.replace(/&rsquo;|’|&apos;/g, "'").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const nav = JSON.parse(readFileSync("messages/en.json", "utf8")).nav as Record<string, string>;
const tree = readFileSync("lib/nav-tree.ts", "utf8");
const raw = tree.slice(tree.indexOf("const raw:"), tree.indexOf("const sections ="));
// Each section block starts at `key: "x"`; its pages are the it("key", "/href") calls up to the next one.
const blocks = raw.split(/(?=\bkey: ")/).slice(1).map((b) => {
  const name = b.match(/label: t\("(\w+)"\)/)![1];
  return { name: nav[name], pages: [...b.matchAll(/\bit\("(\w+)",/g)].map((m) => nav[m[1]]) };
});
const all = GUIDE.map((s) => `${s.en ?? ""}\n${s.text}`).join("\n");

check("section ids are unique", GUIDE.map((s) => s.id).filter((id, i, a) => a.indexOf(id) !== i));
check("the menu was read", blocks.length >= 15 && blocks.reduce((n, b) => n + b.pages.length, 0) >= 80 ? [] : [`${blocks.length} sections`]);
check("every menu page has a section", blocks.flatMap((b) => (b.pages.length ? b.pages.map((p) => `${b.name} > ${p}`) : [b.name]).filter((p) => !all.includes(p))));

const bad = new Set<string>();
for (const s of GUIDE) for (const b of blocks.filter((x) => x.pages.length)) {
  for (const m of s.text.matchAll(new RegExp(`(?<![\\w&>] )(?<![\\w])${b.name} > ([^\\n]{2,60})`, "g"))) {
    if (!b.pages.some((p) => m[1].startsWith(p))) bad.add(`${s.id}: ${b.name} > ${m[1].slice(0, 40)}`);
  }
}
check("every menu path named is in the menu", [...bad]);

const words: string[] = [];
const walk = (o: unknown): void => { if (typeof o === "string") words.push(plain(o)); else if (o && typeof o === "object") Object.values(o).forEach(walk); };
walk(JSON.parse(readFileSync("messages/en.json", "utf8")));
const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
  f.isDirectory() ? src(join(dir, f.name)) : /\.tsx?$/.test(f.name) && !f.name.startsWith("assistant") ? [plain(readFileSync(join(dir, f.name), "utf8"))] : []);
const screens = words.join("\n") + "\n" + ["app", "components", "lib"].flatMap(src).join("\n");
check("every quoted word is on a screen", HOWTO_MORE.flatMap((s) => [...s.text.matchAll(/“([^”]+)”/g)].map((m) => m[1])
  .filter((q) => !screens.includes(plain(q))).map((q) => `${s.id}: ${q}`)));

// The page a person is on finds its own sections, in Myanmar too, and a page below it as well.
const menu = ["Dashboard (/)", "အရောင်း [Sales History] > လက်လီ [Retail] > Promotions (/sales/promotions)", "Sales History > Sales orders (/sales/orders?tab=open)"];
const at = (path: string) => guideForScreen(`Page: x (${path})\nButtons: y`, menu).join();
check("a page finds its own sections", [["/sales/promotions", "h42"], ["/sales/orders/12", "h33"]].filter(([p, id]) => !at(p).split(",").includes(id)).map(([p]) => `${p}: ${at(p)}`));
check("an unknown page finds none", ["/nowhere", "/"].filter((p) => at(p)));

check("phones, emails and NRC numbers are taken out", ["09 420 123 456", "09-420123456", "+959420123456", "959420123456", "၀၉၄၂၀၁၂၃၄၅၆", "aye.aye@shop.com", "12/KaMaNa(N)123456", "၁၂/ကမန(နိုင်)၁၂၃၄၅၆"]
  .filter((x) => !/^Call \[(phone|email|NRC)\] now$/.test(noContacts(`Call ${x} now`))));
check("document numbers, IMEIs, dates and money stay", ["DS20261228002", "356789104567892", "2026-09-28", "12,450,000 MMK", "Invoice 0912"].filter((x) => noContacts(x) !== x));

const named = noNames("Page: Edit Aung Kyaw | MKMa Khin Lay | Ko | Kofi | ကိုအောင် | Cashier | Price | by Ko Min | View as Demo", ["Ko Min Thant", "Aung Kyaw", "Ma Khin Lay", "Ko", "ကိုအောင်", "Cashier", "a", null]);
check("people's names are taken out, the app's words stay", named === "Page: Edit [person] | MK[person] | [person] | Kofi | [person] | Cashier | Price | by [person] | View as [person] " ? [] : [named]);

console.log(failed ? `${failed} FAILED` : "All passed");
process.exit(failed ? 1 : 0);
