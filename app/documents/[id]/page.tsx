import { packSplit, soldAs } from "@/lib/pack-split";
import { listHrefFor } from "@/lib/doc-lists";
import { getTranslations } from "next-intl/server";
import { StatusBanner } from "@/components/status-banner";
import { hasModule } from "@/lib/plans";
import { canPostFa } from "@/lib/fa-access";
import { unregisteredPurchases } from "@/lib/fa-reconcile";
import { DISPLAY_TZ, todayLocal } from "@/lib/format";
import { ordersAndDeliveriesOn, unitPacksOn } from "@/lib/features";
import { DocSection, DocPanelSection, DocPaymentMeter, DocTimeline, DocPanelList, DocFlow,
  type StatusTone, type DocEventIcon } from "@/components/doc-layout";
import { Smartphone, Package, Landmark } from "lucide-react";
import { Fragment } from "react";
import { FaDocLinks } from "@/components/fa-doc-links";
import { HrDocLinks } from "@/components/hr-doc-links";
import { hidesPay } from "@/lib/hr";
import { LcDocLinks } from "@/components/lc-doc-links";
import { requireUser, can, canSeeDocument, hidesTotal, permissionForDocument } from "@/lib/auth";
import { receiptLandedSummary } from "@/lib/landed-cost-queries";
import { appliedCarriage, receiptsOfBill } from "@/lib/courier-payables";
import { AppliedCarriage } from "@/components/applied-carriage";
import { myLocations, seenLocations } from "@/lib/branch-scope";
import { transferOnWay, wayState } from "@/lib/transfers";
import { ConfirmArrival, SettleWay } from "@/components/confirm-arrival";
import { DocumentAttachments } from "@/components/document-attachments";
import { uploadAttachment, deleteAttachment } from "@/lib/actions";
import { storageConfigured } from "@/lib/r2";
import { planVoid } from "@/lib/void";
import { serialsOnDocument, serialsByLine } from "@/lib/phone";
import { ReplaceSettlement } from "@/components/replace-settlement";
import { VoidDocument } from "@/components/void-document";
import { LinkToOrder } from "@/components/link-to-order";
import { CodNextStep, CodPanel, ReceiveBack } from "@/components/cod-panel";
import { ConfirmDelivered } from "@/components/confirm-delivered";
import { Received } from "@/components/send-goods";
import { codSheet, collectTotal, invoiceParcels } from "@/lib/cod";
import { moneyAccounts as codMoneyAccounts } from "@/lib/courier-payables";
import { channelsAt } from "@/lib/payment-channels";
import { OffOrderNote, type OffOrderReceived } from "@/components/off-order-note";
import { LinkFulfilment, OrderActions } from "@/components/link-fulfilment";
import { TaskBanner } from "@/components/document-rail";
import { DocumentFooter } from "@/components/document-footer";
import { DocStats, type DocStat } from "@/components/doc-stats";
import { InvoiceProgress } from "@/components/invoice-progress";
import {
  PackageCheck, FileText, Clock, Wallet, CircleDollarSign, Boxes, Truck, Tags,
  FilePlus2, FileMinus2, Undo2, TriangleAlert, ScanBarcode, Copy as CopyIcon,
} from "lucide-react";
import { CloseOrder } from "@/components/close-order";
import { CorrectOrder, type CorrectableLine } from "@/components/correct-order";
import { goodsMovedFor, unitsOfLines } from "@/lib/item-packs";
import { CorrectVoucher } from "@/components/correct-voucher";
import { CorrectSettlement } from "@/components/correct-settlement";
import { VersionBadge, VersionTrail, type DocumentVersion }
  from "@/components/version-history";
import { TransactionOrigin } from "@/components/transaction-origin";
import { ApplyAdvance } from "@/components/apply-advance";
import {
  voidDocumentAction, linkReceiptToOrder, closeOrderAction,
  previewOrderCorrection, correctOrder,
  previewInvoiceCorrection, correctInvoice, applyAdvanceAction,
  correctVoucher,
  correctSettlement,
  getFinanceData,
} from "@/lib/actions";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { sql, money, qty, shortDate } from "@/lib/db";
import { refundableOnDebitNote } from "@/lib/posting";
import { voidWholeTradeIn } from "@/lib/secondhand-actions";
import { DeleteButton } from "@/components/confirm-delete";
import {
  getDocument,
  getDocumentLines, rejectedOnReceipt,
  getBrandsInUse,
  getDocumentBatches,
  getJournalForDocument,
  getDownstream,
  getDocumentOutstanding, getRefundableReturns,
  getOpenSalesOrders,
  getOpenPurchaseOrders, getReceiptDraftForOrder,
  getChainDocuments,
  getDocumentAttachments,
  getSettlingPayments,
  getPaidInvoices,
  isGrirOutstanding,
  getMatchStatus,
  getStockByLocation,
  getOrderProgress,
  getRelatedDocuments,
  getDocumentVersions,
  getTransactionOrigin,
  getAdvancesFor,
  getUnsettledConsignment,
  getLinkableOrders,
  getOpenDeliveries,
  getOrderOutstanding,
  getOrderClosure,
  getDocumentPeople,
  getInvoiceProgress,
  getLinkableFulfilments,
  getGrirCollisions,
  getOpenPurchaseInvoices,
  getBillsRaisedFromOrders,
  getReturnedAgainst,
  getOrderCancellation,
  getVoucherLines,
  getSettlementForCorrection,
  getOrderConfirmations,
  getCompany,
} from "@/lib/queries";
import {
  createDelivery, createGoodsReceipt, saveReceiptDraft, replaceConsignmentSettlement,
  recordSupplierConfirmation,
} from "@/lib/actions";
import { SupplierConfirmations } from "@/components/supplier-confirmations";
import { FulfillOrderForm } from "@/components/fulfill-order-form";
import { ReturnedBadge } from "@/components/returned-badge";
import { ErpOrderForm, type OrderLine as ErpOrderLine } from "@/components/erp-order-form";
import { ErpDocShell } from "@/components/erp-doc-shell";

// The chain each document type sits in, so the detail page can show where
// this document falls and what comes next.
const CHAINS: Record<string, string[]> = {
  PURCHASE_ORDER:   ["PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT"],
  GOODS_RECEIPT:    ["PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT"],
  PURCHASE_INVOICE: ["PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT"],
  SUPPLIER_PAYMENT: ["PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT"],
  SALES_ORDER:      ["SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT"],
  DELIVERY:         ["SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT"],
  SALES_INVOICE:    ["SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT"],
  CUSTOMER_RECEIPT: ["SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT"],
  FREE_GOODS:       ["FREE_GOODS", "DELIVERY"],
};

const label = (t: string) => t.replace(/_/g, " ").toLowerCase();

/** Where an arrow labelled for it leads back to. */
const BACK_FROM: Record<string, string> = {
  "/purchases/new": "newPurchaseInvoice",
  "/sales/new": "newSalesVoucher",
  "/purchases/receive/new": "receiveGoods",
  "/purchases/orders/new": "newPurchaseOrder",
  "/sales/orders/new": "newSalesOrder",
  "/sales/deliver/new": "newDelivery",
  "/finance/general-ledger": "generalLedger",
  "/finance/aging": "aging",
};

