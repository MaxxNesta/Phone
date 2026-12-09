import { requireUser, canSeeDocument } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { getCompany, getDocuments } from "@/lib/queries";
import { ErpDocumentList, type DocRow } from "@/components/erp-document-list";
import { getTranslations } from "next-intl/server";

// The types listed as tabs; their names come from documentsId.plural.
const TYPE_IDS = [
  "PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "PURCHASE_RETURN", "SUPPLIER_PAYMENT",
  "SALES_ORDER", "DELIVERY", "SALES_INVOICE", "SALES_RETURN", "CUSTOMER_RECEIPT",
  "STOCK_ADJUSTMENT", "STOCK_TRANSFER",
];

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; open?: string }>;
}) {
  const { type, open } = await searchParams;
  const t = await getTranslations("documents");
  const td = await getTranslations("documentsId");
  const tc = await getTranslations("common");
  const TYPES: [string, string][] = [["", t("all")], ...TYPE_IDS.map((v): [string, string] => [v, td(`plural.${v}`)])];
  const openOnly = open === "grir";
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  // Only the document types this person may open: a cashier lists sales, not purchases or vouchers.
  const user = await requireUser();
  const docs = ((await getDocuments(company.id, type || undefined, openOnly, undefined, await seenLocations())) as any[])
    .filter((d) => canSeeDocument(user, d.doc_type));

  const rows: DocRow[] = docs.map((d) => ({
    id: d.id,
    docNo: d.doc_no ?? null,
    docType: d.doc_type,
    status: d.status,
    partnerName: d.partner_name ?? null,
    postingDate: d.posting_date ? String(d.posting_date) : null,
    dueDate: d.due_date ? String(d.due_date) : null,
    sourceDocNo: d.source_doc_no ?? null,
    grossTotal: Number(d.gross_total),
    composed: !!d.composed,
  }));

  const active = TYPES.find(([v]) => v === (type ?? ""));
  const title = openOnly ? t("awaitingMatch") : t("documents");

  return (
    <>
      {/* The type filters stay a visible row rather than hiding inside a
          dropdown: there are twelve document types and which one you are
          looking at is the main thing this screen is for. */}
      <div className="erp-typebar" data-density="odoo">
        {TYPES.map(([value, text]) => {
          const href = value
            ? `/documents?type=${value}${openOnly ? "&open=grir" : ""}`
            : openOnly ? "/documents?open=grir" : "/documents";
          return (
            <Link
              key={value}
              href={href}
              className={`erp-type ${(type ?? "") === value ? "here" : ""}`}
            >
              {text}
            </Link>
          );
        })}
      </div>

      <ErpDocumentList
        rows={rows}
        title={title}
        typeFilter={
          type && active
            ? { label: active[1], clearHref: openOnly ? "/documents?open=grir" : "/documents" }
            : null
        }
      />
    </>
  );
}
