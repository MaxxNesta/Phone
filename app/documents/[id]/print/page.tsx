import { hidesPay } from "@/lib/hr";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import {
  getCompany, getDocument, getDocumentLines, getJournalForDocument, rejectedOnReceipt,
} from "@/lib/queries";
import { PrintableDocument, type PrintableDoc } from "@/components/printable-document";
import { PrintButton } from "@/components/print-button";
import { requireUser, can, hidesTotal, permissionForDocument } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { insideSold, insideText } from "@/lib/gift-baskets";
import { getTranslations } from "next-intl/server";

/**
 * A document as paper, for every type.
 *
 * One layout rather than twelve, for the reason the screen has one shell:
 * the differences between an invoice and a delivery note are a title, whose
 * name goes at the top and whether money or quantity is the point — not a
 * different piece of paper.
 *
 * A page of its own rather than @media print over the screen. Printing by
 * subtraction leaves the spacing of a web app on A4, and it cannot be looked
 * at before it comes out of the printer.
 */

const SUPPLIER_SIDE = new Set([
  "PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "PURCHASE_RETURN",
  "SUPPLIER_PAYMENT", "CONSIGNMENT_RECEIPT",
]);

/** Which pieces of paper are signed for, and by whom (message keys under sig). */
const SIGNATURES: Record<string, string[]> = {
  GOODS_RECEIPT: ["receivedBy", "checkedBy", "approvedBy"],
  DELIVERY: ["deliveredBy", "receivedBy", "approvedBy"],
  FREE_GOODS: ["deliveredBy", "receivedBy", "approvedBy"],
  STOCK_TRANSFER: ["sentBy", "receivedBy", "approvedBy"],
  STOCK_ADJUSTMENT: ["countedBy", "approvedBy"],
  BASKET_MADE: ["preparedBy", "approvedBy"],
  BASKET_OPENED: ["preparedBy", "approvedBy"],
  CUSTOMER_RECEIPT: ["receivedBy", "approvedBy"],
  CUSTOMER_REFUND: ["paidBy", "receivedByCustomer"],
  SUPPLIER_REFUND: ["paidBySupplier", "receivedBy"],
  SUPPLIER_PAYMENT: ["paidBy", "receivedBy", "approvedBy"],
  CASH_VOUCHER: ["preparedBy", "receivedBy", "approvedBy"],
  BANK_VOUCHER: ["preparedBy", "approvedBy"],
  JOURNAL_VOUCHER: ["preparedBy", "approvedBy"],
  OPENING_BALANCE: ["preparedBy", "approvedBy"],
};

const shortDate = (v: unknown) =>
  v ? new Date(String(v)).toLocaleDateString("en-GB",
    { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }) : "";