export default async function DocumentPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string }>;
}) {
  // Where the reader came from, when it was not this document's own list.
  // Only a path within the app is accepted: a `back` that could be pointed at
  // another site is an open redirect wearing a breadcrumb.
  const tx = await getTranslations("documentsId");
  const tway = await getTranslations("transferWay");
  // Document type names, and their lists' names, in the reader's language.
  const gv = await getTranslations("giveOut");
  const whyOf = (code: string) => gv.has(`why.${code}`) ? gv(`why.${code}`) : code;
  const typeName = (x: string) => soldOver && x === "STOCK_TRANSFER" ? tx(Number(doc.branch_total) < 0 ? "docType.BRANCH_RETURN" : "docType.BRANCH_SALE") : tx.has(`docType.${x}`) ? tx(`docType.${x}`) : label(x).replace(/\b\w/g, (c) => c.toUpperCase());
  const pluralName = (x: string) => tx.has(`plural.${x}`) ? tx(`plural.${x}`) : label(x);
  const { back } = await searchParams;
  // A backslash too: browsers read "/\evil.com" as "//evil.com".
  const backHref = back && back.startsWith("/") && !back.startsWith("//") && !back.startsWith("/\\") ? back : null;
  // Named, not just "Back": an arrow that says where it goes is the
  // difference between a way out and a guess. A path this does not know
  // still gets an arrow, labelled plainly.
  const backLabel = backHref
    ? (BACK_FROM[backHref.split("?")[0]] ? tx(`back.${BACK_FROM[backHref.split("?")[0]]}`)
       : (backHref.startsWith("/finance/general-ledger") ? tx("back.generalLedger") : tx("back.back")))
    : null;
  const { id } = await params;
  const user = await requireUser();
  const doc = await getDocument(id);
  // Not found rather than refused: whether a document exists is itself
  // something a role without access to its side of the business is not told.
  if (!doc || doc.company_id !== user.companyId || !can(user, permissionForDocument(doc.doc_type))) notFound();
  // Another branch's document, for someone who sees only their own.
  const seen = await seenLocations();
  // A transfer is both branches' document: the one that sent it, and the one that counts it in.
  if (seen && !seen.includes(doc.location_id) && !(doc.doc_type === "STOCK_TRANSFER" && seen.includes(doc.to_location_id))) notFound();
  // One employee's pay: only for those who may see salaries.
  if (await hidesPay(user, doc.id)) notFound();
  // A landed cost has its own page, with its charges and each phone's share.
  if (doc.doc_type === "LANDED_COST") redirect(`/purchases/landed-costs/${doc.id}`);
  // The posting carries cost of sales on every sale and the cost of stock on
  // every movement: only those who may see cost, or keep the books, see it.
  // A delivery can carry the sale itself, so it also needs sales.view.
  const seeJournal = can(user, "accounting.view")
    || (can(user, "cost.view") && (doc.doc_type !== "DELIVERY" || can(user, "sales.view")));

  const [lines, docBatches, journal, downstream, chainDocuments, attachments, docSerials, brandsInUse] =
    await Promise.all([
      getDocumentLines(id),
      getDocumentBatches(id),
      seeJournal ? getJournalForDocument(doc.journal_entry_id) : Promise.resolve([]),
      getDownstream(id),
      getChainDocuments(id),
      getDocumentAttachments(doc.company_id, id),
      serialsOnDocument(id),
      getBrandsInUse(doc.company_id),
    ]);
  // A line names its brand only once the shop carries more than one.
  const multiBrand = brandsInUse.length > 1;
  // IMEIs not shown under any line (set while the lines render); all of them
  // where there are no lines to show them under.
  let leftoverSerials: any[] = docSerials as any[];

  // Parts sold to Service (0309): the paper between two branches shows what they were sold for, never what they cost.
  const soldOver = doc.doc_type === "STOCK_TRANSFER" && doc.branch_total != null;
  if (soldOver) {
    doc.net_total = doc.gross_total = Math.abs(Number(doc.branch_total));
    for (const l of lines as any[]) { l.unit_price = l.branch_price; l.net_amount = l.gross_amount = Number(l.branch_price ?? 0) * Number(l.base_qty); }
  }

  // Goods already in and a bill already waiting for them, from this order's
  // supplier: shown on the receive form this page carries, since receiving
  // against the order is exactly the move that would double them.
  const collisions = doc.doc_type === "PURCHASE_ORDER"
    ? (await getGrirCollisions(doc.company_id)).filter((r) => r.partner_id === doc.partner_id)
    : [];

  // Bills from this supplier still waiting on goods: asked before the first
  // receipt, which is the one moment the collision notice cannot speak.
  const billsAwaiting = doc.doc_type === "PURCHASE_ORDER"
    ? await (async () => {
        const [open, raisedFrom] = await Promise.all([
          getOpenPurchaseInvoices(doc.company_id) as unknown as Promise<Array<{
            id: string; doc_no: string; doc_date: string; partner_id: string;
            lines: { itemId: string; itemName: string; qty: number }[];
          }>>,
          getBillsRaisedFromOrders(doc.company_id),
        ]);
        return open
          .filter((b) => b.partner_id === doc.partner_id)
          .map((b) => ({
            ...b,
            linked: raisedFrom.some((r) => r.bill_id === b.id && r.order_id === doc.id),
          }));
      })()
    : [];

  // Counter retail has no delivery: an order is billed, and the invoice
  // hands the goods over (docs/06-phone-retail.md, D-P1).
  const company = await getCompany();
  const retail = Boolean(company?.retail_mode);
  const landedOn = hasModule(company, "landed_cost");
  // A purchase or voucher that put something on a fixed-asset account no asset is registered for yet.
  const toRegister = hasModule(company, "fixed_assets") && canPostFa(user) && doc.status === "POSTED"
    && ["PURCHASE_INVOICE", "CASH_VOUCHER", "BANK_VOUCHER", "JOURNAL_VOUCHER"].includes(doc.doc_type)
    ? await unregisteredPurchases(user.companyId, { docId: doc.id, limit: 5 }) : [];
  // A document's amounts are stored in the base currency, whatever it was
  // priced in: a yuan bill keeps kyat in gross_total and outstanding. Those
  // figures are labelled kyat; the yuan shows beside the total and the
  // balance, at the document's own rate.
  const base = String(company?.base_currency ?? "MMK");
  // Not on a payment: it leaves foreign cash at cost, so its kyat over its rate is no yuan figure.
  const fcRate = doc.currency && doc.currency !== base
    && !["CUSTOMER_RECEIPT", "SUPPLIER_PAYMENT", "CUSTOMER_REFUND", "SUPPLIER_REFUND"].includes(doc.doc_type) ? Number(doc.exchange_rate) : 0;
  const fcSym = ({ CNY: "¥", THB: "฿", USD: "$", SGD: "S$" } as Record<string, string>)[String(doc.currency)] ?? `${doc.currency} `;
  const fcOf = (v: unknown) => fcRate > 0 && Math.abs(Number(v)) > 0.005
    ? <small className="dl-fc">{fcSym}{(Number(v) / fcRate).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</small>
    : null;
  // A delivery stage only where the shop does not use deliveries: a retail
  // shop with orders and deliveries switched on delivers, and its chain
  // must show (and link) the delivery like any other.
  // An opening receivable or payable is money owed at the start date, not a
  // sale or a purchase: it has no order or goods behind it, so no flow.
  const opening = Boolean(doc.opening_batch_id);
  // Given free (0299): nothing to invoice and nothing to pay, before or after the goods leave.
  const givenFree = doc.doc_type === "FREE_GOODS" || doc.source_doc_type === "FREE_GOODS";
  const chain = opening ? [] : (givenFree ? CHAINS.FREE_GOODS : CHAINS[doc.doc_type] ?? [doc.doc_type]).filter((s) => !(retail && !ordersAndDeliveriesOn(company) && s === "DELIVERY"));
  const totalDebit = journal.reduce((s: number, l: any) => s + Number(l.debit), 0);
  const totalCredit = journal.reduce((s: number, l: any) => s + Number(l.credit), 0);

  // What to do next, computed from this document alone — the whole point is
  // not making the user go find themselves in a separate list.
  const isOpenOrder = (doc.doc_type === "SALES_ORDER" || doc.doc_type === "PURCHASE_ORDER") && doc.status === "POSTED";
  const isInvoice = (doc.doc_type === "SALES_INVOICE" || doc.doc_type === "PURCHASE_INVOICE") && doc.status === "POSTED";

  // Real documents behind each stage of the chain, not just the stage's
  // name — resolved from whatever's actually connected to this one via
  // source_document_id, in either direction. Payment sits outside that
  // chain (it allocates against invoices, it isn't sourced from one), so
  // it gets its own lookup once an invoice is found.
  /**
   * Every document at each stage, not the first one found.
   *
   * An order delivered in two runs has two deliveries, and .find() showed one
   * of them — so the strip said DEL…002 and a reader had no way to know a
   * second existed. Related documents below had them both the whole time,
   * which is the tell: the data was right and the summary above it was not.
   */
  const stageDocs: Record<string, { id: string; doc_no: string }[]> = {};
  const stageDoc: Record<string, { id: string; doc_no: string } | null> = {};
  // A payment is joined to its chain by what it paid, not by a source
  // document: trace back up from each bill it was applied to.
  // ponytail: first 10 bills only; the panel's "Applied to" list has them all.
  const isPayment = doc.doc_type === "SUPPLIER_PAYMENT" || doc.doc_type === "CUSTOMER_RECEIPT";
  const flowDocs = isPayment
    ? [...new Map((await Promise.all(((await getPaidInvoices(doc.id)) as any[]).slice(0, 10).map((i) => getChainDocuments(i.id))))
        .flat().map((d: any) => [d.id, d])).values()]
    : (chainDocuments as any[]);
  for (const step of chain) {
    if (step === "SUPPLIER_PAYMENT" || step === "CUSTOMER_RECEIPT") continue;
    stageDocs[step] = flowDocs.filter((d) => d.doc_type === step);
    stageDoc[step] = stageDocs[step][0] ?? null;
  }
  const invoiceStep = chain.includes("PURCHASE_INVOICE") ? "PURCHASE_INVOICE" : "SALES_INVOICE";
  const paymentStep = chain.includes("SUPPLIER_PAYMENT") ? "SUPPLIER_PAYMENT" : "CUSTOMER_RECEIPT";
  if (chain.includes(paymentStep)) {
    // Every payment on every bill at the invoice stage: a bill paid in two
    // goes, or two bills on one receipt, each show their own.
    stageDocs[paymentStep] = (await getSettlingPayments((stageDocs[invoiceStep] ?? []).map((d) => d.id))) as any[];
    if (isPayment && !stageDocs[paymentStep].some((d) => d.id === doc.id)) stageDocs[paymentStep].unshift({ id: doc.id, doc_no: doc.doc_no });
    stageDoc[paymentStep] = stageDocs[paymentStep][0] ?? null;
  }

  // Only offer to match this document against its counterpart if it
  // actually has an outstanding GR/IR clearing balance — not just "no
  // downstream document yet." A document that never touched GR/IR clearing
  // in the first place (an old purchase invoice that posted straight to
  // Inventory, from before this pattern existed) has nothing to clear, and
  // matching one to a fresh receipt would double-count the stock it already
  // recorded rather than reconcile anything.
  const isGr = doc.doc_type === "GOODS_RECEIPT" && doc.status === "POSTED";
  // What freight and duty added to this receipt's phones, for those who see cost.
  const landed = isGr && can(user, "cost.view") ? await receiptLandedSummary(user.companyId, doc.id) : null;
  // The full landed-cost editor only earns its button when the company uses
  // more than Carriage Inward; otherwise Record carriage inward covers it.
  const [{ others }] = landed ? await sql`
    select count(*)::int as others from landed_cost_type
     where company_id = ${user.companyId} and is_active and code <> 'CARRIAGE'` : [{ others: 0 }];
  const isPi = doc.doc_type === "PURCHASE_INVOICE" && doc.status === "POSTED";
  // The carriage on these goods, read back in Record carriage inward's own sheet —
  // a charge entered with the document and one recorded later read alike.
  const applied = (isGr || isPi) && can(user, "cost.view")
    ? await appliedCarriage(user.companyId, isGr ? [doc.id] : await receiptsOfBill(doc.id)) : [];
  // The sales mirror: a delivery moves the goods and a sales invoice bills
  // them, exactly as a receipt and a purchase invoice do. Same two questions,
  // so the same panel answers them in the sales vocabulary.
  const isDel = doc.doc_type === "DELIVERY" && doc.status === "POSTED" && !givenFree;
  const isSi = doc.doc_type === "SALES_INVOICE" && doc.status === "POSTED";
  // Cash or credit is a question only an invoice answers. A receipt, a
  // payment or a voucher moved real money, so it says where: the cash or
  // bank account on its journal, or the channel it came through.
  const MONEY_DOCS = ["CASH_VOUCHER", "BANK_VOUCHER", "CUSTOMER_RECEIPT", "SUPPLIER_PAYMENT", "CUSTOMER_REFUND", "SUPPLIER_REFUND", "CASH_TRANSFER"];
  const isInvoiceDoc = doc.doc_type === "SALES_INVOICE" || doc.doc_type === "PURCHASE_INVOICE";
  const moneyAccounts = MONEY_DOCS.includes(doc.doc_type) && doc.journal_entry_id
    // Money a hundi agent holds or paid (0282) counts too, with the agent named.
    ? ((await sql`select distinct a.code, case when s.role is null then a.name else a.name || ' · ' || bp.name end as name
                    from journal_line jl join account a on a.id = jl.account_id
                    left join system_account s on s.account_id = a.id and s.role in ('HUNDI_ADVANCE', 'HUNDI_PAYABLE')
                    left join business_partner bp on bp.id = jl.partner_id
                   where jl.journal_entry_id = ${doc.journal_entry_id} and (a.is_cash_account or s.role is not null)
                   order by a.code`) as unknown as { code: string; name: string }[])
    : [];
  // Tax the customer kept back on a receipt (0292), with its certificate.
  const [withheld] = doc.doc_type === "CUSTOMER_RECEIPT" && doc.journal_entry_id
    ? ((await sql`select sum(jl.base_amount)::float as amount, max(jl.memo) as memo
                    from journal_line jl join system_account s on s.account_id = jl.account_id and s.role = 'WHT_RECEIVABLE'
                   where jl.journal_entry_id = ${doc.journal_entry_id} having sum(jl.base_amount) <> 0`) as unknown as { amount: number; memo: string | null }[])
    : [];
  /** True on the document that moves goods, false on the one that bills. */
  const movesGoods = isGr || isDel;
  const gk = isGr || isPi ? "Rcv" : "Dlv";
  const grirOutstanding = (isGr || isPi) ? await isGrirOutstanding(doc.id) : false;

  // Goods that arrived without saying which order they answered, and orders
  // still waiting for them. Offered on the document that moved the goods,
  // because that is where someone stands when they notice the order behind it
  // still reads as never received.
  const linkable = movesGoods
    ? await getLinkableOrders(doc.company_id, doc.id)
    : { lines: [], openLines: [] };

  // Every version of this number. One row for anything never corrected, which
  // is nearly everything — the trail renders nothing at all in that case.
  const hideValue = !soldOver && hidesTotal(user, doc.doc_type);
  const versions = ((await getDocumentVersions(
    doc.company_id, doc.doc_no)) as unknown as DocumentVersion[])
    .map((v) => (hideValue ? { ...v, gross_total: 0 } : soldOver ? { ...v, gross_total: doc.gross_total } : v));
  const versionTrail = <VersionTrail versions={versions} currentId={doc.id} />;
  // How much of a receipt has gone back to the supplier. Its posting status
  // cannot say this — it posted, and the goods did arrive — so a receipt whose
  // hundred units were all returned reads exactly like one whose goods are
  // still on the shelf unless this is shown beside it.
  const returned = doc.doc_type === "GOODS_RECEIPT"
    ? await getReturnedAgainst(doc.id)
    : null;

  const versionBadge = (
    <>
      <VersionBadge
        version={Number(doc.version ?? 1)}
        superseded={!!doc.superseded_by_document_id}
      />
      {returned && (
        <ReturnedBadge
          received={returned.received}
          returned={returned.returned}
          state={returned.state}
        />
      )}
    </>
  );

  const isPostedOrder = ["PURCHASE_ORDER", "SALES_ORDER"].includes(doc.doc_type)
    && doc.status === "POSTED";
  // Fetched once here rather than inside the order branch below: the
  // correction dialog sits with the figures, which are built before the page
  // splits into its two render paths. Every order, not only a standing one —
  // a superseded version still has to render its own lines, which is the
  // whole point of keeping it readable.
  const orderProgress = ["PURCHASE_ORDER", "SALES_ORDER"].includes(doc.doc_type)
    ? ((await getOrderProgress(doc.id, doc.doc_type)) as Record<string, unknown>[])
    : [];
  const orderState = isPostedOrder
    ? await getOrderOutstanding(doc.company_id, doc.id)
    : { outstanding: 0, isClosed: false };
  const closure = isPostedOrder ? await getOrderClosure(doc.id) : null;
  // Goods its receipts or deliveries brought that the order never asked for.
  const offOrder = isPostedOrder ? (await sql`
    select i.name, sum(dl.base_qty)::float as qty, d.doc_no as "docNo"
      from document d
      join document_line dl on dl.document_id = d.id
      join item i on i.id = dl.item_id
     where d.source_document_id = ${doc.id} and d.status = 'POSTED'
       and d.doc_type in ('GOODS_RECEIPT', 'DELIVERY')
       and dl.item_id not in (select item_id from document_line where document_id = ${doc.id})
     group by i.name, d.doc_no, d.posting_date
     order by d.posting_date, d.doc_no, i.name`) as unknown as OffOrderReceived[] : [];
  // What closing or reopening would be deciding about, and what it leaves
  // alone — read here so the confirmation shows the same figures the engine
  // will record.
  const cancellation = isPostedOrder
    ? await getOrderCancellation(doc.company_id, doc.id)
    : null;

  // Goods already recorded that could answer this order — offered here,
  // where somebody is standing when they notice the order is short.
  const linkableGoods = isPostedOrder
    ? await getLinkableFulfilments(doc.company_id, doc.id)
    : { orderLines: [], candidates: [] };



  // Line-level settlement: how much of this receipt has been invoiced, or of
  // this invoice received, and by which documents. Replayed through the same
  // matcher the posting engine uses, so the page cannot claim a line is
  // settled that the ledger still holds open.
  // A counter sale handed the goods over itself: there is no delivery to
  // match it against, so no "not delivered" to report.
  // One billed from a delivery (a retail shop with deliveries switched on) has one.
  const fromDelivery = (chainDocuments as any[]).some((d) => d.doc_type === "DELIVERY");
  // A counter sale handed the goods over itself: its delivery stage was not
  // needed, not still owed.
  const counterSale = isSi && retail && !doc.to_deliver && !fromDelivery;
  const match = (isGr || isPi || isDel || (isSi && !(retail && !doc.to_deliver && !fromDelivery)))
    ? await getMatchStatus(doc.id) : null;
  // A bill of services or office/asset purchases moves no goods: no receipt or delivery to wait for.
  const nothingToMove = (isPi || isSi) && !(await sql`
    select bool_or(i.is_stocked) as any from document_line dl join item i on i.id = dl.item_id
     where dl.document_id = ${doc.id}`)[0]?.any;

  // What voiding would do, and what stands in the way. The same analysis the
  // engine re-runs before it writes, so the screen cannot promise something
  // the action then refuses.
  const voidPlan = doc.status === "POSTED" ? await planVoid(doc.id, { hideValue: hidesTotal(user, doc.doc_type) }) : null;

  /**
   * What voiding this would put back on the shelf, and therefore whether the
   * question has to be asked at all.
   *
   * Two documents can have units to restore. A counter sale composed the
   * delivery that took the stock out, so undoing the sale undoes that too.
   * And a delivery raised on its own issued the stock itself — which the void
   * rules now allow back while nothing has been issued behind it.
   *
   * Either way nobody should be able to do it without saying where the goods
   * actually are, because the answer decides which document this should be:
   * a void if they never left, a return if the customer has them.
   */
  const [restores] = doc.status === "POSTED"
    ? (await sql`
        select coalesce(sum(units), 0)::float as units from (
          -- stock a document this one composed took out
          select sum(-sm.qty) as units
            from stock_movement sm
            join document child on child.id = sm.document_id
           where child.lifecycle_owner_id = ${doc.id}
             and child.status = 'POSTED' and sm.qty < 0
          union all
          -- stock this document took out itself (a counter-sale invoice moves its own, as the void engine counts)
          select sum(-sm.qty) as units
            from stock_movement sm
           where sm.document_id = ${doc.id} and sm.qty < 0
             and ${doc.doc_type} in ('DELIVERY', 'SALES_INVOICE')
        ) restorable`) as unknown as { units: number }[]
    : [{ units: 0 }];

  /* Who the document is with, as the details block names them: how to reach
     them and what credit they have. A read, nothing more. */
  const [partnerInfo] = doc.partner_id ? ((await sql`
    select phone, email, address, township, contact_person,
           payment_terms_days::int as terms, credit_limit::float as credit_limit
      from business_partner where id = ${doc.partner_id}`) as unknown as {
        phone: string | null; email: string | null; address: string | null; township: string | null;
        contact_person: string | null; terms: number | null; credit_limit: number | null }[]) : [];
  const SALES_SIDE = new Set(["SALES_ORDER", "FREE_GOODS", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT", "SALES_RETURN", "CREDIT_NOTE", "CUSTOMER_REFUND"]);
  const BUY_SIDE = new Set(["PURCHASE_ORDER", "GOODS_RECEIPT", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT", "PURCHASE_RETURN", "DEBIT_NOTE", "SUPPLIER_REFUND"]);
  const partyWord = SALES_SIDE.has(doc.doc_type) ? tx("party.customer") : BUY_SIDE.has(doc.doc_type) ? tx("party.supplier") : tx("party.partner");
  /**
   * A stock adjustment has no partner. It says why instead: a count
   * difference, or a write-off charged to Inventory Damage (0225), and the
   * receipt the written-off units came in on.
   */
  const adjFacts = doc.doc_type === "STOCK_ADJUSTMENT" ? (await sql`
    select (select a.code || ' ' || a.name from journal_line jl join account a on a.id = jl.account_id
             where jl.journal_entry_id = ${doc.journal_entry_id ?? null} and ${doc.foc_reason_id ?? null}::uuid is null
               and a.id in (select account_id from system_account
                             where company_id = ${doc.company_id} and role in ('INVENTORY_DAMAGE', 'STOCK_ADJUSTMENT'))
             limit 1) as charged_to,
           exists (select 1 from journal_line jl join system_account s on s.account_id = jl.account_id
                    where jl.journal_entry_id = ${doc.journal_entry_id ?? null}
                      and s.company_id = ${doc.company_id} and s.role = 'INVENTORY_DAMAGE') as write_off,
           coalesce((select json_agg(distinct jsonb_build_object('id', sd.id, 'no', sd.doc_no))
                       from document_line dl join document_line sl on sl.id = dl.source_line_id
                       join document sd on sd.id = sl.document_id
                      where dl.document_id = ${doc.id}), '[]'::json) as sources`)[0] as
    { charged_to: string | null; write_off: boolean; sources: { id: string; no: string }[] } : null;

  // What this document is genuinely linked to, in both directions. Shown
  // alongside the workflow pipeline rather than instead of it: the pipeline
  // is the shape a sale usually takes and carries the "create the next one"
  // links, while this states only what exists — including the headings with
  // nothing under them.
  const related = await getRelatedDocuments(doc.id);

  /**
   * Where the next stage of the chain gets created from this document.
   *
   * Only the step immediately after this one: a purchase order can be
   * received, a receipt can be invoiced, and nothing further down has
   * anything to be made from yet. This is what makes the pipeline walkable
   * forwards — clicking Delivery on an order takes you to that order's
   * delivery, carrying the order with it, so the invoice at the end can show
   * which order it belongs to.
   */
  const nextStageHref = (stageType: string): string | null => {
    if (doc.status !== "POSTED") return null;
    const from = doc.doc_type;
    if (from === "PURCHASE_ORDER" && stageType === "GOODS_RECEIPT")
      return `/purchases/receive?order=${doc.id}`;
    if (from === "SALES_ORDER" && stageType === "DELIVERY")
      return `/sales/deliver?order=${doc.id}`;
    if (retail && from === "SALES_ORDER" && stageType === "SALES_INVOICE")
      return `/sales/new?order=${doc.id}`;
    if (from === "GOODS_RECEIPT" && stageType === "PURCHASE_INVOICE")
      return `/purchases/new?goods_receipt_id=${doc.id}`;
    if (from === "DELIVERY" && stageType === "SALES_INVOICE")
      return `/sales/new?delivery_id=${doc.id}`;
    // An invoice raised "deliver later" still owes the goods. The pending
    // list is where that delivery is posted, and without this the chain runs
    // forwards everywhere except the one place it is actually waiting.
    if ((from === "SALES_INVOICE" || from === "FREE_GOODS") && stageType === "DELIVERY" && doc.to_deliver)
      return "/sales/deliver/parcels";
    return null;
  };

  // A voided document must say so on its face. Finding out only by noticing
  // the status pill, on a document whose figures all still read normally, is
  // how someone acts on a number that has already been reversed.
  // A consigned sale whose settlement was voided: the goods are sold, the
  // consignor's payable is not standing, and nothing else in the product can
  // put that right.
  const unsettledConsignment =
    doc.doc_type === "SALES_INVOICE" && doc.status === "POSTED" && doc.source_id
      ? await getUnsettledConsignment(doc.company_id, doc.source_id)
      : [];

  const voidInfo = doc.status === "REVERSED" ? (await sql`
    select r.id, r.doc_no, to_char(r.doc_date, 'YYYY-MM-DD') as doc_date,
           d.void_reason,
           s.id as replacement_id, s.doc_no as replacement_no
      from document d
      left join document r on r.id = d.reversed_by_document_id
      left join document s on s.supersedes_document_id = d.id
     where d.id = ${doc.id}`)[0] as unknown as {
       id: string | null; doc_no: string | null; doc_date: string | null;
       void_reason: string | null;
       replacement_id: string | null; replacement_no: string | null;
     } | undefined : undefined;
  const openToMatch = match ? match.lines.some((l) => l.remaining > 0) : grirOutstanding;
  // A voided document and the reversal that undid it are finished: nothing bills or receives against them.
  const live = doc.status === "POSTED" && !doc.reverses_document_id;
  const needsInvoiceMatch = isGr && live && openToMatch;
  const needsReceiptMatch = isPi && live && openToMatch;

  // A delivery with no invoice against it yet — the sales-side mirror of
  // needsInvoiceMatch, just off the chain link itself rather than a
  // clearing-account view, since a delivery never touches GR/IR.
  /**
   * Where "the goods went back" leads, for a goods receipt.
   *
   * Against the receipt while nobody has billed for it: what that receipt
   * created was an accrual, and the return takes it off. Once a bill exists
   * the return has to name the bill instead — the supplier has asked for
   * money, so what goes back is a credit against it, and clearing the accrual
   * would leave the invoice standing in full for goods that are gone. The
   * engine refuses the wrong one; this stops the screen offering it.
   */
  const returnRoute = await (async () => {
    if (doc.doc_type !== "GOODS_RECEIPT" || doc.status !== "POSTED") return null;
    const [billed] = await sql`
      select d.id, d.doc_no from document d
       where d.company_id = ${doc.company_id}
         and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
         and (fn_current_document(d.source_document_id) = fn_current_document(${doc.id})
           or fn_current_document(${doc.source_document_id}) = fn_current_document(d.id))
       limit 1`;
    return billed
      ? { href: `/purchases/returns/new?source=${billed.id}`,
          label: tx("returnAgainstBill", { no: String(billed.doc_no) }) }
      : { href: `/purchases/returns/new?source=${doc.id}`,
          label: tx("returnFromReceipt") };
  })();

  // Units of an optional-serial product from this receipt still on the shelf without a serial (2026-11-29).
  const [serialRoom] = doc.doc_type === "GOODS_RECEIPT" && doc.status === "POSTED" && !doc.reverses_document_id ? await sql`
    select exists (
      select 1 from document_line dl
        join item i on i.id = dl.item_id and i.identity = 'OPTIONAL'
        join stock_movement sm on sm.document_line_id = dl.id and sm.qty > 0
        join stock_lot lot on lot.stock_movement_id = sm.id
        join v_stock_lot_open o on o.lot_id = lot.id
       where dl.document_id = ${doc.id}
         and o.qty_remaining > (select count(*) from v_stock_serial_available a where a.stock_lot_id = lot.id)
    ) as any` : [];
  // Units this receipt refused (D-P7), and how many still wait in quarantine.
  // A bill that took its goods in itself shows its receipt's, since that is where its user is.
  const [ownReceipt] = doc.doc_type === "PURCHASE_INVOICE" && doc.status === "POSTED" ? await sql`
    select id from document where lifecycle_owner_id = ${doc.id} and doc_type = 'GOODS_RECEIPT' and status = 'POSTED'` : [];
  const defectsOf: string | null = doc.doc_type === "GOODS_RECEIPT" ? doc.id : ownReceipt?.id ?? null;
  const refused = defectsOf ? await rejectedOnReceipt(defectsOf) as any[] : [];
  // Units of this receipt still on the shelf, which could yet be found faulty (0224).
  const [reportable] = doc.doc_type === "GOODS_RECEIPT" && doc.status === "POSTED" ? await sql`
    select exists (
      select 1 from document_line dl join item i on i.id = dl.item_id
       where dl.document_id = ${doc.id} and dl.reject_reason is null and i.is_stocked
         and case when i.tracks_serial then exists (
               select 1 from stock_serial_event e
                 join stock_lot lot on lot.id = e.lot_id
                 join stock_movement sm on sm.id = lot.stock_movement_id
                 join v_stock_serial v on v.serial_id = e.serial_id and v.status = 'IN_STOCK'
                 join location vl on vl.id = v.location_id and not vl.is_quarantine
                where e.event = 'RECEIVED' and sm.document_line_id = dl.id
                  and not exists (select 1 from fault_report fr where fr.serial_id = e.serial_id))
              else dl.base_qty > coalesce((select sum(fr.qty) from fault_report fr where fr.receipt_line_id = dl.id), 0)
              end) as any` : [];
  /** Where a defect row's units are now: still in quarantine, written off
   *  (0225), or back with the supplier. */
  const defectSplit = (r: any) => {
    const us = r.units as any[];
    if (us.length) {
      const held = us.filter((u) => u.stillHeld).length;
      const off = us.filter((u) => u.writtenOff).length;
      return { held, off, back: us.length - held - off };
    }
    const off = Number(r.written_off ?? 0);
    const back = Number(r.returned);
    return { held: Math.max(0, Number(r.qty) - back - off), off, back };
  };
  /** "In quarantine." / "Written off." / "1 in quarantine, 1 returned to supplier." */
  const defectWords = (sp: { held: number; off: number; back: number }) => {
    const parts = [sp.held > 0 ? ["quarantine", sp.held] : null, sp.back > 0 ? ["returned", sp.back] : null,
      sp.off > 0 ? ["writtenOff", sp.off] : null].filter(Boolean) as [string, number][];
    if (parts.length === 0) return "";
    if (parts.length === 1) return tx(`defect.${parts[0][0]}One`);
    return tx("defect.list", { list: parts.map(([w, k]) => tx(`defect.${w}N`, { n: k })).join(", ") });
  };
  // Goods counted in boxes are said in boxes: 12 pieces of soap is 1 BOX.
  const defectPacks = refused.length ? await sql`
    select iu.item_id, u.code, iu.factor::float as factor, b.code as base
      from v_item_pack iu join uom u on u.id = iu.uom_id join item i on i.id = iu.item_id join uom b on b.id = i.base_uom_id
     where not iu.standard and iu.item_id = any(${refused.map((r) => r.item_id)})` as any[] : [];
  const boxed = (itemId: string, qty: number) => {
    const p = defectPacks.filter((x) => x.item_id === itemId);
    return p.length ? packSplit(qty, p, p[0].base) ?? `${qty} ${p[0].base}` : null;
  };
  const refusedHeld = refused.reduce((t, r) => t + defectSplit(r).held, 0);

    const needsSalesInvoice = isDel && !stageDoc["SALES_INVOICE"];

  /**
   * What the invoice this button opens would actually come to.
   *
   * It used to show the delivery's own gross_total, copied from the purchase
   * side where it is right: a bill owes what the goods cost, so a receipt's
   * total is the bill's total. A delivery is the opposite — it moves stock out
   * at cost and charges nobody — so the same expression put COGS on a button
   * offering to invoice a customer. Twenty-five cartons costing 2,000 and
   * agreed at 5,000 read as 50,000 next to an invoice that would raise
   * 125,000.
   *
   * Read from getOpenDeliveries, which is what the sales voucher itself
   * prices from, so the figure on the button and the figure on the form
   * cannot disagree. Null where no order agreed a price: the voucher falls
   * back to the price list at billing time, and a number guessed here would
   * be a different wrong answer rather than no answer.
   */
  let salesInvoiceValue: number | null = null;
  if (needsSalesInvoice && can(user, "sales.view")) {
    const open = (await getOpenDeliveries(doc.company_id, [doc.id])) as unknown as {
      id: string; lines: { qty: number; orderPrice: number | null }[];
    }[];
    const mine = open.find((d) => d.id === doc.id);
    if (mine && mine.lines.length > 0 && mine.lines.every((l) => l.orderPrice !== null)) {
      salesInvoiceValue = mine.lines.reduce((t, l) => t + l.qty * (l.orderPrice ?? 0), 0);
    }
  }

  // A delivery and a stock transfer charge nobody: the figure on the line is
  // what the goods cost leaving inventory, not what anyone is paying. Calling
  // that "Price" reads as a bill the customer never received — and a
  // free-of-charge line, which must carry a zero price, would then look like
  // it cost the company nothing to give away.
  // Gift baskets (0303): what went in and what came out cancel, so the lines have no total of their own.
  const basketWork = doc.doc_type === "BASKET_MADE" || doc.doc_type === "BASKET_OPENED";
  const valuedAtCost = doc.doc_type === "DELIVERY" || (doc.doc_type === "STOCK_TRANSFER" && !soldOver) || basketWork;
  const valueLabel = valuedAtCost ? tx("cost") : tx("price");

  // On those documents the per-unit figure is derived from the line's value
  // rather than read from unit_price, because a free-of-charge line is
  // required to store a zero there. The goods still cost what they cost, and
  // net_amount is where that is kept.
  const unitValue = (l: any) => {
    if (!valuedAtCost) return l.unit_price;
    const q = Number(l.entered_qty ?? l.base_qty ?? 0);
    return q === 0 ? l.unit_price : Number(l.net_amount ?? 0) / q;
  };

  // Every line of a posted purchase order, with whatever the supplier has
  // said about it. Not gated on the order still being open: a supplier's
  // record of moving a date stays worth reading after the goods are in.
  const confirmationLines =
    doc.doc_type === "PURCHASE_ORDER" && doc.status === "POSTED"
      ? await getOrderConfirmations(doc.id)
      : [];

  let orderLines: {
    lineId: string; itemId: string; itemCode: string; itemName: string;
    remainingQty: number; expectedPrice: number; tracksSerial?: boolean;
  }[] = [];
  let stockByLocation: Array<{ item_id: string; location_id: string; qty_on_hand: string }> = [];
  if (isOpenOrder) {
    const open = doc.doc_type === "SALES_ORDER"
      ? await getOpenSalesOrders(doc.company_id)
      : await getOpenPurchaseOrders(doc.company_id);
    orderLines = (open as any[])
      .filter((r) => r.order_id === doc.id)
      .map((r) => ({
        lineId: r.line_id, itemId: r.item_id, itemCode: r.item_code, itemName: r.item_name,
        uomCode: r.uom_code ?? undefined,
        remainingQty: Number(r.remaining_qty), expectedPrice: Number(r.expected_price ?? 0),
        tracksSerial: !!r.tracks_serial,
      }));
    if (doc.doc_type === "SALES_ORDER") {
      stockByLocation = (await getStockByLocation(doc.company_id)) as never;
    }
  }

  const outstanding = isInvoice ? await getDocumentOutstanding(doc.id) : 0;
  // Cash on delivery (0233): owed and earned only as parcels are handed over.
  const isCod = doc.doc_type === "SALES_INVOICE" && doc.payment_type === "COD" && doc.status === "POSTED" && !!doc.ar_on_handover;
  const courierName = doc.payment_type === "COD" && doc.courier_id ? (doc.courier_name as string) : null;
  const driverName = doc.payment_type === "COD" && doc.driver_id ? (doc.driver_name as string) : null;
  const [cod, codDrivers, codCouriers, codAccounts] = isCod ? await Promise.all([
    codSheet(doc.id, user.companyId),
    sql`select id, name from driver where company_id = ${user.companyId} and is_active order by name`,
    sql`select id, name from business_partner where company_id = ${user.companyId} and is_courier and is_active order by name`,
    codMoneyAccounts(user.companyId),
  ]) : [null, [], [], []];
  /* Where a sale's goods are (0233): a delivery proves only that they left.
     Delivered needs an event: the customer took it at the counter, a COD
     handover, a confirmed arrival or a trip stop marked delivered. */
  const dispatches = doc.status === "POSTED" && (doc.doc_type === "SALES_INVOICE" || doc.doc_type === "DELIVERY") && !isCod ? await sql`
    select d.id, d.doc_no,
           exists (select 1 from dispatch_event e where (e.parcel_id = d.id and e.kind in ('DELIVERED', 'HANDED_OVER'))
                      or (e.document_id = d.id and e.kind in ('HANDED_OVER', 'PART_RECEIVED')))
             or exists (select 1 from delivery_trip_stop ts where ts.document_id = d.id and ts.status = 'DELIVERED') as arrived
      from document d
     where d.doc_type = 'DELIVERY' and d.status = 'POSTED' and d.reversed_by_document_id is null
       and (d.id = ${doc.doc_type === "DELIVERY" ? doc.id : doc.source_document_id ?? null}
            or (${doc.doc_type === "SALES_INVOICE"} and d.source_document_id = ${doc.id}))
     order by d.doc_date, d.doc_no` as unknown as { id: string; doc_no: string; arrived: boolean }[] : [];
  const notArrived = dispatches.filter((d) => !d.arrived);
  // Not cash on delivery (0300): what is on the way to the customer, sold only once they receive it.
  const onWay = doc.status === "POSTED" && !isCod && (doc.doc_type === "SALES_INVOICE" || doc.doc_type === "FREE_GOODS")
    ? (await invoiceParcels(doc.id)).filter((p) => p.state === "OUT" || p.state === "NOT_HOME" || p.state === "REFUSED") : [];
  const wayWord = onWay.length === 0 ? null : onWay.every((p) => p.state === "REFUSED") ? "codShort.returnTransit" : "outForDelivery";
  // Between two of the shop's own warehouses: there is no partner to show.
  const ownMove = doc.doc_type === "STOCK_TRANSFER" && !doc.partner_id;
  const ends = <>
    <div><dt>{ownMove ? tway("fromLabel") : tx("warehouse")}</dt><dd>{doc.location_code ? `${doc.location_name}` : "—"}
      {doc.location_code && <span className="dl-code"> {doc.location_code}</span>}</dd></div>
    {doc.to_location_name && <div><dt>{tway("toLabel")}</dt><dd>{doc.to_location_name}</dd></div>}
  </>;
  const transfer = doc.doc_type === "STOCK_TRANSFER" && doc.status === "POSTED" ? await transferOnWay(doc.id) : null;
  const may = transfer?.open.length && can(user, "inventory.manage") ? await myLocations() : undefined;
  const codState = cod
    ? cod.parcels.some((p) => p.state === "REFUSED") ? "returnTransit"
      : cod.parcels.some((p) => p.state === "OUT" || p.state === "NOT_HOME") ? "out"
      : cod.toDispatch.some((l) => l.qty > 0) ? (cod.parcels.some((p) => p.state === "HANDED_OVER") ? "partDelivered" : "waiting")
      : cod.parcels.some((p) => p.state === "HANDED_OVER") ? "delivered" : "returned"
    : null;
  const codOk = codState === "delivered" || codState === "partDelivered";
  // A customer return that still owes the customer money back.
  const refundable = (doc.doc_type === "SALES_RETURN" || doc.doc_type === "CREDIT_NOTE") && doc.status === "POSTED"
    ? Number((await getRefundableReturns(doc.company_id, null, doc.id))[0]?.refundable ?? 0) : 0;
  // A debit note on a bill already paid: what the supplier still owes back.
  // A sale that is one half of a trade-in can be undone whole (0209).
  const isTradeIn = doc.doc_type === "SALES_INVOICE" && doc.status === "POSTED" && can(user, "documents.void")
    && (await sql`select 1 from trade_in where sale_id = ${doc.id}`).length > 0;
  const supplierRefundable = doc.doc_type === "DEBIT_NOTE" && doc.status === "POSTED"
    ? (await refundableOnDebitNote(sql as never, doc.id)).refundable : 0;

  /**
   * Money this partner already handed over, waiting for a bill. Offered on the
   * invoice because that is where somebody is standing when they notice the
   * customer has a deposit — and because the alternative is recording the same
   * money twice.
   */
  const advances = isInvoice && outstanding > 0
    ? ((await getAdvancesFor(doc.company_id, doc.id)) as Record<string, unknown>[])
    : [];
  // What advances already paid of this bill: the invoice's Advance Pay line.
  const advanceApplied = isInvoice && doc.doc_type === "SALES_INVOICE" ? Number((await sql`
    select coalesce(sum(pa.amount), 0) as a
      from payment_allocation pa join document x on x.id = pa.applied_by_document_id
     where pa.invoice_id = ${doc.id} and x.doc_type = 'ADVANCE_APPLICATION' and x.status = 'POSTED'`)[0].a) : 0;

  // Who raised it, who posted it, what is still owed on it, and what has
  // happened since. Every document has this; only the figures beside it
  // differ by type.
  const people = await getDocumentPeople(doc.id);

  // A purchase invoice has two things outstanding that move independently.
  // Shown as two, because one combined status hides whichever is the problem.
  // Both invoice types: a customer invoice paid in full with nothing shipped
  // is exactly as wrong as a supplier one, and hides the same way behind a
  // single status.
  const isSalesInvoice = doc.doc_type === "SALES_INVOICE";

  /**
   * Which route this transaction took. Only on invoices, where the question
   * "why has this no order?" actually gets asked — an order or a receipt is
   * self-evidently the start of its own chain.
   */
  const origin = (doc.doc_type === "PURCHASE_INVOICE" || isSalesInvoice)
    ? await getTransactionOrigin(doc.company_id, doc.id)
    : null;
  const progress = (doc.doc_type === "PURCHASE_INVOICE" || isSalesInvoice)
    && doc.status === "POSTED"
    ? await getInvoiceProgress(doc.company_id, doc.id)
    : null;
  const tasks = people.tasks as never as Parameters<typeof TaskBanner>[0]["tasks"];

  /**
   * The two or three numbers this kind of document is about, in the order
   * they read as a sentence: what arrived, what was billed, what is still
   * owed. Only the outstanding one is toned, because a tile with a colour is
   * making a claim and most of these are just facts.
   */
  const stats: DocStat[] = [];
  // The unit these quantities are in, taken from the lines rather than
  // assumed: "40" means nothing and "40 PCS" means something. These totals
  // are all counted in pieces, whatever pack a line was entered in.
  const unitWord = (lines[0] as any)?.base_uom_code ?? undefined;
  // A matched quantity in the unit its line is written in, where the shop trades in packs: "2 PKT", not 60.
  const inPacks = unitPacksOn(company);
  const lineUnits = new Map((lines as any[]).map((l) => [l.id as string, l]));
  const said = (lineId: string, n: number | string) => {
    const l = inPacks ? lineUnits.get(lineId) : null;
    return l?.base_uom_code ? soldAs(Number(n), { pack: l.uom_code, factor: Number(l.conversion_factor), base: l.base_uom_code }) : qty(n as never);
  };
  if (movesGoods && match) {
    const total = match.lines.reduce((t, l) => t + Number(l.qty), 0);
    const done = match.lines.reduce((t, l) => t + Number(l.settled), 0);
    // Refused at the door or sent back on a return: never to be billed.
    const out = match.lines.reduce((t, l) => t + Number(l.rejected) + Number(l.returned), 0);
    const left = match.lines.reduce((t, l) => t + Number(l.remaining), 0);
    stats.push(
      { icon: PackageCheck, label: tx(`goods${gk}`), value: qty(String(total)),
        unit: unitWord, note: tx("onDateStat", { date: shortDate(doc.doc_date) }) },
      { icon: FileText, label: movesGoods && isDel ? tx("billedToCustomer") : tx("billedToSupplier"),
        value: qty(String(done)), unit: unitWord,
        note: done === 0 ? tx("notYetInvoiced") : tx("invoiced") },
      { icon: Clock, label: tx("unbilledQty"), value: qty(String(left)), unit: unitWord,
        note: left > 0 ? (isDel ? tx("awaitingSalesInvoice") : tx("awaitingSupplierInvoice"))
          : out > 0 ? tx("nothingOutstandingBut", { n: qty(String(out)) }) : tx("nothingOutstanding"),
        tone: left > 0 ? "warn" : "ok" },
    );
  } else if (isInvoice && !progress) {
    stats.push(
      { icon: CircleDollarSign, label: tx("invoiceTotal"), value: money(doc.gross_total),
        // What the total is made of, when some of it is tax. Silent when
        // there is none, so an untaxed invoice reads exactly as before.
        note: Number(doc.tax_total) !== 0
          ? tx("plusTax", { net: money(doc.net_total), tax: money(doc.tax_total) })
          : undefined },
      { icon: Wallet, label: tx("paid"), value: money(cod ? cod.paid : Number(doc.gross_total) - outstanding),
        tone: outstanding === 0 ? "ok" : undefined },
      { icon: Clock, label: tx("outstanding"), value: money(outstanding),
        note: outstanding > 0 && doc.due_date ? tx("dueOn", { date: shortDate(doc.due_date) }) : undefined,
        tone: outstanding > 0 ? "warn" : "ok" },
    );
  } else if (isPostedOrder) {
    const [totals] = await sql`
      select coalesce(sum(ordered), 0)::float as ordered,
             coalesce(sum(fulfilled), 0)::float as fulfilled
        from v_order_outstanding where order_id = ${doc.id}`;
    const ordered = Number(totals?.ordered ?? 0);
    const fulfilled = Number(totals?.fulfilled ?? 0);
    stats.push(
      { icon: Boxes, label: tx("ordered"), value: qty(String(ordered)), unit: unitWord },
      { icon: Truck, label: doc.doc_type === "SALES_ORDER" ? tx("delivered") : tx("received"),
        value: qty(String(fulfilled)), unit: unitWord },
      { icon: Clock, label: tx("remaining"), value: qty(String(orderState.outstanding)), unit: unitWord,
        note: orderState.isClosed ? tx("closedNotExpected") : undefined,
        tone: orderState.outstanding > 0 ? "warn" : "ok" },
    );
  }

  /**
   * Fulfil the order, or say it already was. Under the figures rather than in
   * the toolbar, because they answer the number sitting right above them —
   * and passed with the stats so both render paths get them: the order form
   * returns long before the generic document body is built.
   */
  /**
   * Correcting an invoice, and where that is allowed to happen.
   *
   * The tester's rule, enforced rather than described: an invoice with an
   * order behind it is corrected at the order, because that is where the
   * price was agreed and correcting the bill alone would leave the two
   * disagreeing with nothing saying which is right. An invoice raised on its
   * own agreed its price on itself, so it is corrected here.
   *
   * The quantity is fixed wherever the invoice bills a receipt or a delivery:
   * those goods moved, and how many moved is not a matter of opinion.
   */
  const isLiveInvoice = isInvoice && doc.status === "POSTED"
    && !doc.superseded_by_document_id;
  const orderBehind = stageDoc["PURCHASE_ORDER"] ?? stageDoc["SALES_ORDER"] ?? null;
  /* How far the order behind a receipt or delivery has got, across every
     receipt or delivery against it — read only on those two document types. */
  const progressOrder = (isGr || isDel)
    ? orderBehind ?? (() => {
        const o = related.source.flatMap((g) => g.docs)
          .find((d) => d.docType === (isGr ? "PURCHASE_ORDER" : "SALES_ORDER"));
        return o ? { id: o.id, doc_no: o.docNo } : null;
      })()
    : null;
  const orderSoFar = progressOrder
    ? ((await getOrderProgress(progressOrder.id, isGr ? "PURCHASE_ORDER" : "SALES_ORDER")) as any[])
    : null;

  /**
   * A voucher is corrected the same way, and can always be: nothing is ever
   * raised from one, so there is never anything built on top to unwind first.
   * Offered only while this version is the live one — an older version is a
   * record of what was, and is corrected by correcting the current one.
   */
  const isVoucher = ["CASH_VOUCHER", "BANK_VOUCHER", "JOURNAL_VOUCHER"]
    .includes(doc.doc_type) && doc.status === "POSTED"
    && !doc.superseded_by_document_id;
  const fin = isVoucher ? await getFinanceData() : null;
  const voucherCorrection = isVoucher && fin ? (
    <CorrectVoucher
      action={correctVoucher}
      documentId={doc.id}
      docNo={doc.doc_no ?? ""}
      version={Number(doc.version ?? 1)}
      docType={doc.doc_type}
      memo={(doc.memo as string) ?? null}
      accounts={fin.accounts as never}
      accountTree={fin.accountTree as never}
      lines={((await getVoucherLines(doc.journal_entry_id)) as Record<string, unknown>[])
        .map((l) => ({
          accountId: String(l.account_id),
          amount: Number(l.amount),
          memo: (l.memo as string) ?? null,
          partnerId: (l.partner_id as string) ?? null,
        }))}
    />
  ) : null;

  /**
   * A receipt or a payment, almost always because it went against the wrong
   * invoice. Not offered for one a sales invoice wrote itself — that money
   * belongs to the invoice and is corrected there; the engine refuses it too.
   */
  const isSettlement = (doc.doc_type === "CUSTOMER_RECEIPT" || doc.doc_type === "SUPPLIER_PAYMENT")
    && doc.status === "POSTED"
    && !doc.superseded_by_document_id
    // A reversal is a posted receipt of its own, carrying negated figures. It
    // is the record of an undoing, not a payment anybody can re-point.
    && !doc.reverses_document_id
    && !doc.source_document_id;
  const settlementData = isSettlement
    ? await getSettlementForCorrection(doc.id)
    : null;
  const settlementCorrection = settlementData ? (
    <CorrectSettlement
      action={correctSettlement}
      documentId={doc.id}
      docNo={doc.doc_no ?? ""}
      version={Number(doc.version ?? 1)}
      docType={doc.doc_type}
      partnerName={(settlementData.doc.partner_name as string) ?? null}
      invoices={settlementData.invoices as never}
      cashAccounts={settlementData.cashAccounts as never}
      cashAccountId={settlementData.cashAccountId}
      memo={(doc.memo as string) ?? null}
      total={Number(doc.gross_total)}
    />
  ) : null;

  // Goods this invoice sent out itself (a counter sale) or bills from another document: their quantity is settled.
  const goodsMoved = !!doc.source_document_id || (isLiveInvoice && !orderBehind && (await sql`
    select 1 from stock_movement where document_id = ${doc.id} and qty < 0 limit 1`).length > 0);
  const units = isPostedOrder || (isLiveInvoice && !orderBehind) ? await unitsOfLines(doc.id) : null;
  const unitsSettled = isLiveInvoice && !orderBehind && (goodsMoved || await goodsMovedFor(doc.id));
  // At purchase price (0295) there is no price to correct: void it and sell again.
  const correctInvoiceAction = isLiveInvoice && !orderBehind && !doc.at_cost ? (
    <CorrectOrder
      noun="invoice"
      preview={previewInvoiceCorrection}
      confirm={correctInvoice}
      blockers={voidPlan?.blockers}
      documentId={doc.id}
      docNo={doc.doc_no ?? ""}
      version={Number(doc.version ?? 1)}
      sales={doc.doc_type === "SALES_INVOICE"}
      // A yuan bill is corrected in yuan: the engine reads the prices in the
      // document's own currency, and showing kyat here multiplied them by the
      // rate a second time.
      currency={doc.currency !== "MMK" ? (doc.currency as string) : null}
      lines={(lines as Record<string, unknown>[]).map((l): CorrectableLine => ({
        lineId: String(l.id),
        itemId: String(l.item_id),
        itemCode: String(l.item_code),
        itemName: String(l.item_name),
        uomCode: (l.uom_code as string) ?? null,
        ordered: Number(l.entered_qty ?? l.base_qty),
        fulfilled: 0,
        unitPrice: doc.currency !== "MMK"
          ? Math.round((Number(l.unit_price) / Number(doc.exchange_rate)) * 10000) / 10000
          : Number(l.unit_price),
        // A sale sent out with its own delivery keeps its quantity too: the engine refuses another.
        lockQty: goodsMoved || (unitsSettled && doc.doc_type === "SALES_INVOICE"),
        units: units?.get(String(l.id)),
        lockUnit: unitsSettled,
      }))}
    />
  ) : null;

  const canFulfil = isPostedOrder && orderState.outstanding > 0 && !orderState.isClosed;

  /**
   * Correcting the order is offered for as long as the order stands, not only
   * while something is still outstanding. The case that matters most is the
   * finished one: everything received, the invoice raised, and then the
   * supplier says the price was wrong. That is precisely when the figure has
   * to be corrected at the order and carried into the bill — so hiding the
   * action once the goods are all in would hide it exactly when it is needed.
   */
  /* Voidable: the trigger belongs in the overflow menu, beside the order's
     Correct and Close — rare, irreversible, and not something to sit next
     to the routine next step. Not voidable: the refusal stays on the page,
     because "why can I not undo this" is an explanation with links to what
     is built on top, and a menu is the wrong place to hide it. */
  /* A sales invoice gets the three-way chooser: void, return, credit note.
     A credit note can lower whatever returns and notes have not already
     taken off — paid or not (the engine's own limit, postNote). */
  const saleChoices = voidPlan && doc.doc_type === "SALES_INVOICE" ? await (async () => {
    const [left] = await sql`
      select d.gross_total - coalesce((
               select sum(rr.gross_total) from document rr
                where fn_current_document(rr.source_document_id) = fn_current_document(d.id)
                  and rr.doc_type in ('SALES_RETURN', 'CREDIT_NOTE') and rr.status = 'POSTED'
                  and rr.reversed_by_document_id is null and rr.reverses_document_id is null), 0) as v
        from document d where d.id = ${doc.id}`;
    const open = Number(left?.v ?? 0) > 0.0001 && doc.status === "POSTED";
    return {
      returnHref: `/sales/returns/new?source=${doc.id}`,
      creditHref: open ? `/sales/credit-notes/new?invoice=${doc.id}` : null,
      creditWhy: doc.status !== "POSTED" ? "Only a posted invoice can be lowered."
        : "Earlier returns and credit notes have already taken this invoice to nothing.",
    };
  })() : null;

  const voidNode = voidPlan ? (
        <VoidDocument
          action={voidDocumentAction}
          documentId={doc.id}
          docNo={doc.doc_no}
          canVoid={voidPlan.canVoid}
          blockers={voidPlan.blockers}
          effects={voidPlan.effects}
          /* Only a goods receipt is asked the question, because only a goods
             receipt has the other answer: goods that arrived and went back are
             a supplier return. Nothing else here has a physical counterpart
             the reader could confuse a void with. */
          returnHref={returnRoute?.href ?? null}
          returnLabel={returnRoute?.label ?? null}
          restoresUnits={Number(restores?.units ?? 0)}
          salesReturnHref={`/sales/returns/new?source=${doc.id}`}
          sale={saleChoices}
        />
  ) : null;

  const correction = isPostedOrder && !doc.superseded_by_document_id ? (
    <CorrectOrder
      preview={previewOrderCorrection}
      confirm={correctOrder}
      documentId={doc.id}
      docNo={doc.doc_no ?? ""}
      version={Number(doc.version ?? 1)}
      sales={doc.doc_type === "SALES_ORDER"}
      lines={orderProgress.map((l): CorrectableLine => ({
        lineId: String(l.id),
        itemId: String(l.item_id),
        itemCode: String(l.item_code),
        itemName: String(l.item_name),
        uomCode: (l.uom_code as string) ?? null,
        ordered: Number(l.ordered),
        fulfilled: Number(l.fulfilled),
        unitPrice: Number(l.unit_price),
        units: units?.get(String(l.id)),
      }))}
    />
  ) : null;

  const orderActions = canFulfil ? (
    <OrderActions
      sales={doc.doc_type === "SALES_ORDER"}
      href={doc.doc_type === "SALES_ORDER"
        ? `/sales/deliver?order=${doc.id}`
        : `/purchases/receive?order=${doc.id}`}
    >
      <LinkFulfilment
        action={linkReceiptToOrder}
        orderLines={linkableGoods.orderLines as never}
        candidates={linkableGoods.candidates as never}
        sales={doc.doc_type === "SALES_ORDER"}
      />
      {correction}
    </OrderActions>
  ) : correction ? (
    <div className="docactions">{correction}</div>
  ) : null;

  /* What kind of correction a note is, when it was posted, and by whom.
     The category is countable and the sentence is the explanation; neither
     stands in for the other. "Who" reads honestly rather than helpfully:
     nobody signs in yet, so there is no name to show and inventing a field
     somebody types their own name into would look like attribution without
     being it. */
  const isNote = doc.doc_type === "CREDIT_NOTE" || doc.doc_type === "DEBIT_NOTE";
  const isCreditNote = doc.doc_type === "CREDIT_NOTE";
  const NOTE_REASON: Record<string, string> = {
    RETURN: isCreditNote ? tx("noteReason.returnCredit") : tx("noteReason.returnDebit"),
    BILLING_ERROR: tx("noteReason.billingError"),
    CANCELLATION: tx("noteReason.cancellation"),
    DISCOUNT: isCreditNote ? tx("noteReason.discountCredit") : tx("noteReason.discountDebit"),
    OTHER: tx("noteReason.other"),
  };

  /* Which column of the price list filled this document, wherever the
     stats above came from: a deliver-later invoice and a counter sale take
     different branches, and the question is the same on both. Silent when
     nothing filled it — a document raised before price levels were
     reachable says nothing rather than guessing "wholesale". */
  if (doc.price_level_name) {
    stats.push({
      icon: Tags,
      label: tx("pricedAt"),
      value: String(doc.price_level_name),
      note: tx("pricedAtNote"),
    });
  }

  const statsNode = (
    <>
      <DocStats stats={stats} />

      {isNote && (
        <div className="hintbar">
          <strong>
            {NOTE_REASON[String(doc.adjustment_reason ?? "")] ?? tx("reasonNotCategorised")}
          </strong>
          {doc.memo && <> — {String(doc.memo)}</>}
          <div className="subline">
            {tx("postedLabel")} {people.doc?.posted_at
              ? new Date(String(people.doc.posted_at)).toLocaleString("en-GB", { timeZone: DISPLAY_TZ,
                  day: "numeric", month: "short", year: "numeric",
                  hour: "2-digit", minute: "2-digit",
                })
              : "—"}
            {" · "}
            {people.doc?.posted_by
              ? <>{tx("byName", { name: String(people.doc.posted_by) })}</>
              : tx("noNameRecorded")}
          </div>
        </div>
      )}
      {/* Selling past a customer's credit limit is allowed, and permanent.
          The sentence somebody wrote to justify it belongs on the document
          itself, where anyone reading the sale later will find it. */}
      {doc.credit_override_reason && (
        <div className="hintbar">
          <strong>{tx("overCreditLimit")}</strong>{" "}
          {doc.credit_override_reason as string}
        </div>
      )}
      {orderActions}
    </>
  );

  /*
   * Payments, refunds: the money side of what this is joined to. On an invoice
   * they are listed under Payments, beside the balance they moved, and left
   * out of the side panel, so a link is never shown twice on one screen.
   */
  const MONEY_DOCS_REL = new Set(["CUSTOMER_RECEIPT", "SUPPLIER_PAYMENT", "CUSTOMER_REFUND", "SUPPLIER_REFUND"]);
  const MONEY_LABELS = new Set(["Payments", "Payments made", "Receive payment", "Supplier payment", "Customer refund", "Supplier refund"]);
  const isMoneyGroup = (g: { label: string; docs: { docType: string }[] }) =>
    MONEY_LABELS.has(g.label) || (g.docs.length > 0 && g.docs.every((d) => MONEY_DOCS_REL.has(d.docType)));
  const moneyRelated = {
    source: related.source.filter(isMoneyGroup).filter((g) => g.docs.length > 0),
    downstream: related.downstream.filter(isMoneyGroup).filter((g) => g.docs.length > 0),
  };
  const panelRelated = isInvoice
    ? { source: related.source.filter((g) => !isMoneyGroup(g)), downstream: related.downstream.filter((g) => !isMoneyGroup(g)) }
    : related;
  const linkedDocs = [...panelRelated.source, ...panelRelated.downstream].flatMap((g) => g.docs.map((d) => ({ g: g.label, d })))
    .filter(({ d }) => d.id !== doc.id)
    .map(({ g, d }) => ({ id: d.id, title: d.docNo, sub: `${g} · ${shortDate(d.docDate)}${d.status === "REVERSED" ? ` · ${tx("voided")}` : ""}`,
      end: Number(d.amount) && !hidesTotal(user, d.docType) ? `${money(d.amount)} ${base}` : d.qty ? tx("nUnits", { n: qty(String(d.qty)) }) : null, href: canSeeDocument(user, d.docType) ? `/documents/${d.id}` : null }));
  /** A date as YYYY-MM-DD, whatever the driver handed back. */
  const ymd = (v: unknown): string => {
    if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
    return String(v ?? "").slice(0, 10);
  };
  const stamp = (v: unknown): string => {
    const t = String(v ?? "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return shortDate(t);
    const d = v instanceof Date ? v : new Date(t);
    return Number.isNaN(d.getTime()) ? t : d.toLocaleString("en-GB", { timeZone: DISPLAY_TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  };
  const EV_KIND: [RegExp, DocEventIcon][] = [[/CREAT/, "created"], [/POST/, "posted"], [/VOID|REVERS|CANCEL/, "voided"],
    [/CORRECT|AMEND|VERSION/, "corrected"], [/PRINT/, "printed"], [/ATTACH/, "attached"], [/PAY|SETTLE|RECEIPT/, "paid"], [/RETURN/, "returned"]];
  const logged = ((people.activity as any[]).length > 0 ? (people.activity as any[]) : [
    ...(people.doc?.posted_at ? [{ kind: "POSTED", note: null, happened_at: people.doc.posted_at, actor: people.doc.posted_by }] : []),
    ...(people.doc?.created_at ? [{ kind: "CREATED", note: null, happened_at: people.doc.created_at, actor: people.doc.created_by }] : []),
  ]).map((e) => {
    const kind = String(e.kind ?? "");
    const icon = EV_KIND.find(([re]) => re.test(kind))?.[1] ?? "other";
    const text = e.note ? String(e.note).replace(/^\w/, (c) => c.toLowerCase())
      : icon === "created" ? tx("evCreated", { type: opening ? (doc.doc_type === "SALES_INVOICE" ? tx("openingReceivable") : tx("openingPayable")) : typeName(doc.doc_type), no: doc.doc_no ?? "" })
      : icon === "posted" ? (!hideValue && Number(doc.gross_total) > 0 ? tx("evPostedFor", { amount: `${money(doc.gross_total)} ${base}` }) : tx("evPosted"))
      : kind.toLowerCase().replace(/_/g, " ");
    return { at: String(e.happened_at ?? ""), when: stamp(e.happened_at), who: String(e.actor ?? tx("notRecorded")), icon, text: text as React.ReactNode };
  });
  const loggedText = logged.map((e) => String(e.text)).join(" ");
  // Payments and returns are their own documents: on the timeline as what the partner did.
  const settledEvents = related.downstream.flatMap((g) => g.docs)
    .filter((d) => (MONEY_DOCS_REL.has(d.docType) || /RETURN|CREDIT_NOTE|DEBIT_NOTE/.test(d.docType)) && !hidesTotal(user, d.docType) && !loggedText.includes(d.docNo))
    .map((d) => ({
      at: ymd(d.docDate), when: shortDate(d.docDate), who: String(doc.partner_name ?? tx("party.partner")),
      icon: (MONEY_DOCS_REL.has(d.docType) ? "paid" : "returned") as DocEventIcon,
      text: <>{tx.rich(MONEY_DOCS_REL.has(d.docType) ? (/REFUND/.test(d.docType) ? "evRefunded" : "evPaid") : /NOTE/.test(d.docType) ? "evCredited" : "evReturned",
        { amount: `${money(d.amount)} ${base}`, no: d.docNo, doc: (c) => <Link href={`/documents/${d.id}`}>{c}</Link> })}{d.status === "REVERSED" ? tx("sinceVoided") : ""}</> as React.ReactNode,
    }));
  const timeline = [...logged, ...settledEvents].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  const activityNode = <DocSection title={tx("activity")}><DocTimeline events={timeline} /></DocSection>;
  const activityCount = timeline.length;

  // Orders render on the ERP form. Only the two order types for now: the
  // shell is adopted screen by screen rather than switched on globally, so
  // anything not yet moved keeps working exactly as it did.
  // Which stages this chain can simply do without. The orders are the clear
  // case — a walk-in sale starts at the delivery and a phoned-in purchase at
  // the receipt — and drawing them like a step still owed is what made an
  // ordinary counter sale look unfinished.
  const OPTIONAL_STAGE = new Set(["SALES_ORDER", "PURCHASE_ORDER"]);

  const isOrder = doc.doc_type === "SALES_ORDER" || doc.doc_type === "PURCHASE_ORDER";

  if (isOrder) {
    const sales = doc.doc_type === "SALES_ORDER";
    const progress = orderProgress as any[];

    const erpLines: ErpOrderLine[] = progress.map((l) => ({
      id: l.id,
      itemCode: l.item_code,
      itemName: l.item_name,
      itemNameMy: l.item_name_my ?? null,
      uomCode: l.uom_code ?? null,
      factor: Number(l.factor),
      ordered: Number(l.ordered),
      fulfilled: Number(l.fulfilled),
      unitPrice: Number(l.unit_price),
      netAmount: Number(l.net_amount),
    }));

    return (
      <ErpOrderForm
        // Where the supplier's own dates are recorded. On the order because
        // that is where the acknowledgement is read; a metric whose only
        // data entry is three screens away stays empty.
        commitments={
          doc.doc_type === "PURCHASE_ORDER" && confirmationLines.length > 0 ? (
            <SupplierConfirmations
              action={recordSupplierConfirmation}
              documentId={doc.id}
              lines={confirmationLines as never}
            />
          ) : null
        }
        backHref={backHref}
        backLabel={backLabel}
        config={{
          typeLabel: sales ? tx("salesOrder") : tx("purchaseOrder"),
          partyLabel: sales ? tx("party.customer") : tx("vendor"),
          fulfilledLabel: sales ? tx("delivered") : tx("received"),
          listHref: listHrefFor(doc.doc_type),
          listLabel: pluralName(doc.doc_type),
        }}
        docId={doc.id}
        docNo={doc.doc_no ?? tx("draft")}
        status={doc.status}
        partnerName={doc.partner_name ?? null}
        partnerCode={doc.partner_code ?? null}
        docDate={String(doc.doc_date)}
        dueDate={doc.due_date ? String(doc.due_date) : null}
        locationName={doc.location_name ?? null}
        reference={doc.reference ?? null}
        memo={doc.memo ?? null}
        lines={erpLines}
        netTotal={Number(doc.net_total)}
        banner={
          <>
            {versionTrail}
            <TaskBanner tasks={tasks.filter((t: any) => !t.aspect)} />
            {offOrder.length > 0 && (
              <OffOrderNote orderNo={doc.doc_no ?? tx("thisOrder")} rows={offOrder} purchase={!sales} />
            )}
          </>
        }
        badges={versionBadge}
        activity={activityNode}
        activityCount={activityCount}
        related={<DocPanelSection title={tx("relatedDocuments")}><DocPanelList items={linkedDocs} empty={tx("nothingFromOrder")} /></DocPanelSection>}
        unitWord={unitWord ?? null}
        openLineCount={orderLines.length || undefined}
        /* Named from the same panel that always had them right, rather than
           from a second query that could disagree with it. */
        fulfilments={related.downstream
          .flatMap((g) => g.docs)
          .filter((d) => d.docType === (sales ? "DELIVERY" : "GOODS_RECEIPT"))
          .map((d) => ({ id: d.id, docNo: d.docNo, docDate: d.docDate, qty: d.qty }))}
        billing={{
          docs: (stageDocs[sales ? "SALES_INVOICE" : "PURCHASE_INVOICE"] ?? [])
            .map((d) => ({ id: d.id, docNo: d.doc_no })),
        }}
        chain={chain.map((step) => ({
          type: step,
          label: typeName(step),
          doc: stageDoc[step] ?? null,
          docs: stageDocs[step] ?? [],
          href: stageDoc[step] ? null : nextStageHref(step),
          optional: OPTIONAL_STAGE.has(step) || (counterSale && step === "DELIVERY")
          || (nothingToMove && (step === "GOODS_RECEIPT" || step === "DELIVERY")),
        }))}
        /* Receiving lives at one door now. The button below already pointed at
           /purchases/receive?order=, and that page renders the very same
           FulfillOrderForm this screen used to embed — so the inline copy was
           a second way into one form, sitting in a row meant for buttons. */
        /* A retail shop with orders and deliveries switched on delivers like
           any other: link or deliver, and billing from the order (deliver
           later) stays beside them. Off, the invoice hands the goods over. */
        fulfilActions={canFulfil && sales && retail && !ordersAndDeliveriesOn(company) ? (
          <Link href={`/sales/new?order=${doc.id}`} className="btn primary">
            <Truck size={15} aria-hidden="true" /> {tx("createInvoice")}
          </Link>
        ) : canFulfil ? (
          <>
            <LinkFulfilment
              action={linkReceiptToOrder}
              orderLines={linkableGoods.orderLines as never}
              candidates={linkableGoods.candidates as never}
              sales={sales}
            />
            <Link
              href={sales ? `/sales/deliver?order=${doc.id}` : `/purchases/receive?order=${doc.id}`}
              className="btn primary"
            >
              <Truck size={15} aria-hidden="true" /> {sales ? tx("deliverGoods") : tx("receiveGoods")}
            </Link>
            {sales && retail && (
              <Link href={`/sales/new?order=${doc.id}`} className="btn">{tx("createInvoice")}</Link>
            )}
          </>
        ) : null}
        /* Correcting an order and giving it up: both rare, one irreversible.
           Behind the overflow menu rather than beside the routine action. */
        menuActions={
          <>
            {correction}
            {isPostedOrder && (
              <CloseOrder
                action={closeOrderAction}
                documentId={doc.id}
                docNo={doc.doc_no}
                orderKind={sales ? "sales" : "purchase"}
                isClosed={orderState.isClosed}
                ordered={cancellation?.ordered ?? 0}
                fulfilled={cancellation?.fulfilled ?? 0}
                outstanding={orderState.outstanding}
                reopensTo={cancellation?.reopensTo ?? 0}
                documents={(cancellation?.documents ?? []) as never}
                unitWord={(orderProgress[0] as any)?.base_uom_code as string | undefined}
              />
            )}
          </>
        }
      />
    );
  }

  /* Everything this document lets you do, in one row beside its number: the
     next step first, then the corrections. Voiding stays behind More. Each
     button's explanation is its tooltip rather than a sentence in the page. */
  const codBanks = ((codAccounts ?? []) as unknown as { id: string; code: string; name: string; is_bank_account: boolean }[])
    .filter((a) => a.is_bank_account).map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
  const headActions = (
    <>
      {cod && (
        <CodNextStep invoiceId={doc.id} invoiceNo={doc.doc_no ?? ""} sheet={cod} today={todayLocal()}
          canPost={can(user, "sales.post")} drivers={codDrivers as never} couriers={codCouriers as never} accounts={codBanks}
          defaultCollector={doc.driver_id ? `D:${doc.driver_id}` : doc.courier_id ? `C:${doc.courier_id}` : ""} />
      )}
      {/* Arrival is a deliveries question: a shop with orders & deliveries switched off sells and hands
          over in one go, so an imported sale's stock-moving delivery is not something to confirm (2026-11-29). */}
      {notArrived[0] && can(user, "sales.post") && ordersAndDeliveriesOn(company) && (
        <ConfirmDelivered deliveryId={notArrived[0].id} deliveryNo={notArrived[0].doc_no} />
      )}
      {transfer && may !== undefined && (
        <>
          {(!may || may.has(transfer.toId)) && <ConfirmArrival w={transfer} today={todayLocal()} className="btn primary" />}
          {(!may || may.has(transfer.fromId)) && <SettleWay w={transfer} today={todayLocal()} className="btn" />}
          {(!may || may.has(transfer.fromId)) && <SettleWay w={transfer} today={todayLocal()} className="btn" lost />}
        </>
      )}
      {onWay.length > 0 && can(user, "sales.post") && (
        onWay.length > 1 ? <Link href="/sales/deliver/parcels" className="btn primary"><Truck size={15} aria-hidden="true" /> {tx("parcelsOnWay", { n: onWay.length })}</Link>
          : onWay[0].state === "REFUSED" ? <ReceiveBack p={onWay[0]} today={todayLocal()} primary />
          : <Received p={onWay[0]} today={todayLocal()} className="btn primary" label={tx("customerReceived")} />
      )}
      {/* Money still owed on an invoice: the first thing anyone opening it does. */}
      {isInvoice && outstanding > 0.005 && !isCod && (
        <Link
          href={doc.doc_type === "SALES_INVOICE"
            ? `/receivables/receive?partner=${doc.partner_id}&invoice=${doc.id}`
            : `/payables/pay?partner=${doc.partner_id}&invoice=${doc.id}`}
          className="btn primary"
        >
          {doc.doc_type === "SALES_INVOICE" ? tx("receivePayment") : tx("paySupplier")}
        </Link>
      )}
      {toRegister.map((l) => (
        <Link key={l.lineId} href={`/fixed-assets/new?line=${l.lineId}`} className="btn" title={`${l.accountCode} ${l.accountName}: not registered as a fixed asset yet`}>
          <Landmark size={14} aria-hidden="true" /> Register as fixed asset{toRegister.length > 1 ? ` · ${l.accountName}` : ""}
        </Link>
      ))}
      {(needsInvoiceMatch || needsReceiptMatch) && (
        <Link
          href={needsInvoiceMatch
            ? `/purchases/new?goods_receipt_id=${doc.id}`
            : `/purchases/receive/new?match_invoice_id=${doc.id}`}
          className="btn primary"
          title={match?.state === "PARTIAL"
            ? needsInvoiceMatch
              ? tx("partBilledReceipt")
              : tx("partArrivedInvoice")
            : needsInvoiceMatch
              ? tx("nothingBilledReceipt")
              : tx("nothingArrived")}
        >
          <FilePlus2 size={14} aria-hidden="true" />
          {match?.state === "PARTIAL"
            ? needsInvoiceMatch ? tx("invoiceRest") : tx("receiveRest")
            : needsInvoiceMatch ? tx("createPurchaseInvoice") : tx("createGoodsReceipt")}
          {match?.state === "PARTIAL" ? "" : ` — ${money(doc.gross_total)}`}
        </Link>
      )}
      {needsSalesInvoice && (
        <Link href={`/sales/new?delivery_id=${doc.id}`} className="btn primary"
          title={salesInvoiceValue !== null
            ? tx("deliveryAtOrderPrice")
            : tx("deliveryAtListPrice")}>
          <FilePlus2 size={14} aria-hidden="true" /> {tx("createSalesInvoice")}
          {salesInvoiceValue !== null && <> — {money(salesInvoiceValue)}</>}
        </Link>
      )}
      {supplierRefundable > 0.5 && (
        <Link href={`/purchases/refunds/new?note=${doc.id}`} className="btn primary"
          title={tx("supplierOwes", { amount: Math.round(supplierRefundable).toLocaleString("en-US") })}>
          <Undo2 size={14} aria-hidden="true" /> {tx("refundReceived")}
        </Link>
      )}
      {refundable > 0.5 && (
        <Link href={`/sales/refunds/new?return=${doc.id}`} className="btn primary"
          title={tx("customerOwed", { amount: Math.round(refundable).toLocaleString("en-US") })}>
          <Undo2 size={14} aria-hidden="true" /> {tx("refund")}
        </Link>
      )}
    </>
  );

  /* Occasional actions, out of the way of the usual next step (owner, 2026-11-23):
     corrections, credit or debit note, report faulty, undo a trade-in. The header
     keeps only the step that usually comes next; void stays last in the menu. */
  const moreActions = (
    <>
      {serialRoom?.any && can(user, "inventory.manage") && (
        <Link href={`/purchases/receive/${doc.id}/serials`} className="btn ghost"
          title={tx("addSerialsTitle")}>
          <ScanBarcode size={14} aria-hidden="true" /> {tx("addSerials")}
        </Link>
      )}
      {reportable?.any && can(user, "inventory.manage") && (
        <Link href={`/purchases/receive/${doc.id}/faulty`} className="btn ghost"
          title={tx("reportFaultyTitle")}>
          <TriangleAlert size={14} aria-hidden="true" /> {tx("reportFaulty")}
        </Link>
      )}
      {isTradeIn && (
        <DeleteButton action={voidWholeTradeIn} label={tx("undoTradeIn")} confirmLabel={tx("undoTradeInConfirm")}
          pendingLabel={tx("undoing")} className="btn ghost" confirmClassName="danger-solid"
          title={tx("undoTradeInTitle", { no: String(doc.doc_no) })}
          detail={tx("undoTradeInDetail")}>
          <input type="hidden" name="sale_id" value={doc.id} />
          <input type="hidden" name="reason" value="Undone from the invoice" />
        </DeleteButton>
      )}
      {voidPlan && correctInvoiceAction}
      {voidPlan && voucherCorrection}
      {/* A new voucher started from this one: the same lines and narration,
          today's date and the next number. Payroll is copied in HR, not here. */}
      {["CASH_VOUCHER", "BANK_VOUCHER", "JOURNAL_VOUCHER"].includes(doc.doc_type) && can(user, "accounting.post") && (
        <Link href={`/finance/copy/${doc.id}`} className="btn ghost" title="Start a new voucher with these lines"><CopyIcon size={14} aria-hidden="true" /> Copy</Link>
      )}
      {/* Stickers for what arrived: one per unit received (0272). */}
      {doc.doc_type === "GOODS_RECEIPT" && doc.status === "POSTED" && (
        <Link href={`/items/labels?doc=${doc.id}`} className="btn ghost"><ScanBarcode size={14} aria-hidden="true" /> Print labels</Link>
      )}
      {voidPlan && settlementCorrection}
      {/* A sales invoice offers its credit note inside "Cancel, return or refund". */}
      {isInvoice && doc.status === "POSTED" && outstanding > 0 && !saleChoices && (
        <Link
          href={doc.doc_type === "SALES_INVOICE"
            ? `/sales/credit-notes/new?invoice=${doc.id}`
            : `/purchases/debit-notes/new?bill=${doc.id}`}
          className="btn ghost"
          title={doc.doc_type === "SALES_INVOICE"
            ? tx("creditNoteTitle")
            : tx("debitNoteTitle")}
        >
          <FileMinus2 size={14} aria-hidden="true" />
          {doc.doc_type === "SALES_INVOICE" ? tx("creditNote") : tx("debitNote")}
        </Link>
      )}
    </>
  );

  /* Where the money stands, on an invoice: the advance waiting, then every
     document that moved the balance — payments, returns, credits — with the
     balance after each, ending at what is still owed. */
  const docTotal = Number(doc.gross_total);
  const credited = related.downstream.flatMap((g) => g.docs)
    .filter((d) => /RETURN|CREDIT_NOTE|DEBIT_NOTE/.test(d.docType) && d.status === "POSTED")
    .reduce((t, d) => t + Number(d.amount ?? 0), 0);
  // A COD invoice owes only what was handed over (0233): what it was paid is what settled that.
  const paidAll = cod ? cod.paid : isInvoice ? Math.max(0, docTotal - outstanding - credited) : 0;
  const codUnbilled = !!cod && cod.billed <= 0.005;
  const overdue = isInvoice && outstanding > 0.005 && !!doc.due_date && ymd(doc.due_date) < todayLocal();
  const moves = isInvoice ? [
    ...[...moneyRelated.source, ...moneyRelated.downstream].flatMap((g) => g.docs).map((d) => ({
      date: ymd(d.docDate), id: d.id as string | null, docNo: d.docNo, live: d.status === "POSTED",
      what: /REFUND/.test(d.docType) ? tx("refundPaid") : isSalesInvoice ? tx("paymentReceived") : tx("paymentMade"),
      how: /REFUND/.test(d.docType) ? tx("moneyBackFromReturn") : isSalesInvoice ? tx("customerReceipt") : tx("supplierPayment"),
      // A refund pays back what a return credited; the return already moved this balance.
      amount: /REFUND/.test(d.docType) ? 0 : -Number(d.amount ?? 0), shown: Number(d.amount ?? 0),
    })),
    ...related.downstream.flatMap((g) => g.docs).filter((d) => /RETURN|CREDIT_NOTE|DEBIT_NOTE/.test(d.docType)).map((d) => ({
      date: ymd(d.docDate), id: d.id as string | null, docNo: d.docNo, live: d.status === "POSTED",
      what: /CREDIT_NOTE/.test(d.docType) ? tx("creditNote") : /DEBIT_NOTE/.test(d.docType) ? tx("debitNote") : tx("goodsReturned"),
      how: tx("creditedToAccount"), amount: -Number(d.amount ?? 0), shown: Number(d.amount ?? 0),
    })),
  ].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)) : [];
  // What no document above accounts for — a counter sale's cash, taken with
  // the sale — so the last balance is always the one the ledger holds.
  const unexplained = isInvoice ? docTotal + moves.filter((m) => m.live).reduce((t, m) => t + m.amount, 0) - outstanding : 0;
  if (isInvoice && unexplained > 0.5) moves.unshift({
    date: ymd(doc.doc_date), id: null, docNo: "", live: true,
    what: doc.payment_type === "CASH" ? tx("paidWithSale") : tx("settled"),
    how: doc.payment_channel_name ? String(doc.payment_channel_name) : doc.payment_type === "CASH" ? tx("atCounter") : "",
    amount: -unexplained, shown: unexplained,
  });
  let runningBalance = docTotal;
  // Goods still owed on this invoice, or a task about either half: said under the ledger.
  const progressSays = !!progress && (
    ((doc.to_deliver || !isSalesInvoice) && Number((progress.goods as any)?.outstanding ?? 0) > 0)
    || !!(progress.goods as any)?.task || !!(progress.payment as any)?.task
    // Goods billed with no receipt behind them: a bill's question. A counter sale hands its goods over itself.
    || (!isSalesInvoice && !!(progress.goods as any)?.unmatched));
  const paymentsNode = isInvoice ? (
    <>
          {advances.length > 0 && (
            <ApplyAdvance
              action={applyAdvanceAction}
              invoiceId={doc.id}
              invoiceNo={doc.doc_no ?? ""}
              // A yuan bill is settled in yuan.
              outstanding={doc.currency !== "MMK" ? outstanding / Number(doc.exchange_rate) : outstanding}
              unit={doc.currency}
              sales={doc.doc_type === "SALES_INVOICE"}
              advances={advances.map((a) => ({
                paymentId: String(a.payment_id),
                docNo: String(a.doc_no),
                docDate: String(a.doc_date),
                available: Number(a.available),
              }))}
            />
          )}
      <DocSection title={tx("payments")} end={<span className={`dl-pill ${overdue ? "bad" : outstanding > 0.005 ? "warn" : "ok"}`}>
          {codUnbilled ? tx("notOwedUntilHandover") : outstanding <= 0.005 ? tx("paid") : overdue ? tx("overdue") : paidAll + credited > 0 ? tx("partPaid") : tx("unpaid")}</span>}>
        <div className="dl-tablewrap">
          <table className="dl-table">
            <thead><tr><th style={{ width: 120 }}>{tx("colDate")}</th><th>{tx("colDocument")}</th><th className="r">{tx("colAmount")}</th><th className="r">{tx("colBalance")}</th></tr></thead>
            <tbody>
              <tr>
                <td>{shortDate(doc.doc_date)}</td>
                <td><span className="dl-strong">{doc.doc_no}</span> {isSalesInvoice ? tx("invoicePosted") : tx("billPosted")}
                  <small>{doc.payment_type === "CASH" ? tx("cashSale") : tx("onCredit")}</small></td>
                <td className="r">{money(docTotal)}</td>
                <td className="r">{money(docTotal)}</td>
              </tr>
              {moves.map((m, i) => {
                if (m.live) runningBalance += m.amount;
                return (
                  <tr key={i} className={m.live ? undefined : "dl-void"}>
                    <td>{shortDate(m.date)}</td>
                    <td>{m.id ? <Link href={`/documents/${m.id}`} className="dl-strong">{m.docNo}</Link> : null} {m.what}
                      <small>{m.how}{m.live ? "" : ` · ${tx("voided")}`}</small></td>
                    <td className="r">{m.amount < 0 ? `– ${money(m.shown)}` : m.shown ? money(m.shown) : "—"}</td>
                    <td className="r">{money(Math.max(0, runningBalance))}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr><td colSpan={3}>{tx("balanceDue")}</td><td className="r">{money(outstanding)}</td></tr></tfoot>
          </table>
        </div>
        <p className="dl-quiet">{tx("paymentsNote")}</p>
      </DocSection>
          {progress && progressSays && (
            <InvoiceProgress
              sales={isSalesInvoice}
              handedOver={retail && isSalesInvoice && !doc.to_deliver}
              goods={progress.goods as never}
              payment={progress.payment as never}
              unit={progress.unit}
              receiveHref={isSalesInvoice
                ? `/sales/deliver/parcels`
                : `/purchases/receive/new?match_invoice_id=${doc.id}`}
              payHref={isSalesInvoice
                ? `/receivables/receive?partner=${doc.partner_id}&invoice=${doc.id}`
                // The supplier travels with the invoice. Without it the
                // settlement screen opens with nobody chosen, so it lists no
                // bills at all — and the amount it had filled in is thrown
                // away the moment somebody picks the supplier by hand.
                : `/payables/pay?partner=${doc.partner_id}&invoice=${doc.id}`}
            />
          )}
    </>
  ) : null;
  const paymentsCount = isInvoice ? moves.filter((m) => m.id).length : undefined;
  /* What it did to the books — for those who may see cost or keep the books. */
  const journalNode = seeJournal ? (
    <>
      {seeJournal && landedOn && <LcDocLinks journalEntryId={doc.journal_entry_id ?? null} documentId={doc.id} />}
      {seeJournal && <FaDocLinks journalEntryId={doc.journal_entry_id ?? null} />}
      <DocSection title={tx("journal")} caption={tx("journalCaption", { no: doc.doc_no ?? tx("thisDocument") })}>
        {journal.length > 0 ? (
          <div className="dl-tablewrap">
            <table className="dl-table">
              <thead><tr><th>{tx("colAccount")}</th><th className="r" style={{ width: 150 }}>{tx("colDebit")}</th><th className="r" style={{ width: 150 }}>{tx("colCredit")}</th></tr></thead>
              <tbody>
                <tr className="dl-group"><td colSpan={3}>{tx("postedOn", { date: shortDate(doc.posting_date) })} · v{Number(doc.version ?? 1)}{doc.entry_no ? ` · ${doc.entry_no}` : ""}</td></tr>
                {journal.map((l: any) => (
                  <tr key={l.line_no}>
                    <td><span className="dl-strong">{l.account_code}</span> {l.account_name}{l.memo && <small>{l.memo}</small>}
                      {/* A line kept in a foreign currency shows that money too: ¥25,500.00 at 600 (0249). */}
                      {l.currency && String(l.currency).trim() !== "MMK" && <small>{Math.abs(Number(l.fc_amount)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {String(l.currency).trim()} {tx("at")} {Number(l.fc_rate).toLocaleString("en-US", { maximumFractionDigits: 4 })}</small>}</td>
                    <td className="r">{Number(l.debit) ? money(l.debit) : ""}</td>
                    <td className="r">{Number(l.credit) ? money(l.credit) : ""}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td>{totalDebit === totalCredit ? tx("totals") : tx("outOfBalance")}</td><td className="r">{money(totalDebit)}</td><td className="r">{money(totalCredit)}</td></tr></tfoot>
            </table>
          </div>
        ) : (
          <p className="dl-quiet">{doc.entry_no ? tx("nothingOnEntry") : tx("postsNothing")}</p>
        )}
        {voidInfo?.doc_no && (
          <p className="dl-quiet">{tx.rich("reversedByEntry", { no: voidInfo.doc_no, on: voidInfo.doc_date ? tx("onDate", { date: shortDate(voidInfo.doc_date) }) : "", doc: (c) => <Link href={`/documents/${voidInfo.id}`}>{c}</Link> })}</p>
        )}
      </DocSection>
    </>
  ) : null;

  /* Who, how much, when — the line under the number. */
  const summary = "";
  /* What the pill says: an invoice says where its money stands; anything else
     says whether it stands at all. */
  const pill: { label: string; tone: StatusTone } = doc.status === "REVERSED" ? { label: tx("pillVoided"), tone: "neutral" }
    : doc.superseded_by_document_id ? { label: tx("corrected"), tone: "neutral" }
    : codUnbilled ? { label: tx("notBilledYet"), tone: "neutral" }
    : isInvoice ? (outstanding <= 0.005 ? { label: tx("paid"), tone: "ok" } : overdue ? { label: tx("overdue"), tone: "bad" }
      : paidAll + credited > 0.005 ? { label: tx("partPaid"), tone: "warn" } : { label: tx("unpaid"), tone: "warn" })
    : { label: tx.has(`status.${doc.status}`) ? tx(`status.${doc.status}`) : String(doc.status), tone: doc.status === "POSTED" ? "info" : "neutral" };
  const chainStages = chain.map((step) => ({
    type: step,
    label: isCod && step === "CUSTOMER_RECEIPT" ? tx("codCollection") : typeName(step),
    doc: stageDoc[step] ?? null,
    docs: stageDocs[step] ?? [],
    href: stageDoc[step] ? null : nextStageHref(step),
    optional: OPTIONAL_STAGE.has(step) || (counterSale && step === "DELIVERY")
          || (nothingToMove && (step === "GOODS_RECEIPT" || step === "DELIVERY")),
  }));
  const panelNode = (
    <>
      {isInvoice && docTotal > 0 && !codUnbilled && (
        <DocPanelSection title={tx("payment")}>
          <DocPaymentMeter paid={paidAll} credited={credited} total={docTotal} outstanding={outstanding} overdue={overdue} unit={base} />
        </DocPanelSection>
      )}
      {chainStages.length > 0 && (
        <DocPanelSection title={tx("flow")}><DocFlow chain={chainStages} docNo={doc.doc_no ?? ""} notes={{ [doc.doc_type]: shortDate(doc.doc_date),
          ...(cod && cod.parcels.some((p) => p.state === "OUT" || p.state === "NOT_HOME")
            ? { CUSTOMER_RECEIPT: tx("toCollect", { amount: money(collectTotal(cod.parcels.filter((p) => p.state === "OUT" || p.state === "NOT_HOME"))) }) } : {}) }} /></DocPanelSection>
      )}
      <DocPanelSection title={tx("history")}>
        <DocPanelList items={(versions.length ? versions : [{ id: doc.id, version: Number(doc.version ?? 1), gross_total: hideValue ? 0 : doc.gross_total,
            superseded: false, reason: null, acted_at: people.doc?.posted_at ?? null, edited_by: people.doc?.posted_by ?? null } as any])
          .slice().reverse().map((v: any) => ({
            id: String(v.id), title: `v${v.version}${Number(v.gross_total) ? ` · ${money(v.gross_total)} ${base}` : ""}`,
            sub: `${v.superseded ? tx("corrected") : tx("standsNow")}${v.edited_by ? ` · ${v.edited_by}` : ""}${v.acted_at ? `, ${stamp(v.acted_at)}` : ""}${v.reason ? ` · ${v.reason}` : ""}`,
            href: v.id === doc.id ? null : `/documents/${v.id}`,
          }))} />
      </DocPanelSection>
      {!opening && (
        <DocPanelSection title={isInvoice ? tx("goodsDocuments") : tx("relatedDocuments")}>
          <DocPanelList items={linkedDocs} empty={isInvoice ? tx("noGoodsJoined") : tx("nothingJoined")} />
        </DocPanelSection>
      )}
      {/* The paper that came from outside — the supplier's bill, a signed
          delivery note, a photo of the goods — beside the record it is about. */}
      <DocPanelSection title={`${tx("attachments")}${(attachments as unknown[]).length ? ` (${(attachments as unknown[]).length})` : ""}`}>
        <DocumentAttachments
          documentId={doc.id}
          attachments={attachments as never}
          upload={uploadAttachment}
          remove={deleteAttachment}
          storageReady={storageConfigured()}
        />
      </DocPanelSection>
      {advances.length > 0 && outstanding > 0 && (
        <div className="dl-advance">
          <strong>{tx("advanceAvailable", { amount: `${money(advances.reduce((t, a) => t + Number(a.available), 0))} ${doc.currency}` })}</strong>
          <span>{tx("alreadyPaidBy", { who: String(doc.partner_name ?? (isSalesInvoice ? tx("theCustomer") : tx("youToSupplier"))) })}</span>
          <a href="#payments">{tx("applyUnderPayments")}</a>
        </div>
      )}
    </>
  );

  return (
    <ErpDocShell
      headActions={headActions}
      summary={summary}
      backHref={backHref}
      backLabel={backLabel}
      docId={doc.id}
      docNo={doc.doc_no ?? tx("draft")}
      // Every posted sale prints its receipt with the branch's template: a till
      // slip, an A4 invoice or the shop's voucher pad.
      receiptHref={doc.doc_type === "SALES_INVOICE" && doc.status === "POSTED" && !opening ? `/pos/receipt/${doc.id}` : null}
      typeLabel={opening ? (doc.doc_type === "SALES_INVOICE" ? tx("openingReceivable") : tx("openingPayable")) : typeName(doc.doc_type)}
      status={doc.status}
      listHref={listHrefFor(doc.doc_type)}
      listLabel={pluralName(doc.doc_type)}
      chain={chain.map((step) => ({
        type: step,
        label: typeName(step),
        doc: stageDoc[step] ?? null,
        href: stageDoc[step] ? null : nextStageHref(step),
        optional: OPTIONAL_STAGE.has(step) || (counterSale && step === "DELIVERY")
          || (nothingToMove && (step === "GOODS_RECEIPT" || step === "DELIVERY")),
      }))}
      banner={
        <>
          {opening && (
            <p className="doc-opening-note"><span className="dl-pill">{tx("openingTag")}</span>
              {tx(doc.doc_type === "SALES_INVOICE" ? "openingNoteAr" : "openingNoteAp", { date: shortDate(doc.doc_date) })}</p>
          )}
          {versionTrail}
          {refused.length > 0 && (() => {
            const total = refused.reduce((t, r) => t + Number(r.qty), 0);
            const atDoor = refused.filter((r) => r.source === "REFUSED").reduce((t, r) => t + Number(r.qty), 0);
            const later = total - atDoor;
            const one = refused.every((r) => r.item_id === refused[0].item_id) ? refused[0].item_id : null;
            const say = (key: string, n: number) => {
              const qty = one && boxed(one, n);
              return n <= 0 ? null : qty ? tx(`${key}Qty`, { qty }) : tx(`${key}N`, { n });
            };
            const what = [say("rejectedAtReceipt", atDoor), say("defectiveAfter", later)].filter(Boolean).join("; ");
            return (
              <StatusBanner
                tone={refusedHeld > 0 ? "warn" : "ok"}
                title={`${what}. ${defectWords(refused.reduce((a, r) => {
                  const sp = defectSplit(r); return { held: a.held + sp.held, off: a.off + sp.off, back: a.back + sp.back };
                }, { held: 0, off: 0, back: 0 }))}`}
                description={refusedHeld > 0
                  ? tx("blockedStock")
                  : tx("noQuarantine")}
                actions={<>
                  <Link href={`/documents/${defectsOf}/print?slip=rejection`} className="btn ghost tiny">{tx("rejectionNote")}</Link>
                  {refusedHeld > 0 && can(user, "purchase.post") && (["REPLACE", "CREDIT"] as const)
                    .filter((o) => refused.some((r) => r.reject_outcome === o && defectSplit(r).held > 0))
                    .map((o) => (
                      <Link key={o} href={`/purchases/returns/new?refused=${defectsOf}&outcome=${o}`} className="btn tiny">
                        {o === "REPLACE" ? tx("sendBackReplace") : tx("sendBackCredit")}
                      </Link>
                    ))}
                  {refusedHeld > 0 && can(user, "inventory.manage") && (
                    <Link href={`/inventory/adjustments/new?writeoff=${defectsOf}`} className="btn ghost tiny">{tx("writeOff")}</Link>
                  )}
                </>}
              />
            );
          })()}
          {landedOn && isPi && applied.length > 0 && (
            <div className="lc-gr">
              <dl>
                <div><dt>{tx("carriageOnGoods")}</dt><dd>{money(applied.reduce((t, c) => t + c.total, 0))}</dd></div>
              </dl>
              <span className="lc-gr-actions"><AppliedCarriage charges={applied} /></span>
            </div>
          )}
          {landedOn && landed && (
            <div className="lc-gr">
              <dl>
                <div><dt>{tx("originalValue")}</dt><dd>{money(landed.original)}</dd></div>
                <div><dt>{others > 0 ? tx("landedAdded") : tx("carriageAdded")}</dt><dd>{money(landed.added)}</dd></div>
                <div><dt>{tx("finalValue")}</dt><dd><strong>{money(landed.final)}</strong></dd></div>
              </dl>
              <span className="lc-gr-actions">
                <AppliedCarriage charges={applied} />
                {landed.count > 0 && (
                  <Link href={`/purchases/landed-costs?gr=${doc.id}`} className="btn ghost tiny">{others > 0 ? tx("landedCosts") : tx("carriageInward")} ({landed.count})</Link>
                )}
                {/* Carriage goes on a live receipt, never on a voided one or its reversal. */}
                {can(user, "purchase.post") && doc.status === "POSTED" && !doc.reverses_document_id && (
                  <>
                    {/* The usual case is a courier's charge arriving after the goods, so
                        that is the one filled button; a full landed cost is the exception. */}
                    {others > 0 && (
                      <Link href={`/purchases/landed-costs/new?gr=${doc.id}`} className="btn ghost tiny">{tx("addLandedCost")}</Link>
                    )}
                    <Link href={`/payables/couriers/bill?gr=${doc.id}`} className="btn tiny lc-gr-primary">
                      <Truck size={14} aria-hidden="true" /> {others > 0 ? tx("recordImportCost") : tx("recordCarriage")}
                    </Link>
                  </>
                )}
              </span>
            </div>
          )}
          {/* Tasks about one half of an invoice are shown in that half, with
              the figure they are about. Banner them as well and the same
              sentence appears twice, six inches apart. */}
          <TaskBanner tasks={tasks.filter((t: any) => !t.aspect)} />
        </>
      }
      stats={statsNode}
      menuActions={<>{moreActions}{voidNode}</>}
      payments={paymentsNode}
      paymentsCount={paymentsCount}
      journal={journalNode}
      activity={activityNode}
      activityCount={activityCount}
      panel={panelNode}
      statusLabel={pill.label}
      statusTone={pill.tone}
      partner={doc.partner_name ? { name: String(doc.partner_name), href: doc.partner_id ? `/partners/${doc.partner_id}` : null } : null}
      dateLabel={shortDate(doc.doc_date)}
      dueLabel={isInvoice && doc.due_date ? shortDate(doc.due_date) : null}
      dueLate={overdue}
      badges={
        <>
          {versionBadge}
          {doc.at_cost && <span className="dl-pill atcost-pill">At purchase price</span>}
          {codState && (
            <span className={`dl-pill ${codOk ? "ok" : "warn"}`}>{tx(`cod.${codState}`)}</span>
          )}
          {!match && wayWord && <span className="dl-pill warn">{tx(wayWord)}</span>}
          {transfer && <span className={`dl-pill ${transfer.open.length ? "warn" : transfer.received > 0 ? "ok" : "neutral"}`}>{tway(wayState(transfer))}</span>}
          {match && (
            <span className={`dl-pill ${wayWord ? "warn" : match.state === "FULL" ? "ok" : match.state === "PARTIAL" ? "warn" : "neutral"}`}>
              {wayWord ? tx(wayWord) : isSi && notArrived.length > 0 && match.state !== "NONE" ? tx("outForDelivery")
                : match.state === "FULL" ? (movesGoods ? tx("fullyInvoiced") : tx(`fully${gk}`))
                : match.state === "PARTIAL" ? (movesGoods ? tx("partlyInvoiced") : tx(`partly${gk}`))
                : (movesGoods ? tx("notInvoiced") : tx(`not${gk}`))}
            </span>
          )}
        </>
      }
    >

      {unsettledConsignment.length > 0 && (
        <ReplaceSettlement
          action={replaceConsignmentSettlement}
          invoiceId={doc.id}
          unsettled={unsettledConsignment}
        />
      )}

      {voidInfo && (
        <div className="alert" style={{ marginTop: "0.75rem" }}>
          <strong>{tx("voidedTitle")}</strong>{" "}
          {tx("voidedBody")}
          {voidInfo.doc_no && (
            <>
              {" "}{tx("reversedBy")}{" "}
              <Link href={`/documents/${voidInfo.id}`} style={{ color: "var(--link)" }}>
                {voidInfo.doc_no}
              </Link>
              {voidInfo.doc_date ? tx("onDate", { date: voidInfo.doc_date }) : ""}{tx("stop")}
            </>
          )}
          {voidInfo.replacement_no && (
            <>
              {" "}{tx("replacedBy")}{" "}
              <Link href={`/documents/${voidInfo.replacement_id}`} style={{ color: "var(--link)" }}>
                {voidInfo.replacement_no}
              </Link>{tx("stop")}
            </>
          )}
          {voidInfo.void_reason && <> {tx("reasonLabel")} {voidInfo.void_reason}{tx("stop")}</>}
          {" "}
          <Link href="/documents/history" style={{ color: "var(--link)" }}>{tx("historyLog")}</Link>
        </div>
      )}


      {/* The details, before the lines: who it is with on the left — and how
          to reach them — and the document's own facts on the right. */}
      <section className="card dl-details">
        <div className="card-head"><h2>{tx("detailsTitle", { type: opening ? (doc.doc_type === "SALES_INVOICE" ? tx("openingReceivable") : tx("openingPayable")) : typeName(doc.doc_type) })}</h2></div>
        <div className="card-body">
          <div className="dl-details-cols">
            {adjFacts ? (
            <dl className="dl-kv">
              <div><dt>{tx("reason")}</dt><dd>{doc.why_code ? [whyOf(doc.why_code), doc.recipient].filter(Boolean).join(" · ") : adjFacts.write_off ? tx("writeOffReason") : tx("countDifference")}</dd></div>
              {(adjFacts.charged_to ?? doc.why_account) && <div><dt>{tx("chargedTo")}</dt><dd className="m">{adjFacts.charged_to ?? doc.why_account}</dd></div>}
              {adjFacts.sources.length > 0 && (
                <div><dt>{tx("source")}</dt><dd>{adjFacts.sources.map((x, i) => (
                  <span key={x.id}>{i > 0 && ", "}<Link href={`/documents/${x.id}`} className="m dl-link">{x.no}</Link></span>
                ))}</dd></div>
              )}
              {doc.reference && <div><dt>{tx("reference")}</dt><dd className="m">{doc.reference}</dd></div>}
            </dl>
            ) : (
            <dl className="dl-kv">
              {ownMove && ends}
              {!ownMove && <div><dt>{partyWord}</dt><dd>
                {doc.partner_id
                  ? <Link href={`/partners/${doc.partner_id}`} className="dl-link">{doc.partner_name}</Link>
                  : doc.partner_name ?? "—"}
                {doc.partner_code && <span className="dl-code"> {doc.partner_code}</span>}
              </dd></div>}
              {givenFree && <div><dt>{tx("reason")}</dt><dd>{whyOf(doc.why_code)}</dd></div>}
              {givenFree && can(user, "cost.view") && <div><dt>{tx("chargedTo")}</dt><dd className="m">{doc.why_account}</dd></div>}
              {partnerInfo?.contact_person && <div><dt>{tx("contact")}</dt><dd>{partnerInfo.contact_person}</dd></div>}
              {((!givenFree && !ownMove) || doc.partner_id) && <div><dt>{tx("phone")}</dt><dd>{partnerInfo?.phone
                ? <a href={`tel:${partnerInfo.phone.replace(/[^\d+]/g, "")}`} className="dl-link">{partnerInfo.phone}</a> : "—"}</dd></div>}
              {!givenFree && !ownMove && <div><dt>{tx("email")}</dt><dd>{partnerInfo?.email
                ? <a href={`mailto:${partnerInfo.email}`} className="dl-link">{partnerInfo.email}</a> : "—"}</dd></div>}
              {(doc.ship_to || partnerInfo?.address || partnerInfo?.township) && (
                <div><dt>{tx("address")}</dt><dd className="wrap">{doc.ship_to ?? [partnerInfo?.address, partnerInfo?.township].filter(Boolean).join(", ")}</dd></div>
              )}
              {doc.partner_id && !givenFree && (
                <div><dt>{tx("credit")}</dt><dd>
                  {partnerInfo?.terms ? tx("nDays", { n: partnerInfo.terms }) : tx("cashNoCredit")}
                  {partnerInfo?.credit_limit ? tx("limit", { amount: money(partnerInfo.credit_limit) }) : ""}
                </dd></div>
              )}
              {doc.salesman_name && (
                <div><dt>{tx("salesman")}</dt><dd>{doc.salesman_code} · {doc.salesman_name}</dd></div>
              )}
            </dl>
            )}
            <dl className="dl-kv">
              <div><dt>{tx("date")}</dt><dd>{shortDate(doc.doc_date)}
                {String(doc.posting_date) !== String(doc.doc_date) && <span className="dl-code">{tx("postedDate", { date: shortDate(doc.posting_date) })}</span>}</dd></div>
              {doc.due_date && <div><dt>{tx("due")}</dt><dd>{shortDate(doc.due_date)}</dd></div>}
              {doc.reference && (
                <div><dt>{tx("reference")}</dt><dd className="m">{doc.reference}</dd></div>
              )}
              {!ownMove && ends}
              {transfer && transfer.steps.length > 0 && (
                <div><dt>{tway("since")}</dt><dd>{transfer.steps.map((s) => (
                  <div key={s.id}><Link href={`/documents/${s.id}`} className="m dl-link">{s.no}</Link> {tway(s.kind)} · {qty(s.qty)} · {shortDate(s.date)}{s.by ? ` · ${s.by}` : ""}</div>
                ))}</dd></div>
              )}
              {transfer && transfer.open.length > 0 && (
                <div><dt>{tway("onWay")}</dt><dd>{transfer.open.map((l) => <div key={l.lineId}>{l.item} · {soldAs(l.qty, l)}</div>)}
                  {may && !may.has(transfer.toId) && <div className="dl-code">{tway("waitingFor", { to: transfer.to })}</div>}</dd></div>
              )}
              {isInvoiceDoc && doc.payment_type ? (
                <div><dt>{tx("payment")}</dt><dd><span className="pill">{doc.payment_channel_name ?? (doc.payment_type === "CASH" ? tx("cash") : doc.payment_type === "COD" ? tx("cashOnDelivery") : tx("creditPay"))}</span>
                  {(courierName || driverName) && <span className="m">{tx("byWho", { name: String(courierName ?? driverName) })}</span>}
                  {doc.payment_reference && <span className="m"> {doc.payment_reference}</span>}</dd></div>
              ) : moneyAccounts.length > 0 || doc.payment_channel_name ? (
                <div><dt>{doc.doc_type === "CASH_TRANSFER" ? tx("accounts") : tx("paidThrough")}</dt><dd>
                  {doc.payment_channel_name && <span className="pill">{doc.payment_channel_name}</span>}
                  {moneyAccounts.length > 0 && <span className="m"> {moneyAccounts.map((m) => `${m.code} · ${m.name}`).join(" → ")}</span>}
                  {doc.payment_reference && <span className="m"> · {doc.payment_reference}</span>}</dd></div>
              ) : null}
              {withheld && (
                <div><dt>Tax withheld (WHT)</dt><dd>{money(withheld.amount)} {base}
                  <span className="m"> · {withheld.memo ?? "Tax withheld"} · cash received {money(Number(doc.gross_total) - withheld.amount)}</span></dd></div>
              )}
              {isSi && (
                <div>
                  <dt>{tx("fulfilment")}</dt>
                  <dd>
                    {/* "Take now" and "Deliver later" are two different
                        promises to the customer: said on the invoice's face. */}
                    {codState ? (
                      <span className={`pill ${codOk ? "ok" : "warn"}`}>{tx(`codShort.${codState}`)}</span>
                    ) : wayWord ? (
                      <span className="pill warn">{tx(wayWord)}</span>
                    ) : dispatches.length === 0 ? (
                      doc.to_deliver
                        ? <span className="pill warn">{tx("waitingDispatch")}</span>
                        : <span className="pill ok">{tx("takenNow")}</span>
                    ) : notArrived.length > 0 ? (
                      <span className="pill warn">{tx("outForDelivery")}</span>
                    ) : (
                      <span className="pill ok">{tx("delivered")}</span>
                    )}
                  </dd>
                </div>
              )}
              {doc.currency !== "MMK" && (
                <div><dt>{tx("currency")}</dt><dd className="m">{doc.currency} @ {Number(doc.exchange_rate)}</dd></div>
              )}
              {doc.source_doc_no && (
                <div><dt>{tx("source")}</dt><dd>
                  <Link href={`/documents/${doc.source_id}`} className="m dl-link">{doc.source_doc_no}</Link>
                </dd></div>
              )}
            </dl>
          </div>
          {/* A remark is a sentence, not a field: across both columns. */}
          {doc.memo && (
            <dl className="dl-kv dl-kv-wide"><div><dt>{tx("remark")}</dt><dd className="wrap">{doc.memo}</dd></div></dl>
          )}
        </div>
      </section>

      {cod && (
        <CodPanel sheet={cod} accounts={codBanks} today={todayLocal()}
          canPost={can(user, "sales.post")} canAdjust={can(user, "inventory.manage")} />
      )}

      {lines.length > 0 && (() => {
        // Each line's own IMEIs, listed under it. A unit the query could not
        // tie to a line goes with the first line of its item; any left over
        // (an item not on the lines at all) keep the card at the bottom.
        const placed = serialsByLine(docSerials as any[], lines as any[]);
        leftoverSerials = placed.leftover;
        const linesNet = (lines as any[]).reduce((t, l) => t + Number(l.net_amount ?? 0), 0);
        const lineDiscount = Math.max(0, linesNet - Number(doc.net_total));
        /* A sales invoice reads like the old system's (2026-12-02): every line
           at full price, its discount beside it, and the bill from Invoice
           Total down to Net Amount. Discounts live on the lines (the pencil's
           item discount, and an invoice-wide one spread across them), so
           net_amount is already after them and the bill must be rebuilt
           from the parts or the discount never shows. */
        const asBill = isSalesInvoice && isInvoice;
        const fullOf = (l: any) => Number(l.entered_qty ?? 0) * Number(l.unit_price ?? 0);
        /* A line's own discounts (2026-12-13): typed, volume band, offer and
           member tier. The bill-wide ones (invoice band, voucher) are spread
           on the lines in the books but show once, in Voucher Discount. */
        const itemDiscOf = (l: any) => Number(l.discount_amount ?? 0) + Number(l.volume_discount_amount ?? 0);
        const offerOf = (l: any) => Number(l.offer_discount_amount ?? 0);
        const memberOf = (l: any) => Number(l.member_discount_amount ?? 0);
        const ownDiscOf = (l: any) => itemDiscOf(l) + offerOf(l) + memberOf(l);
        const anyDisc = asBill && (lines as any[]).some((l) => ownDiscOf(l) > 0.005);
        const bill = asBill ? (() => {
          const sum = (f: (l: any) => number) => (lines as any[]).reduce((t, l) => t + f(l), 0);
          const total = sum(fullOf);
          const item = sum(itemDiscOf);
          const offers = sum(offerOf);
          const member = sum(memberOf);
          const voucher = sum((l) => Number(l.invoice_discount_amount ?? 0));
          const delivery = Number(doc.delivery_fee ?? 0);
          const tax = Number(doc.tax_total ?? 0);
          // Prices that already include tax: the tax is inside the total, not added to it.
          const taxIncluded = tax !== 0 && Math.abs(total - item - offers - member - voucher + delivery - docTotal) < 1;
          const advance = advanceApplied;
          return { total, item, offers, member, voucher, delivery, tax, taxIncluded, advance, paid: Math.max(0, paidAll - advance) };
        })() : null;
        const cols = anyDisc ? 6 : 5;
        return (
          <>
            <DocSection title={tx("items")} count={tx("nLines", { n: lines.length })} caption={hideValue ? null : tx("figuresIn", { base })}
              end={isInvoice && credited > 0.005 ? <span className="dl-pill info">{credited + 0.5 >= docTotal ? tx("returned") : tx("partlyReturned")}</span> : undefined}>
              <div className="dl-tablewrap">
                <table className="dl-table">
                  <thead><tr><th>{tx("colItem")}</th><th className="r" style={{ width: 70 }}>{tx("colQty")}</th><th style={{ width: 70 }}>{tx("colUnit")}</th>
                    <th className="r" style={{ width: 130 }}>{valueLabel}</th><th className="r" style={{ width: 140 }}>{tx("colAmount")}</th>
                    {anyDisc && <th className="r" style={{ width: 130 }}>{tx("colDiscount")}</th>}</tr></thead>
                  <tbody>
                    {lines.map((l: any) => {
                      const batches = (docBatches as any[]).filter((b) => b.item_id === l.item_id);
                      const lineSerials = placed.byLine.get(String(l.id)) ?? [];
                      const imeis = lineSerials.length;
                      return (
                        <Fragment key={l.id}>
                          <tr>
                            <td>
                              <span className="dl-item">
                                <span className="dl-item-icon" aria-hidden="true">{imeis > 0 ? <Smartphone size={16} /> : <Package size={16} />}</span>
                                <span className="dl-item-text">
                                  <span className="dl-strong codetip" data-code={l.item_code ?? ""}>{l.item_name ?? l.description ?? "—"}</span>
                                  <small>{[l.item_code, multiBrand || l.brand_name ? l.brand_name : null,
                                    imeis > 0 ? (l.item_identity === "IMEI"
                                      ? tx("nImeis", { n: imeis })
                                      : tx("nSerials", { n: imeis })) : null].filter(Boolean).join(" · ")}
</small>
                                  {/* Why it is free, on a line of its own so a long offer name never stretches the row. */}
                                  {l.foc_reason && <span className="dl-foc-tag dl-pill warn">{l.foc_reason}{l.promotion_name ? ` · ${l.promotion_name}` : ""}</span>}
                                  {/* Refused at the door (D-P7): in the warehouse's quarantine bin,
                                      not on the shelf. A line of its own under the name, so the
                                      row never grows sideways. */}
                                  {l.reject_reason && (() => {
                                    const r = refused.find((x) => x.source === "REFUSED" && x.line_id === l.id);
                                    const where = r ? defectWords(defectSplit(r)) : tx("defect.quarantineOne");
                                    return (
                                      <span className="line-subnote" title={tx("intoQuarantineTitle")}>
                                        <span><strong>{tx("rejectedAtReceipt")}</strong> {l.reject_reason}. {l.reject_outcome === "REPLACE" ? tx("supplierToReplace") : tx("supplierToCredit")}
                                          {" "}{where}</span>
                                      </span>
                                    );
                                  })()}
                                  {/* Found faulty after the receipt was posted (0224): written
                                      against this line, moved to the bin since. */}
                                  {refused.filter((r) => r.source === "FOUND" && r.line_id === l.id).map((r, i) => {
                                    const where = defectWords(defectSplit(r));
                                    return (
                                      <span key={`f${i}`} className="line-subnote" title={tx("movedToQuarantineTitle")}>
                                        <span><strong>{tx("defectiveAfter", { n: boxed(r.item_id, Number(r.qty)) ?? Number(r.qty), of: boxed(r.item_id, Number(l.base_qty)) ?? Number(l.base_qty) })}</strong> {r.reject_reason}. {r.reject_outcome === "REPLACE" ? tx("supplierToReplace") : tx("supplierToCredit")}
                                          {" "}{where}</span>
                                      </span>
                                    );
                                  })}
                                  {/* This line's handsets, each to its own history. */}
                                  {imeis > 0 && (() => {
                                    const chip = (s: any) => (
                                      <Link key={s.serial_id} href={`/imei/${s.serial_id}`} className="line-imei"
                                        title={[s.imei2 ? `IMEI 2 ${s.imei2}` : null, s.device_serial ? `Serial ${s.device_serial}` : null]
                                          .filter(Boolean).join(" · ") || undefined}>{s.imei}</Link>
                                    );
                                    return (
                                      <span className="line-imeis">
                                        {lineSerials.slice(0, 12).map(chip)}
                                        {imeis > 12 && (
                                          <details className="line-imeis-more">
                                            <summary>{tx("nMore", { n: imeis - 12 })}</summary>
                                            <span className="line-imeis">{lineSerials.slice(12).map(chip)}</span>
                                          </details>
                                        )}
                                      </span>
                                    );
                                  })()}
                                </span>
                              </span>
                            </td>
                            <td className="r">{qty(l.entered_qty)}</td>
                            <td>{l.uom_code ?? "—"}</td>
                            <td className="r">{hideValue ? "—" : money(unitValue(l))}</td>
                            <td className="r dl-strong">{hideValue ? "—" : money(asBill ? fullOf(l) : l.net_amount)}</td>
                            {anyDisc && (() => {
                              const d = ownDiscOf(l);
                              const q = Number(l.entered_qty ?? 0);
                              // What made it up, when it was more than the typed discount.
                              const why = [offerOf(l) > 0.005 ? (l.promotion_name ?? tx("offerDiscount")) : null,
                                memberOf(l) > 0.005 ? tx("memberPct", { pct: +Number(l.member_discount_pct ?? 0).toFixed(2) }) : null]
                                .filter(Boolean).join(" · ");
                              return (
                                <td className="r">{d > 0.005 ? <>– {money(d)}{q > 1 && <small style={{ display: "block" }}>{tx("each", { amount: money(d / q) })}</small>}
                                  {why && <small style={{ display: "block" }}>{why}</small>}</> : "—"}</td>
                              );
                            })()}
                          </tr>
                        {batches.length > 0 && (
                          <tr className="batchtrail">
                            <td />
                            <td colSpan={cols - 1}>
                              {batches.map((b, i) => (
                                <span key={`${b.batch_no}-${i}`} className="batchtrail-item">
                                  <span className="code">{b.batch_no}</span>
                                  {" "}{qty(Math.abs(Number(b.qty)))}
                                  {b.expiry_date && (
                                    <span className="batchtrail-exp"> · {tx("expires", { date: String(b.expiry_date) })}</span>
                                  )}
                                </span>
                              ))}
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                  {!hideValue && !basketWork && <tfoot><tr><td colSpan={4}>{bill ? tx("invoiceTotal") : tx("subtotal")}</td><td className="r">{money(bill ? bill.total : linesNet)}</td>
                    {anyDisc && <td className="r">– {money(bill!.item + bill!.offers + bill!.member)}</td>}</tr></tfoot>}
                </table>
              </div>
            </DocSection>
            {bill && docTotal > 0 && (() => {
              const row = (label: string, v: number, sign = "", note: React.ReactNode = null) => (
                <div><dt>{label}</dt><dd>{note}</dd><dd>{v > 0.005 ? `${sign}${money(v)}` : "0"} {base}</dd></div>
              );
              return (
                <DocSection title={tx("invoice")}>
                  <dl className="dl-sum">
                    {row(tx("invoiceTotalRow"), bill.total, "", tx("nItems", { n: lines.length }))}
                    {row(tx("itemDiscount"), bill.item, "– ")}
                    {bill.offers > 0.005 && row(tx("offerDiscount"), bill.offers, "– ")}
                    {row(tx("voucherDiscount"), bill.voucher, "– ")}
                    {row(tx("memberDiscount"), bill.member, "– ")}
                    {row(tx("deliveryAmount"), bill.delivery, "+ ")}
                    {row(tx("commercialTax"), bill.tax, bill.taxIncluded ? "" : "+ ", bill.tax ? (bill.taxIncluded ? tx("taxIncluded") : tx("taxOnGoods")) : tx("noTax"))}
                    <div className="dl-sum-total"><dt>{tx("netAmount")}</dt><dd /><dd>{money(docTotal)} {base}{fcOf(docTotal)}</dd></div>
                    {/* What has been paid, under what is owed. */}
                    {row(tx("advancePay"), bill.advance, "", bill.advance > 0.005 ? tx("fromAdvance") : null)}
                    {row(tx("paidAmount"), bill.paid)}
                    <div className="dl-sum-due"><dt>{tx("balanceDue")}</dt><dd>{money(outstanding)} {base}{fcOf(outstanding)}</dd><dd><a href="#payments">{tx("seePayments")}</a></dd></div>
                  </dl>
                </DocSection>
              );
            })()}
            {!bill && !hideValue && !basketWork && docTotal > 0 && (
              <DocSection title={isInvoice ? tx("invoice") : tx("totalsTitle")}>
                <dl className="dl-sum">
                  <div><dt>{tx("subtotal")}</dt><dd>{tx("nItems", { n: lines.length })}</dd><dd>{money(linesNet)} {base}</dd></div>
                  {lineDiscount > 0.5 && <div><dt>{tx("discount")}</dt><dd /><dd>– {money(lineDiscount)} {base}</dd></div>}
                  {(isInvoice || Number(doc.tax_total) !== 0) && (
                    <div><dt>{tx("commercialTax")}</dt><dd>{Number(doc.tax_total) ? "" : tx("noTax")}</dd><dd>{money(doc.tax_total)} {base}</dd></div>
                  )}
                  {/* An adjustment's total keeps its sign: a loss is negative, as its lines are. */}
                  <div className="dl-sum-total"><dt>{tx("total")}</dt><dd /><dd>{money(doc.doc_type === "STOCK_ADJUSTMENT" ? linesNet : docTotal)} {base}{fcOf(docTotal)}</dd></div>
                  {isInvoice && (
                    <div className="dl-sum-due"><dt>{tx("balanceDue")}</dt><dd>{money(outstanding)} {base}{fcOf(outstanding)}</dd><dd><a href="#payments">{tx("seePayments")}</a></dd></div>
                  )}
                </dl>
              </DocSection>
            )}
          </>
        );
      })()}

      {movesGoods && (
        <LinkToOrder
          action={linkReceiptToOrder}
          sales={isDel}
          lines={linkable.lines as never}
          openLines={linkable.openLines as never}
        />
      )}

      {isPostedOrder && (
        <>
          {closure && !closure.is_open && (
            <div className="alert" style={{
              borderColor: "var(--warn)", color: "var(--warn)",
              background: "color-mix(in srgb, var(--warn) 8%, transparent)",
            }}>
              <strong>{tx("remainderNotExpected")}</strong>{" "}
              {closure.reason} — {tx("closedOn", { date: shortDate(closure.closed_at) })}
            </div>
          )}
          <CloseOrder
            action={closeOrderAction}
            documentId={doc.id}
            docNo={doc.doc_no}
            orderKind={doc.doc_type === "SALES_ORDER" ? "sales" : "purchase"}
            isClosed={orderState.isClosed}
            ordered={cancellation?.ordered ?? 0}
            fulfilled={cancellation?.fulfilled ?? 0}
            outstanding={orderState.outstanding}
            reopensTo={cancellation?.reopensTo ?? 0}
            documents={(cancellation?.documents ?? []) as never}
            unitWord={unitWord}
          />
        </>
      )}


      {orderSoFar && progressOrder && (() => {
        const ordered = orderSoFar.reduce((t, l) => t + Number(l.ordered) * l.factor, 0);
        const got = Math.min(ordered, orderSoFar.reduce((t, l) => t + Number(l.fulfilled) * l.factor, 0));
        const mine = (lines as any[]).reduce((t, l) => t + Number(l.base_qty ?? l.entered_qty ?? 0), 0);
        const pct = ordered > 0 ? Math.round((got / ordered) * 100) : 0;
        return ordered > 0 ? (
          <div className="card">
            <div className="card-head">
              <h2>{isGr ? tx("orderSoFarRcv") : tx("orderSoFarDlv")}</h2>
              <Link href={`/documents/${progressOrder.id}`} className="subline">{progressOrder.doc_no}</Link>
            </div>
            <div className="card-body qprog">
              <div className="erp-progress">
                <div className="erp-bar"><span className="erp-bar-fill" style={{ width: `${pct}%` }} /></div>
                <span className="erp-bar-pct">{pct}%</span>
              </div>
              <p className="erp-bar-note">
                {tx(isGr ? "soFarRcv" : "soFarDlv", { got: qty(String(got)), ordered: qty(String(ordered)), unit: unitWord ?? "", mine: qty(String(mine)) })}
                {ordered - got > 0 && <> · {tx("stillToCome", { n: qty(String(ordered - got)) })}</>}
              </p>
            </div>
          </div>
        ) : null;
      })()}

      {/* Joined to the Document section below, like every other part of the sheet. */}
      {match && match.lines.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>{movesGoods ? tx("invoiced") : tx(`cap${gk}`)}</h2>
            <span className={`dl-pill ${match.state === "FULL" ? "ok" : match.state === "PARTIAL" ? "warn" : "neutral"}`}>
              {match.state === "FULL"
                ? movesGoods ? tx("fullyInvoiced") : tx(`fully${gk}`)
                : match.state === "PARTIAL"
                  ? movesGoods ? tx("partlyInvoiced") : tx(`partly${gk}`)
                  : movesGoods ? tx("notInvoiced") : tx(`not${gk}`)}
            </span>
          </div>
          {/* How far along, before the line-by-line answer. */}
          {(() => {
            // Out of what is billable: refused and returned units never are.
            const total = match.lines.reduce((t, l) => t + Number(l.qty) - Number(l.rejected ?? 0) - Number(l.returned ?? 0), 0);
            const done = Math.min(total, match.lines.reduce((t, l) => t + Number(l.settled), 0));
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            return total > 0 ? (
              <div className="card-body qprog">
                <div className="erp-progress">
                  <div className="erp-bar"><span className="erp-bar-fill" style={{ width: `${pct}%` }} /></div>
                  <span className="erp-bar-pct">{pct}%</span>
                </div>
                <p className="erp-bar-note">
                  {tx("progressOf", { done: qty(String(done)), total: qty(String(total)), unit: unitWord ?? "", what: movesGoods ? tx("wInvoiced") : tx(`w${gk}`) })}
                </p>
              </div>
            ) : null;
          })()}
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>{tx("colItem")}</th>
                  <th className="r">{movesGoods ? tx(`cap${gk}`) : tx("invoiced")}</th>
                  <th className="r">{movesGoods ? tx("invoiced") : tx(`cap${gk}`)}</th>
                  <th className="r">{tx("remaining")}</th>
                </tr>
              </thead>
              <tbody>
                {match.lines.map((l) => (
                  <Fragment key={l.lineId}>
                    <tr>
                      <td className="wrap">
                        <span className="code">{l.itemCode}</span> {l.itemName}
                      </td>
                      <td className="r">{said(l.lineId, l.qty)}</td>
                      <td className="r">{l.settled > 0 ? said(l.lineId, l.settled) : l.rejected > 0 ? <span className="dl-quiet">{tx("rejected")}</span> : "—"}</td>
                      <td className="r">
                        {l.remaining > 0
                          ? <strong>{said(l.lineId, l.remaining)}</strong>
                          : <span style={{ color: "var(--muted)" }}>—</span>}
                      </td>
                    </tr>
                    {l.matchedBy.map((m) => (
                      <tr key={`${l.lineId}-${m.docId}`} className="subrow">
                        <td className="wrap">
                          <Link href={`/documents/${m.docId}`}>{m.docNo}</Link>
                          {" · "}{shortDate(m.docDate)}
                          {m.kind === "RETURN" && tx("returnedToSupplier")}
                        </td>
                        <td className="r">—</td>
                        <td className="r">{m.kind === "RETURN" ? <span className="dl-quiet">{tx("nReturned", { n: said(l.lineId, m.qty) })}</span> : said(l.lineId, m.qty)}</td>
                        <td className="r">—</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}



      {isOpenOrder && orderLines.length > 0 && doc.doc_type === "PURCHASE_ORDER" && (
        <div className="card">
          <div className="card-body" style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <span className="page-sub" style={{ flex: 1 }}>
              {tx("linesToReceive", { n: orderLines.length })}
            </span>
            <Link href={`/purchases/receive/new?order=${doc.id}`} className="btn">{tx("receiveGoods")}</Link>
          </div>
        </div>
      )}

      {isOpenOrder && orderLines.length > 0 && doc.doc_type === "SALES_ORDER" && (
        <FulfillOrderForm
          kind={doc.doc_type === "SALES_ORDER" ? "sales" : "purchase"}
          orderId={doc.id}
          orderNo={doc.doc_no}
          partnerName={doc.partner_name}
          partnerId={doc.partner_id}
          locationId={doc.location_id}
          lines={orderLines}
          action={doc.doc_type === "SALES_ORDER" ? createDelivery : createGoodsReceipt}
          saveDraft={doc.doc_type === "PURCHASE_ORDER" ? saveReceiptDraft : undefined}
          draft={doc.doc_type === "PURCHASE_ORDER" ? await getReceiptDraftForOrder(doc.company_id, doc.id) : null}
          stockByLocation={doc.doc_type === "SALES_ORDER" ? stockByLocation : undefined}
          collisions={doc.doc_type === "PURCHASE_ORDER" ? collisions : []}
          openBills={billsAwaiting}
        />
      )}

      {/* What the invoice is worth, what has come in, and what is still
          owed — the three figures anyone opening an invoice is looking for,
          side by side rather than inferred from a pill and a journal.
          Paid is derived here for display; only the total and the
          outstanding balance are ever read from the ledger.

          Not shown where the two halves are: they carry the same three
          figures and the same action, and saying it twice on one screen is
          what made this page feel cluttered rather than thorough. */}


      {leftoverSerials.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>{tx("imeisAndSerials")}</h2><span className="page-sub">{tx("nUnits", { n: leftoverSerials.length })}</span></div>
          <div className="card-body imei-chips">
            {(leftoverSerials as any[]).map((s) => (
              <Link key={s.serial_id} href={`/imei/${s.serial_id}`} className="chip m"
                title={[s.item_code, s.imei2 ? `IMEI 2 ${s.imei2}` : null, s.device_serial ? `Serial ${s.device_serial}` : null].filter(Boolean).join(" · ")}>
                {s.imei}
              </Link>
            ))}
          </div>
        </div>
      )}


      {/* Back to the asset subledger, when this journal carries assets. */}
      <HrDocLinks documentId={doc.id} />

    </ErpDocShell>
  );
}
