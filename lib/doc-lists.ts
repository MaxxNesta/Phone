/**
 * The menu list each document type belongs to (2026-12-06): where the top
 * bar's trail runs through when one document is open, so a sales invoice reads
 * Sales history › Sales invoices › DS…, not "All documents". A type with no
 * list of its own falls back to All documents, filtered to its type.
 */
const LIST: Record<string, string> = {
  SALES_INVOICE: "/sales/invoices", SALES_ORDER: "/sales/orders", SALES_RETURN: "/sales/returns", CREDIT_NOTE: "/sales/credit-notes",
  CUSTOMER_RECEIPT: "/receivables", CUSTOMER_REFUND: "/receivables", DELIVERY: "/sales/deliver",
  PURCHASE_INVOICE: "/purchases/invoices", PURCHASE_ORDER: "/purchases/orders", GOODS_RECEIPT: "/purchases/receive",
  PURCHASE_RETURN: "/purchases/returns", DEBIT_NOTE: "/purchases/debit-notes", SUPPLIER_PAYMENT: "/payables", SUPPLIER_REFUND: "/payables",
  STOCK_ADJUSTMENT: "/inventory/adjustments?view=history", FREE_GOODS: "/inventory/give-free?view=history", STOCK_TRANSFER: "/inventory/transfer",
  BASKET_MADE: "/inventory/baskets?view=history", BASKET_OPENED: "/inventory/baskets?view=history",
  CASH_VOUCHER: "/finance/cash-detail", BANK_VOUCHER: "/finance/bank-detail", JOURNAL_VOUCHER: "/finance/journal",
  CASH_TRANSFER: "/finance/transfer", OPENING_BALANCE: "/finance/opening", LANDED_COST: "/purchases/landed-costs",
};

export const listHrefFor = (docType: string) => LIST[docType] ?? `/documents?f_type=${docType}`;
