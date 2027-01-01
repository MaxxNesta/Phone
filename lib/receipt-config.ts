import { todayLocal } from "@/lib/format";
/**
 * What a receipt template can decide, and only that.
 *
 * Pure: no database, no React, so the server can sanitize with it and the
 * browser can preview with it. A template never carries markup — every text
 * field is plain text, drawn by React (which escapes it), with line breaks
 * kept — so nothing a template holds can run as code on a receipt.
 *
 * Some things are not a template's to hide: the receipt number, the date, the
 * items sold, the grand total, any tax actually charged, and that a sale was
 * voided. They always print, so a receipt never disagrees with the books.
 */

export type Paper = "58" | "80" | "A4" | "A5";
export const PAPERS: Paper[] = ["58", "80", "A4", "A5"];
export const PAPER_LABEL: Record<Paper, string> = { "58": "58 mm", "80": "80 mm", A4: "A4", A5: "A5" };
/** A sheet of paper, not a thermal roll: laid out as a page, no printable width. */
export const isSheet = (p: Paper): p is "A4" | "A5" => p === "A4" || p === "A5";

/** The words a voucher pad prints, the shop's own: Myanmar pads differ. */
export const PAD_LABELS = ["title", "no", "name", "date", "phone", "address", "colNo", "colItem", "colQty",
  "colPrice", "colAmount", "total", "paid", "balance", "signature"] as const;
export type PadLabel = (typeof PAD_LABELS)[number];
export const PAD_LABEL_PRESETS: Record<"en" | "my", Record<PadLabel, string>> = {
  en: {
    title: "Voucher", no: "No.", name: "Name", date: "Date", phone: "Phone", address: "Address",
    colNo: "No.", colItem: "Item", colQty: "Qty", colPrice: "Price", colAmount: "Amount",
    total: "Total", paid: "Paid", balance: "Balance", signature: "Signature",
  },
  my: {
    title: "ဘောက်ချာ", no: "အမှတ်", name: "အမည်", date: "နေ့စွဲ", phone: "ဖုန်း", address: "နေရပ်",
    colNo: "စဉ်", colItem: "အမျိုးအစား", colQty: "ဦးရေ", colPrice: "နှုန်း", colAmount: "သင့်ငွေ",
    total: "စုစုပေါင်း", paid: "စရံငွေ", balance: "ကျန်ငွေ", signature: "လက်မှတ်",
  },
};
/** A banner picture kept in the template itself, so a published version never changes. */
export const BANNER_MAX_CHARS = 560_000; // about 400 KB of PNG or JPEG
const BANNER_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

export type ReceiptConfig = {
  general: {
    /** Open the Sale complete sheet with the receipt after a sale. */
    showAfterSale: boolean;
    /** Ask the browser to print as soon as the sheet opens. */
    autoPrint: boolean;
    showPrintButton: boolean;
    /** Whether cashiers may print a receipt again from the sale later. */
    allowReprint: boolean;
    /** Offer Save as PDF (the browser's own print-to-PDF). */
    allowPdf: boolean;
    /** What the printer can actually print across, in mm: printers differ. */
    printableWidthMm: number;
    language: "en";
  };
  identity: {
    showLogo: boolean;
    /** Printed instead of the company name when set. */
    displayName: string;
    showBranchName: boolean;
    showAddress: boolean;
    showPhone: boolean;
    extraContact: string;
  };
  transaction: {
    showCashier: boolean;
    showSalesman: boolean;
    showCustomer: boolean;
    showPaymentMethod: boolean;
    showPaymentBreakdown: boolean;
    showSubtotal: boolean;
    showDiscounts: boolean;
    /** Hides the tax line only when no tax was charged. */
    showTaxWhenZero: boolean;
  };
  product: {
    showVariant: boolean;
    showQuantity: boolean;
    showUnitPrice: boolean;
    showDiscount: boolean;
    showLineTotal: boolean;
    showImei: boolean;
    imeiMode: "full" | "masked";
  };
  warranty: {
    show: boolean;
    showPeriod: boolean;
    showDates: boolean;
    policyText: string;
  };
  custom: {
    headerText: string;
    thankYou: string;
    returnPolicy: string;
    footerText: string;
  };
  style: {
    fontSize: "small" | "normal" | "large";
    headerAlign: "left" | "center";
    lineStyle: "dashed" | "solid";
    density: "compact" | "normal";
    /** A4/A5 only: the usual invoice, or a shop's voucher pad. */
    layout: "standard" | "pad";
  };
  /** The voucher pad layout's own look. */
  pad: {
    /** A PNG or JPEG as a data URL, printed across the top; "" for none. */
    banner: string;
    /** Table header and frame colour, #rrggbb. */
    accent: string;
    /** The words beside the blanks (Name, Date, Total…), #rrggbb. */
    labelColor: string;
    labels: Record<PadLabel, string>;
    /** Empty rows drawn under the items, as a printed pad has. */
    minRows: number;
    showCustomerPhone: boolean;
    showCustomerAddress: boolean;
    showSignature: boolean;
  };
  /** Printed faintly behind an A4/A5 sale: a word, a picture, or nothing. */
  watermark: {
    kind: "none" | "text" | "image";
    text: string;
    /** PNG or JPEG data URL, checked like the banner. */
    image: string;
    /** Percent: 3 (barely there) to 30. */
    opacity: number;
    color: string;
  };
};

