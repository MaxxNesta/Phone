/**
 * Barcode labels (0272): the sticker sizes a shop prints and what shows on
 * them. One setup per company (company.label_config). Client-safe.
 */

export const LABEL_SIZES = {
  "30x20": { w: 30, h: 20, name: "30 × 20 mm", use: "Cables, screen guards, SIM" },
  "40x30": { w: 40, h: 30, name: "40 × 30 mm", use: "Most accessories" },
  "50x30": { w: 50, h: 30, name: "50 × 30 mm", use: "Big price, colour, warranty" },
  "60x40": { w: 60, h: 40, name: "60 × 40 mm", use: "Large items, phones" },
  A4: { w: 38.1, h: 21.2, name: "A4 sheet · 65", use: "Any office printer, 38 × 21 mm" },
} as const;
export type LabelSize = keyof typeof LABEL_SIZES;

export type LabelConfig = {
  size: LabelSize;
  shop: boolean;
  nameMy: boolean;
  name: boolean;
  variant: boolean;
  price: boolean;
  code: boolean;
  /** Price digits: 25,000 or ၂၅,၀၀၀. */
  digits: "en" | "my";
};

export const LABEL_DEFAULT: LabelConfig = {
  size: "40x30", shop: false, nameMy: true, name: true, variant: true, price: true, code: true, digits: "en",
};

/** Whatever was stored, as a config this release can print. */
export function sanitizeLabel(v: unknown): LabelConfig {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const b = (k: keyof LabelConfig) => (typeof o[k] === "boolean" ? (o[k] as boolean) : (LABEL_DEFAULT[k] as boolean));
  return {
    size: typeof o.size === "string" && o.size in LABEL_SIZES ? (o.size as LabelSize) : LABEL_DEFAULT.size,
    shop: b("shop"), nameMy: b("nameMy"), name: b("name"), variant: b("variant"), price: b("price"), code: b("code"),
    digits: o.digits === "my" ? "my" : "en",
  };
}

const MY_DIGITS = "၀၁၂၃၄၅၆၇၈၉";
/** "25,000 Ks" or "၂၅,၀၀၀ ကျပ်". */
export function labelPrice(n: number, digits: LabelConfig["digits"]) {
  const s = Math.round(n).toLocaleString("en-US");
  return digits === "my" ? `${s.replace(/\d/g, (d) => MY_DIGITS[Number(d)])} ကျပ်` : `${s} Ks`;
}
