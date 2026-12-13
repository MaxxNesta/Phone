import manual from "./assistant-manual.json";
import { HOWTO } from "./assistant-howto";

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

export const GUIDE: GuideSection[] = [...(manual as GuideSection[]), ...RULES, ...HOWTO];

/** A section's short name for people: the manual's English name (its title is Myanmar), else its own title. */
export const guideName = (s: GuideSection) => (s.id.startsWith("s") ? s.en ?? s.title : s.title);

/** The list the model chooses from: one line per section. */
export const guideIndex = () => GUIDE.map((s) => `${s.id}: ${s.en ?? s.title}`).join("\n");