/** Printable width each thermal paper usually has, and the range allowed. */
export const WIDTH: Record<"58" | "80", { def: number; min: number; max: number }> = {
  "58": { def: 48, min: 40, max: 58 },
  "80": { def: 72, min: 60, max: 80 },
};

/** The receipt the till has always printed. */
export function defaultConfig(paper: Paper = "80"): ReceiptConfig {
  return {
    general: {
      showAfterSale: true, autoPrint: false, showPrintButton: true, allowReprint: true, allowPdf: true,
      printableWidthMm: isSheet(paper) ? 0 : WIDTH[paper].def, language: "en",
    },
    identity: {
      showLogo: true, displayName: "", showBranchName: true, showAddress: true, showPhone: true, extraContact: "",
    },
    transaction: {
      showCashier: true, showSalesman: true, showCustomer: true, showPaymentMethod: true,
      showPaymentBreakdown: true, showSubtotal: true, showDiscounts: true, showTaxWhenZero: true,
    },
    product: {
      showVariant: true, showQuantity: true, showUnitPrice: isSheet(paper), showDiscount: true,
      showLineTotal: true, showImei: true, imeiMode: "full",
    },
    warranty: { show: true, showPeriod: true, showDates: false, policyText: "" },
    custom: { headerText: "", thankYou: "Thank you for your purchase.", returnPolicy: "", footerText: "" },
    style: { fontSize: "normal", headerAlign: "center", lineStyle: "dashed", density: "normal", layout: "standard" },
    pad: {
      banner: "", accent: "#1f4fa3", labelColor: "#1f4fa3", labels: { ...PAD_LABEL_PRESETS.en }, minRows: 8,
      showCustomerPhone: true, showCustomerAddress: true, showSignature: true,
    },
    watermark: { kind: "none", text: "", image: "", opacity: 8, color: "#1f4fa3" },
  };
}

const LIMIT = {
  displayName: 80, extraContact: 160, policyText: 600,
  headerText: 300, thankYou: 200, returnPolicy: 500, footerText: 300,
} as const;

/** Plain text: control characters out (line breaks kept), trimmed, capped. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
    .replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
  (allowed as readonly unknown[]).includes(v) ? (v as T) : d;

/**
 * Any object in, a valid config out: unknown keys dropped, every value checked
 * against its type, text cleaned and capped. What is stored and what is
 * drawn always passes through here.
 */