export default async function DocumentPrint({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ slip?: string }>;
}) {
  const t = await getTranslations("documentsIdPrint");
  const tb = await getTranslations("documentsId");
  const { id } = await params;
  // A goods receipt's refused units on their own paper, to go back to the
  // supplier with them (docs/06 D-P7).
  const rejectionSlip = (await searchParams)?.slip === "rejection";
  const user = await requireUser();
  const [company, doc] = await Promise.all([getCompany(), getDocument(id)]);
  // The same gate as the document itself: paper is no way round it.
  if (!company || !doc || (doc as any).company_id !== user.companyId
      || !can(user, permissionForDocument((doc as any).doc_type))) notFound();
  const seen = await seenLocations();
  if (seen && !seen.includes((doc as any).location_id) && !((doc as any).doc_type === "STOCK_TRANSFER" && seen.includes((doc as any).to_location_id))) notFound();
  if (await hidesPay(user, id)) notFound();

  const d = doc as any;
  const [lines, journal] = await Promise.all([
    getDocumentLines(id) as Promise<any[]>,
    d.journal_entry_id ? getJournalForDocument(d.journal_entry_id) as Promise<any[]> : [],
  ]);

  // Parts sold to Service (0309): at what they were sold for, never what they cost.
  const soldOver = d.doc_type === "STOCK_TRANSFER" && d.branch_total != null;
  if (soldOver) {
    d.net_total = d.gross_total = Math.abs(Number(d.branch_total));
    for (const l of lines) { l.unit_price = l.branch_price; l.net_amount = Number(l.branch_price ?? 0) * Number(l.base_qty); }
  }

  const title = soldOver ? t(Number(d.branch_total) < 0 ? "title.BRANCH_RETURN" : "title.BRANCH_SALE") : t.has(`title.${d.doc_type}`) ? t(`title.${d.doc_type}`) : String(d.doc_type).replace(/_/g, " ").toLowerCase();
  const isSupplier = SUPPLIER_SIDE.has(d.doc_type);

  // A document with item lines is described by them. One without — a voucher,
  // a payment — is described by what it did to the accounts, which is the
  // only record of it there is.
  const hasLines = lines.length > 0;
  // Deliveries, transfers and adjustments are valued at cost.
  const hideValue = !soldOver && hidesTotal(user, d.doc_type);

  /* A sales invoice on paper reads like the screen (2026-12-13): each line at
     its price with its own discount (typed, volume, offer, member), and the
     bill from Invoice Total down to Net Amount. The voucher and the invoice
     band show once, in Voucher Discount. */
  const asBill = d.doc_type === "SALES_INVOICE" && hasLines && !hideValue;
  const n = (v: unknown) => Number(v ?? 0);
  const itemOf = (l: any) => n(l.discount_amount) + n(l.volume_discount_amount);
  const ownOf = (l: any) => itemOf(l) + n(l.offer_discount_amount) + n(l.member_discount_amount);
  const sumOf = (f: (l: any) => number) => lines.reduce((s, l) => s + f(l), 0);
  const billTotals = asBill ? (() => {
    const offers = sumOf((l) => n(l.offer_discount_amount));
    const tax = n(d.tax_total);
    const total = sumOf((l) => n(l.entered_qty) * n(l.unit_price));
    const item = sumOf(itemOf), member = sumOf((l) => n(l.member_discount_amount));
    const voucher = sumOf((l) => n(l.invoice_discount_amount)), delivery = n(d.delivery_fee);
    const taxIncluded = tax !== 0 && Math.abs(total - item - offers - member - voucher + delivery - n(d.gross_total)) < 1;
    return [
      { label: tb("invoiceTotalRow"), value: total },
      { label: tb("itemDiscount"), value: 0 - item },
      ...(offers > 0.005 ? [{ label: tb("offerDiscount"), value: 0 - offers }] : []),
      { label: tb("voucherDiscount"), value: 0 - voucher },
      { label: tb("memberDiscount"), value: 0 - member },
      { label: tb("deliveryAmount"), value: delivery },
      { label: taxIncluded ? `${tb("commercialTax")} (${tb("taxIncluded")})` : tb("commercialTax"), value: tax },
      { label: tb("netAmount"), value: n(d.gross_total), strong: true },
    ];
  })() : null;

  if (rejectionSlip && d.doc_type === "GOODS_RECEIPT") {
    const refused = await rejectedOnReceipt(id) as any[];
    if (refused.length === 0) notFound();
    const asks = new Set(refused.map((r) => r.reject_outcome));
    const slip: PrintableDoc = {
      company: { name: company.name, nameMy: company.name_my, currency: company.base_currency },
      title: t("rejectionNote"),
      docNo: d.doc_no,
      date: shortDate(d.doc_date),
      reference: d.reference ?? null,
      partnerLabel: t("supplier"),
      partner: d.partner_name ? {
        code: d.partner_code, name: d.partner_name,
        address: d.partner_address ?? null, township: d.partner_township ?? null,
        phone: d.partner_phone ?? null,
      } : null,
      location: d.location_name ?? null,
      memo: t("slipMemo", { no: String(d.doc_no), what: refused.every((r) => r.source === "FOUND") ? t("whatFound")
          : refused.some((r) => r.source === "FOUND") ? t("whatBoth") : t("whatRefused"),
        ask: asks.size > 1 ? t("askBoth") : asks.has("REPLACE") ? t("askReplace") : t("askCredit") }),
      lines: refused.map((r, i) => ({
        no: i + 1,
        code: r.item_code,
        name: r.item_name,
        note: [
          (r.units as any[]).length ? `${r.item_identity === "IMEI" ? "IMEI" : "Serial"} ${(r.units as any[]).map((u) => u.imei).join(", ")}` : null,
          `${r.source === "FOUND" ? t("foundFaulty") : t("fault")}: ${r.reject_reason}`,
          asks.size > 1 ? (r.reject_outcome === "REPLACE" ? t("pleaseReplace") : t("pleaseCredit")) : null,
        ].filter(Boolean).join(" · "),
        qty: Number(r.entered_qty),
        uom: r.uom_code ?? null,
        unitPrice: can(user, "cost.view") ? Number(r.unit_cost) : null,
        amount: can(user, "cost.view") ? Number(r.unit_cost) * Number(r.entered_qty) : null,
      })),
      totals: [],
      signatures: [t("sig.handedBackBy"), t("sig.receivedBySupplier")],
    };
    return (
      <>
        <div className="actions noprint" style={{ marginBottom: "0.5rem" }}>
          <Link href={`/documents/${id}`} className="btn ghost tiny">
            <ArrowLeft size={13} aria-hidden="true" /> {t("backToDocument")}
          </Link>
          <PrintButton />
        </div>
        <div className="sheetwrap">
          <PrintableDocument doc={slip} />
        </div>
      </>
    );
  }

  // Gift baskets, when the invoice asked for the list.
  const inside = d.print_contents ? await insideSold(id) : null;
  const tg = await getTranslations("giftBaskets");

  const printable: PrintableDoc = {
    company: { name: company.name, nameMy: company.name_my, currency: company.base_currency },
    title,
    atCost: !!d.at_cost,
    docNo: d.doc_no ?? t("draft"),
    status: d.status,
    date: shortDate(d.doc_date),
    dueDate: d.due_date ? shortDate(d.due_date) : null,
    reference: d.reference ?? null,
    partnerLabel: isSupplier ? t("supplier") : t("customer"),
    partner: d.partner_name ? {
      code: d.partner_code, name: d.partner_name,
      address: d.partner_address ?? null, township: d.partner_township ?? null,
      phone: d.partner_phone ?? null,
    } : soldOver ? { code: null, name: d.to_location_name, address: null, township: null, phone: null } : null,
    location: d.location_name ?? null,
    memo: d.memo ?? null,
    lines: hasLines ? lines.map((l, i) => ({
      no: i + 1,
      code: l.item_code ?? null,
      name: l.item_name ?? l.description ?? "—",
      qty: l.entered_qty != null ? Number(l.entered_qty) : null,
      uom: l.uom_code ?? null,
      unitPrice: hideValue || l.unit_price == null ? null : Number(l.unit_price),
      ...(asBill ? {
        // A free unit: a 0 line saying why, and which offer earned it.
        note: [l.foc_reason ? `FOC · ${[l.foc_reason, l.promotion_name].filter(Boolean).join(" · ")}` : null,
          inside?.has(l.item_id) ? tg("contents", { what: insideText(inside.get(l.item_id)!) }) : null].filter(Boolean).join(" · ") || null,
        discount: ownOf(l),
        discountNote: [
          n(l.offer_discount_amount) > 0.005 ? (l.promotion_name ?? tb("offerDiscount")) : null,
          n(l.member_discount_amount) > 0.005 ? tb("memberPct", { pct: +n(l.member_discount_pct).toFixed(2) }) : null,
        ].filter(Boolean).join(" · ") || null,
        amount: n(l.entered_qty) * n(l.unit_price) - ownOf(l),
      } : { amount: hideValue ? null : Number(l.net_amount ?? 0), note: d.doc_type === "BASKET_OPENED" ? l.foc_reason : null }),
    })) : undefined,
    discountLabel: tb("colDiscount"),
    entries: hasLines ? undefined : journal.map((j) => ({
      account: `${j.account_code} · ${j.account_name}`,
      description: j.memo ?? null,
      debit: Number(j.debit),
      credit: Number(j.credit),
    })),
    totals: hideValue || d.doc_type.startsWith("BASKET_") ? [] : billTotals ? billTotals : hasLines
      ? [
          ...(Number(d.net_total) !== Number(d.gross_total)
            ? [{ label: t("subtotal"), value: Number(d.net_total) },
               { label: t("tax"), value: Number(d.tax_total) }]
            : []),
          { label: t("total"), value: Number(d.gross_total), strong: true },
        ]
      : [{ label: t("total"), value: journal.reduce((s, j) => s + Number(j.debit), 0), strong: true }],
    signatures: SIGNATURES[d.doc_type]?.map((k) => t(`sig.${k}`)),
  };

  return (
    <>
      <div className="actions noprint" style={{ marginBottom: "0.5rem" }}>
        <Link href={`/documents/${id}`} className="btn ghost tiny">
          <ArrowLeft size={13} aria-hidden="true" /> {t("backToDocument")}
        </Link>
        <PrintButton />
      </div>

      <div className="sheetwrap">
        <PrintableDocument doc={printable} />
      </div>
    </>
  );
}
