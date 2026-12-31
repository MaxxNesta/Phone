import manual from "./assistant-manual.json";
import { HOWTO } from "./assistant-howto";
import { HOWTO_MORE } from "./assistant-howto-more";

/**
 * What the assistant's how_to lookup reads: the shop manual's sections
 * (lib/assistant-manual.json, built from manuals/shop by
 * scripts/build-assistant-manual.mjs), a few rules the manual does not
 * spell out, and how-to sections for what it does not cover yet
 * (lib/assistant-howto.ts), both in English. The model is given the list of ids and
 * names and asks for the ones that fit.
 */
export type GuideSection = { id: string; chapter: string; title: string; en: string | null; text: string };

const RULES: GuideSection[] = [
  {
    id: "r1", chapter: "Rules", title: "IMEI, serial, barcode and product code", en: "IMEI vs serial vs box barcode vs product code; phones need IMEI tracking",
    text: [
      "- Product code names the model (e.g. RE001, IPC150). Never use one phone's IMEI as a product code.",
      "- IMEI belongs to one phone. It is entered on the purchase (or goods receipt), one per unit. It is 15 digits with a check digit; scan the code marked IMEI 1 on the box label.",
      "- The box barcode (usually 12-13 digits, e.g. starting 69...) is not an IMEI. It goes in the product's Barcode field in Products, so scanning it finds the product.",
      "- Tracking on the product: phones and tablets = IMEI; laptops, AirPods, watches = Serial (the maker's serial); accessories such as cases and chargers = None (no number asked).",
      "- If the IMEI rows show a red 'N digits' or 'check digit wrong', that number is not an IMEI: replace it with the 15-digit IMEI 1.",
    ].join("\n"),
  },
  {
    id: "r2", chapter: "Rules", title: "Why the Post button is greyed out", en: "Why Post / Post purchase invoice / Post sales invoice cannot be clicked",
    text: [
      "The line just above the Post button says which of these is stopping it:",
      "- No item with a price yet.",
      "- Not enough stock for an item on a sale.",
      "- The IMEIs or serials are not complete or not valid: one valid number per unit (see the IMEI rule).",
      "- 'Bill is here now' was chosen for the courier charge but no amount was entered.",
      "- The amount paid is more than the invoice total.",
      "- An amount was paid but no cash or bank account was chosen.",
      "Carriage 'Bill comes later' and 'No charge' never block posting.",
    ].join("\n"),
  },
];

export const GUIDE: GuideSection[] = [...(manual as GuideSection[]), ...RULES, ...HOWTO, ...HOWTO_MORE];

/** A section's short name for people: the manual's English name (its title is Myanmar), else its own title. */
export const guideName = (s: GuideSection) => (s.id.startsWith("s") ? s.en ?? s.title : s.title);

/** The list the model chooses from: one line per section. */
export const guideIndex = () => GUIDE.map((s) => `${s.id}: ${s.en ?? s.title}`).join("\n");

/**
 * The sections that name the page a person is on, found from the menu lines
 * ("Section > Group > Page [English] (/path)") so the model need not guess
 * which one fits. The screen's first line ends with the page's own path.
 */
export function guideForScreen(screen: string, menu: string[]) {
  const path = screen.split("\n", 1)[0].match(/\((\/[^)\s]*)\)$/)?.[1];
  if (!path) return [];
  const pages = menu.flatMap((l) => {
    const m = l.match(/^(.*) \((\/[^)\s?]*)[^)]*\)$/);
    if (!m || (path !== m[2] && !path.startsWith(`${m[2]}/`))) return [];
    const parts = m[1].split(" > ").map((p) => p.match(/\[(.+)\]$/)?.[1] ?? p);
    return parts.length > 1 ? [{ href: m[2], name: `${parts[0]} > ${parts.at(-1)}` }] : [];
  }).sort((a, b) => b.href.length - a.href.length);
  return pages.length ? GUIDE.filter((s) => s.text.includes(pages[0].name)).map((s) => s.id) : [];
}

/** The screen text without phone numbers, emails or NRC numbers, wherever on a page they came from. */
export const noContacts = (screen: string) => screen
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
  .replace(/[\d\u1040-\u1049]{1,2}\/[^\s()\/]{2,20}\s?\([^\s()]{1,12}\)\s?[\d\u1040-\u1049]{5,6}/g, "[NRC]")
  .replace(/(?<![\dA-Za-z])(?:\+\d{1,3}|959|09|\u1040\u1049)[\d\u1040-\u1049\s-]{6,14}[\d\u1040-\u1049](?!\d)/g, "[phone]");

// A sign-in named after its job is not a person's name, and taking it out would blank the app's own words.
const JOBS = new Set("owner admin administrator manager cashier sales salesperson purchases purchaser accounting accountant inventory stock warehouse driver courier office shop branch".split(" "));

/** The screen text without these people's names. Short names only as whole words; longer ones even when joined to other text. */
export function noNames(screen: string, names: (string | null)[]) {
  const people = [...new Set(names.flatMap((n) => {
    // Screens shorten a name to its first two words ("Collected by Ko Min").
    const full = (n ?? "").replace(/\s+/g, " ").trim();
    return [full, full.split(" ").slice(0, 2).join(" ")];
  }))].filter((n) => n.length > 1 && !JOBS.has(n.toLowerCase())).sort((a, b) => b.length - a.length);
  return people.reduce((s, n) => {
    const w = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return s.replace(new RegExp(n.length > 5 ? w : `(?<![\\p{L}\\p{M}\\d])${w}(?![\\p{L}\\p{M}\\d])`, "giu"), "[person]");
  }, screen.replace(/View as [^|\n]+/g, "View as [person] "));
}