export function sanitizeConfig(input: unknown, paper: Paper): ReceiptConfig {
  const d = defaultConfig(paper);
  const i = (input && typeof input === "object" ? input : {}) as Record<string, Record<string, unknown>>;
  const g = i.general ?? {}, id = i.identity ?? {}, t = i.transaction ?? {}, p = i.product ?? {};
  const w = i.warranty ?? {}, c = i.custom ?? {}, s = i.style ?? {}, pd = i.pad ?? {};
  const lb = (pd.labels && typeof pd.labels === "object" ? pd.labels : {}) as Record<string, unknown>;
  const rows = Number(pd.minRows);
  const wm = i.watermark ?? {}, op = Number(wm.opacity);
  const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : d);
  let width = Number(g.printableWidthMm);
  if (isSheet(paper)) width = 0;
  else if (!Number.isFinite(width)) width = WIDTH[paper].def;
  else width = Math.min(WIDTH[paper].max, Math.max(WIDTH[paper].min, Math.round(width)));
  return {
    general: {
      showAfterSale: bool(g.showAfterSale, d.general.showAfterSale),
      autoPrint: bool(g.autoPrint, d.general.autoPrint),
      showPrintButton: bool(g.showPrintButton, d.general.showPrintButton),
      allowReprint: bool(g.allowReprint, d.general.allowReprint),
      allowPdf: bool(g.allowPdf, d.general.allowPdf),
      printableWidthMm: width,
      language: "en",
    },
    identity: {
      showLogo: bool(id.showLogo, d.identity.showLogo),
      displayName: cleanText(id.displayName, LIMIT.displayName),
      showBranchName: bool(id.showBranchName, d.identity.showBranchName),
      showAddress: bool(id.showAddress, d.identity.showAddress),
      showPhone: bool(id.showPhone, d.identity.showPhone),
      extraContact: cleanText(id.extraContact, LIMIT.extraContact),
    },
    transaction: {
      showCashier: bool(t.showCashier, d.transaction.showCashier),
      showSalesman: bool(t.showSalesman, d.transaction.showSalesman),
      showCustomer: bool(t.showCustomer, d.transaction.showCustomer),
      showPaymentMethod: bool(t.showPaymentMethod, d.transaction.showPaymentMethod),
      showPaymentBreakdown: bool(t.showPaymentBreakdown, d.transaction.showPaymentBreakdown),
      showSubtotal: bool(t.showSubtotal, d.transaction.showSubtotal),
      showDiscounts: bool(t.showDiscounts, d.transaction.showDiscounts),
      showTaxWhenZero: bool(t.showTaxWhenZero, d.transaction.showTaxWhenZero),
    },
    product: {
      showVariant: bool(p.showVariant, d.product.showVariant),
      showQuantity: bool(p.showQuantity, d.product.showQuantity),
      showUnitPrice: bool(p.showUnitPrice, d.product.showUnitPrice),
      showDiscount: bool(p.showDiscount, d.product.showDiscount),
      showLineTotal: bool(p.showLineTotal, d.product.showLineTotal),
      showImei: bool(p.showImei, d.product.showImei),
      imeiMode: pick(p.imeiMode, ["full", "masked"] as const, d.product.imeiMode),
    },
    warranty: {
      show: bool(w.show, d.warranty.show),
      showPeriod: bool(w.showPeriod, d.warranty.showPeriod),
      showDates: bool(w.showDates, d.warranty.showDates),
      policyText: cleanText(w.policyText, LIMIT.policyText),
    },
    custom: {
      headerText: cleanText(c.headerText, LIMIT.headerText),
      thankYou: cleanText(c.thankYou, LIMIT.thankYou),
      returnPolicy: cleanText(c.returnPolicy, LIMIT.returnPolicy),
      footerText: cleanText(c.footerText, LIMIT.footerText),
    },
    style: {
      fontSize: pick(s.fontSize, ["small", "normal", "large"] as const, d.style.fontSize),
      headerAlign: pick(s.headerAlign, ["left", "center"] as const, d.style.headerAlign),
      lineStyle: pick(s.lineStyle, ["dashed", "solid"] as const, d.style.lineStyle),
      density: pick(s.density, ["compact", "normal"] as const, d.style.density),
      // A pad is a sheet layout; a roll prints the usual slip.
      layout: isSheet(paper) ? pick(s.layout, ["standard", "pad"] as const, d.style.layout) : "standard",
    },
    pad: {
      banner: cleanBanner(pd.banner),
      accent: hex(pd.accent, d.pad.accent),
      // Templates saved before label colours had one: their labels kept the accent.
      labelColor: hex(pd.labelColor, hex(pd.accent, d.pad.labelColor)),
      labels: Object.fromEntries(PAD_LABELS.map((k) => [k, cleanText(lb[k], 40) || d.pad.labels[k]])) as Record<PadLabel, string>,
      minRows: Number.isFinite(rows) ? Math.min(20, Math.max(0, Math.round(rows))) : d.pad.minRows,
      showCustomerPhone: bool(pd.showCustomerPhone, d.pad.showCustomerPhone),
      showCustomerAddress: bool(pd.showCustomerAddress, d.pad.showCustomerAddress),
      showSignature: bool(pd.showSignature, d.pad.showSignature),
    },
    watermark: {
      // A roll prints none: there is no room behind a till slip.
      kind: isSheet(paper) ? pick(wm.kind, ["none", "text", "image"] as const, d.watermark.kind) : "none",
      text: cleanText(wm.text, 40).replace(/\n/g, " "),
      image: cleanBanner(wm.image),
      opacity: Number.isFinite(op) ? Math.min(30, Math.max(3, Math.round(op))) : d.watermark.opacity,
      color: hex(wm.color, d.watermark.color),
    },
  };
}

export const TEXT_LIMITS = LIMIT;

/** Only a PNG or JPEG data URL whose bytes say so, and not too big; anything else is dropped. */
export function cleanBanner(v: unknown): string {
  if (typeof v !== "string" || v.length > BANNER_MAX_CHARS || !BANNER_RE.test(v)) return "";
  const head = atob(v.slice(v.indexOf(",") + 1, v.indexOf(",") + 13));
  const b = Array.from(head, (ch) => ch.charCodeAt(0));
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return (v.startsWith("data:image/png") ? png : jpeg) ? v : "";
}

/** An IMEI shown as 3534•••••018: enough to match the box, not to copy it. */
export function maskImei(v: string): string {
  const s = v.trim();
  if (s.length <= 7) return s;
  return `${s.slice(0, 4)}${"•".repeat(Math.max(3, s.length - 7))}${s.slice(-3)}`;
}

// ------------------------------------------------------------ the data --

/** A posted sale as a receipt draws it. Read from the sale; never edited. */
export type ReceiptData = {
  docNo: string; version: number; status: string;
  date: string; time: string | null;
  customer: string | null; salesman: string | null; cashier: string | null;
  /** The customer's own phone and address, for the voucher pad. */
  customerPhone?: string | null; customerAddress?: string | null;
  /** Cash, QR, Card, Split payment, Credit — what the customer was told. */
  paymentMethod: string;
  /** Sold at purchase price (0295): printed in green, so it is not taken for a shop sale. */
  atCost?: boolean;
  net: number; tax: number; total: number;
  subtotal: number; discount: number; freeCount: number; freeValue: number;
  /** The voucher discount on the whole sale (2026-12-02), spread over the lines. */
  voucher?: number;
  lines: Array<{
    lineNo: number; productName: string; itemName: string; variant: string | null;
    qty: number; unitPrice: number; discountPct: number; amount: number;
    /** What was counted (CTN, PCS), for a product sold in more than one unit. */
    unit?: string | null;
    imeis: string[]; warrantyMonths: number | null; warrantyEnd: string | null;
    freeReason: string | null;
    /** Offer and member tier taken off this line (0271), if any. */
    perks?: string | null;
    /** A gift basket: what is inside, when the invoice asked for the list. */
    inside?: string;
  }>;
  paid: Array<{ name: string; amount: number }>;
  onAccount: number;
};

/** Who sold it: as it stood when the sale was first printed. */
export type ReceiptIdentity = {
  companyName: string; branchName: string | null; address: string | null; phone: string | null;
  hasLogo: boolean;
};

/** Labelled as sample wherever it is shown: it is not a sale. */
export const SAMPLE_RECEIPT: ReceiptData = {
  docNo: "SAMPLE-0001", version: 1, status: "POSTED",
  date: todayLocal(), time: "16:28",
  customer: "Walk-in customer", customerPhone: "09 123 456 789", customerAddress: "Mandalay", salesman: "Ko Aung", cashier: "Ma Su", paymentMethod: "Split payment",
  subtotal: 8_290_000, discount: 156_000, freeCount: 1, freeValue: 15_000,
  net: 8_134_000, tax: 0, total: 8_134_000,
  lines: [
    { lineNo: 1, productName: "iPhone 17 Pro Max", itemName: "iPhone 17 Pro Max 512 GB / Cosmic Orange",
      variant: "512 GB · Cosmic Orange", qty: 2, unitPrice: 3_900_000, discountPct: 2, amount: 7_644_000,
      imeis: ["356938035643809", "356938035643817"], warrantyMonths: 12, warrantyEnd: null, freeReason: null },
    { lineNo: 2, productName: "USB-C to USB-C braided charging cable, 2 metre, fast charge 60 W",
      itemName: "USB-C to USB-C braided charging cable, 2 metre, fast charge 60 W", variant: null,
      qty: 2, unitPrice: 245_000, discountPct: 0, amount: 490_000,
      imeis: [], warrantyMonths: null, warrantyEnd: null, freeReason: null },
    { lineNo: 3, productName: "Clear case", itemName: "Clear case", variant: null,
      qty: 1, unitPrice: 0, discountPct: 0, amount: 0,
      imeis: [], warrantyMonths: null, warrantyEnd: null, freeReason: "Promotion" },
  ],
  paid: [{ name: "Cash on Hand", amount: 5_000_000 }, { name: "KBZPay", amount: 3_134_000 }],
  onAccount: 0,
};

/** The same totals for a shop without IMEI numbers. */
export const SAMPLE_GOODS_RECEIPT: ReceiptData = {
  ...SAMPLE_RECEIPT,
  lines: [
    { ...SAMPLE_RECEIPT.lines[0], productName: "Cooking oil", itemName: "Cooking oil 5 L", variant: "5 L",
      qty: 200, unitPrice: 39_000, imeis: [], warrantyMonths: null },
    { ...SAMPLE_RECEIPT.lines[1], productName: "Instant noodles, chicken flavour, carton of 30 packs",
      itemName: "Instant noodles, chicken flavour, carton of 30 packs", qty: 20, unitPrice: 24_500 },
    { ...SAMPLE_RECEIPT.lines[2], productName: "Drinking water 1 L", itemName: "Drinking water 1 L" },
  ],
};

export const SAMPLE_IDENTITY: ReceiptIdentity = {
  companyName: "Your shop", branchName: "Main branch", address: "No. 1, Example Street, Yangon",
  phone: "09 000 000 000", hasLogo: false,
};
