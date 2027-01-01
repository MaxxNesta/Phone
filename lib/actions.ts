"use server";
import type { BatchPick } from "@/lib/batch-pick";
import { asActor } from "./actor";
import { currentUser } from "./auth";
import { str, num, isUuid, cleanStr, cleanNum } from "./input";
import { todayLocal } from "@/lib/format";
import { ordersAndDeliveriesOn, serialTrackingOn, unitPacksOn, whtOn } from "./features";
import { outPlaces } from "./give-out";

import { revalidatePath } from "next/cache";
import { sanitizeAxes } from "./supplier-metrics";
import { composeItemCode, firstFreeNumber, MODEL_CODE, modelItemCode, optionLabel } from "./item-code";
import { physicalKey, repeats } from "./variant-identity";
import { redirect } from "next/navigation";
import { money, sql } from "./db";
import { setItemPhoneSettings } from "./phone-actions";
import { isTracking, setCategoryTracking } from "./category-tracking";
import { addMasterData, planWithNewGroups, readTracking, type MissingEntry, type Track } from "./item-import-groups";
import { parseCsv, planImport, openHeadings, withHeadings, codesUnderBarcode, readItemReport, aiFillTargets, AI_FIELDS, PASTE_MAX, COLUMN_MEANING, type MasterData, type Issue } from "./import-items";
import { matchColumns, guessItemFields } from "./ai-columns";
import { splitTsv } from "./import-purchase-invoices";
import { xlsxToRows, type UploadFormat } from "./read-spreadsheet";
import { planVoucherImport, voucherColumns, type VoucherMasterData, type VoucherKind }
  from "./import-vouchers";
import { getImportMasterData, getVoucherImportMasterData, getPendingDeliveryLines, getBrandsInUse, advAppliedByInvoice, getCompany, getNotForSaleAccounts, settlementMoneySide, uncarried, notForRepair } from "./queries";
import { checkTripGoods } from "./logistics";
import { correctedUnit } from "./pack-split";
import { goodsMovedFor } from "./item-packs";
import { scaffoldCompany } from "./setup";
import { limitFor, planSwitchable, planIncludes, type Plan, type Feature, MODULES, isCore, isPackageModule, addonAllowed, hasModule } from "./plans";
import { requirePermission, requireUser, can, permissionForDocument, assertShopWritable } from "./auth";
import type { Permission } from "./auth-core";
import { hidesPay } from "./hr";
import { begin as beginHeavy, end as endHeavy } from "./heavy";
import { courierBill } from "./courier-payables";
import { codDispatch, confirmReceived, notHome as codNotHome } from "./cod";
import { sendTransfer } from "./transfers";
import { reservedProblem } from "./reserved-guard";
import { myLocations, assertMyBranch, assertSourcesSeen, onlyMyLocations, seenLocations } from "./branch-scope";
import { settleCountLines } from "./stock-count";
import { encodeItemPhoto } from "./item-photo";
import { putObject, deleteObject, newKey } from "./r2";
import { sniff, ATTACHMENT_SNIFF, checkSpreadsheet, checkRowCount } from "./upload-limits";
import { placeFields } from "./places";
import {
  postSalesInvoice, postPurchaseInvoice, postSaleWithDelivery, previewAtCost, postRetailSale, postPurchaseWithReceipt,
  postCreditNote, postDebitNote, postSupplierRefund,
  postSalesOrder, postPurchaseOrder, postDelivery, postGoodsReceipt,
  postSupplierPayment, postCustomerReceipt, hundiAccounts, nonTradeAccounts,
  postCashVoucher, postBankVoucher, postJournalVoucher,
  linkFulfilmentToOrder, closeOrderRemaining, reopenOrder,
  amendOrder, planOrderAmendment, amendInvoice, planInvoiceAmendment, giveOpeningToItsBranch,
  amendmentFingerprint, StalePlan, applyAdvance,
  type AmendmentPlan,
  postCashTransfer, postAccountOpening, postOpeningBatch, undoOpeningBatch, addToOpeningBatch, resettleConsignmentSale,
  amendVoucher, amendSettlement,
  postStockAdjustment,
  importItems, importVouchers, voidDocument, reconcileNegativeStock,
  postSalesReturn, postPurchaseReturn, postConsignmentReceipt,
  type InvoiceLine, type UnitDetail, type OpeningStockLine, type OpeningPartnerLine, type OrderLine, type FulfillmentLine, type Allocation, type VoucherLine,
  type AdjustmentLine, type ReturnLine, type TransferLine, type ConsignmentReceiptLine,
  postYearEndClose,
  saveDocumentDraft, deleteDocumentDraft,
  reopenFiscalYear,
} from "./posting";
import { postOnce, alreadyPosted } from "./idempotency";
import { serverT } from "./i18n-server";
import { priceFacts, priceProblem, withVoucher } from "./price-guard";
import { priceFromToday } from "./item-price";
import { managesPriceLists, notMyPriceLists, pricesBranch } from "./price-rights";
import { branchLevel, makeBranchLevel } from "./branch-prices";
import { openingPriceChanges, openingPriceTargets, saveOpeningPrices, type PriceTo, type SheetPrice } from "./opening-prices";
import { earnPoints } from "./members";
import { resolveTenders, stampReceipt, type Tender } from "./payment-channels";
import { postMoreTenders } from "./pos-sale";
import { postReturnWithRefund, refundReturn, dryRun, type RefundSpec, type MoneyPreview } from "./refund";
/**
 * A message for the person who caused it, in their interface language
 * (messages/<locale>.json › actions). English is the fallback. Only what is
 * shown changes; every check and every posting is the same in any language.
 */
async function m(key: string, values?: Record<string, string | number>): Promise<string> {
  return (await serverT("actions"))(key as never, values as never);
}

/**
 * What is wrong with codes typed by hand for variants, or null. One per
 * variant, none blank, none twice, none already on another item — and none
 * equal to a code this same save is about to use (`alsoTaking`). `except` is
 * the items being renamed, which may keep the code they already have.
 */
async function manualCodeProblem(
  co: string, codes: string[], expected: number, alsoTaking: string[] = [], except: string[] = [],
): Promise<string | null> {
  if (codes.length !== expected || codes.some((c) => !c)) return m("variantCodesMissing");
  const bad = codes.find((c) => !/^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(c));
  if (bad) return m("variantCodeInvalid", { code: bad });
  const seen = new Set<string>();
  for (const c of codes) {
    if (seen.has(c) || alsoTaking.includes(c)) return m("variantCodeTwice", { code: c });
    seen.add(c);
  }
  const [used] = await sql`
    select code, name from item
     where company_id = ${co} and code = any(${codes})
       and id <> all(${except}::uuid[])
     limit 1`;
  return used ? m("codeUsedBy", { code: used.code, name: used.name }) : null;
}

/** For the product form's preview: where model-code numbering would start. */
export async function nextModelNumber(prefix: string): Promise<number | null> {
  await requirePermission("items.manage");
  const p = String(prefix ?? "").trim().toUpperCase();
  if (!MODEL_CODE.test(p)) return null;
  return firstFreeNumber(sql, await companyId(), p);
}


export type ActionResult =
  | { error: string }
  // draftId comes back so a form that saves twice updates one row instead of
  // leaving a trail of half-written copies. Optional, so every existing
  // caller that only asks whether "ok" is in the result is unaffected.
  | { ok: true; draftId?: string };



/** Combines a date field with an optional time-of-day field into one ISO
 *  timestamp — blank time falls back to midnight, same as before either
 *  existed. Used for stock-in events, where FIFO ordering wants to know
 *  when stock actually arrived, not just what date it's dated. */
function dateTime(fd: FormData, dateKey: string, timeKey: string): string {
  const date = str(fd, dateKey);
  const time = str(fd, timeKey);
  return time ? `${date}T${time}` : date;
}

/** A weight in kg from a form: null when blank, refused unless above zero. */
function weightKg(fd: FormData): number | null | "bad" {
  const v = String(fd.get("weight_kg") ?? "").trim();
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 10000) / 10000 : "bad";
}

/** A month count from a form, or null when left blank. */
function months(fd: FormData, key: string): number | null {
  const v = String(fd.get(key) ?? "").trim();
  if (v === "") return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 120) throw new Error("Warranty must be 0 to 120 months");
  return n;
}

async function companyId(): Promise<string> {
  const [c] = await sql`select id from company order by created_at limit 1`;
  if (!c) throw new Error("No company is set up");
  return c.id;
}

/** Whether the company's package includes a feature (gating, not security: lib/plans.ts). */
async function planHas(feature: Feature): Promise<boolean> {
  const [c] = await sql`select plan from company order by created_at limit 1`;
  return !!c && planIncludes(c.plan as Plan, feature);
}

/**
 * What the photo picker asked for, if anything.
 *
 * Three states, and the third is the common one: a new picture, an explicit
 * removal, or a form that never touched the field. Only the first two write,
 * so saving a name never disturbs a photo that was already there.
 */
type PhotoChange = { set: { key: string } } | { clear: true } | null;

async function photoFrom(fd: FormData): Promise<PhotoChange> {
  const data = str(fd, "photo_data");
  if (data) {
    // An add-on (owner, 2026-12-03): refused here, where every photo upload
    // passes, not only hidden on the form. Removing one is always allowed.
    if (!hasModule(await getCompany(), "product_photos")) {
      throw new Error("Product photos are not in this company's package (add-on product_photos).");
    }
    // Re-encoded first and uploaded second, so what reaches the bucket is
    // always a WebP this app produced — never the file as it arrived. The
    // upload happens before the row is written, which means a transaction
    // that then fails leaves an object nobody references. That is the same
    // trade the delete makes in the other direction: an orphan costs a
    // fraction of a cent, and the alternative is a row pointing at bytes
    // that were never stored.
    const encoded = await encodeItemPhoto(data);
    const key = newKey("item", "photo.webp");
    await putObject({
      bucket: "public", key, body: encoded.bytes, contentType: encoded.mime,
    });
    return { set: { key } };
  }
  if (str(fd, "photo_remove") === "1") return { clear: true };
  return null;
}

/** Redirects with a one-shot confirmation the destination page pops as a toast. */
function redirectWithToast(path: string, message: string): never {
  const sep = path.includes("?") ? "&" : "?";
  redirect(`${path}${sep}toast=${encodeURIComponent(message)}`);
}

// ------------------------------------------------------------ first run --

export async function setupCompany(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const toastMsg = "Company set up";

  try {
    // Public, because it runs before anyone can sign in — so it works exactly
    // once. One database serves one business.
    const [exists] = await sql`select 1 as yes from company limit 1`;
    if (exists) return { error: "This database already has a company." };

    const name = str(fd, "name");
    const code = str(fd, "code").toUpperCase();
    const month = num(fd, "fiscal_year_start_month");
    const start = str(fd, "fiscal_year_start");

    if (!name) return { error: "Company name is required" };
    if (!code) return { error: "A short code is required" };
    if (!start) return { error: "Choose when the financial year starts" };
    if (month < 1 || month > 12) return { error: "Financial year start month must be 1 to 12" };

    await scaffoldCompany({
      code,
      name,
      nameMy: str(fd, "name_my") || null,
      baseCurrency: str(fd, "base_currency") || "MMK",
      fiscalYearStartMonth: month,
      fiscalYearStart: start,
      officeName: str(fd, "office_name") || "Head Office",
      warehouseName: str(fd, "warehouse_name") || "Main Warehouse",
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/", "layout");
  redirectWithToast("/items/categories", toastMsg);
}

export async function companyExists(): Promise<boolean> {
  const rows = await sql`select 1 from company limit 1`;
  return rows.length > 0;
}

// --------------------------------------------------------------- partners --

/** The "Sell at purchase price" tick (0295), only from a manager's form that asked. Null leaves it as it is. */
function atCostTick(user: Parameters<typeof can>[0], fd: FormData): boolean | null {
  return fd.has("at_cost_asked") && can(user, "discount.unlimited") ? fd.get("at_cost") === "on" : null;
}

export async function createPartner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("partners.manage");
  const toastMsg = await m("partnerAdded");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();

    const name = str(fd, "name");
    const isCustomer = fd.get("is_customer") === "on";
    const isSupplier = fd.get("is_supplier") === "on";
    const isCourier = fd.get("is_courier") === "on";
    const isHundi = fd.get("is_hundi") === "on";
    const isNonTrade = fd.get("is_non_trade") === "on";

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (!isCustomer && !isSupplier && !isCourier && !isHundi && !isNonTrade) return { error: await m("chooseRole") };
    // Trade and non-trade stay apart (owner, 2026-12-21; 0291 refuses it too).
    if (isNonTrade && (isCustomer || isSupplier || isCourier || isHundi)) return { error: await m("nonTradeAlone") };
    // Where a customer is, from the township list (0239). An answer is
    // required, and "Not sure yet" is one.
    const place = await placeFields(str(fd, "place_code"));
    if (isCustomer && !place) return { error: "Choose the customer’s township, city or region — or “Not sure yet”." };

    const dup = await sql`
      select 1 from business_partner where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      insert into business_partner
        (company_id, code, name, name_my, company_name, is_customer, is_supplier, is_courier, is_hundi, is_non_trade, cod_fee_mode,
         place_code, city, region, township, address, phone, payment_terms_days, credit_limit, price_level_id,
         category_id, supplier_category_id, currency, member_card_id,
         contact_person, email, notes, at_cost)
      values
        (${co}, ${code}, ${name}, ${str(fd, "name_my") || null},
         ${str(fd, "company_name") || null}, ${isCustomer}, ${isSupplier}, ${isCourier}, ${isHundi}, ${isNonTrade}, ${feeMode(fd) ?? "DEDUCTED"},
         ${place?.place_code ?? null}, ${place?.city ?? null}, ${place?.region ?? null}, ${place?.township ?? null},
         ${str(fd, "address") || null},
         ${str(fd, "phone") || null}, ${num(fd, "payment_terms_days")},
         ${fd.get("credit_limit") ? num(fd, "credit_limit") : null},
         -- Which column of the price list this customer buys from. Null
         -- means the first level, which is what every customer had before
         -- anyone could choose.
         ${str(fd, "price_level_id") || null},
         -- What kind of shop it is. Classification only; it changes
         -- nothing about what they are charged or allowed to owe.
         ${str(fd, "category_id") || null},
         ${str(fd, "supplier_category_id") || null},
         ${(str(fd, "currency") || "").toUpperCase() || null},
         ${str(fd, "member_card_id") || null},
         ${str(fd, "contact_person") || null}, ${str(fd, "email") || null},
         ${str(fd, "notes") || null}, ${isCustomer && !!atCostTick(user, fd)})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/partners");
  // Back to the list they were looking at. Editing a supplier and being
  // returned to the unfiltered list — reading customers — loses the filter
  // and the place in it, which on a long partner list is the whole search
  // again.
  redirectWithToast(listPath(fd), toastMsg);
}

/** The partner list as it was being viewed, so a save returns to it. */
function listPath(fd: FormData): string {
  // Edited on a customer's own page: back to that page.
  const back = String(fd.get("back") ?? "");
  if (/^\/partners\/[0-9a-f-]{36}$/i.test(back)) return back;
  const role = String(fd.get("role") ?? "");
  return role === "customer" || role === "supplier" || role === "non-trade"
    ? `/partners?role=${role}`
    : "/partners";
}

export async function updatePartner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("partners.manage");
  const toastMsg = await m("partnerUpdated");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    const isCustomer = fd.get("is_customer") === "on";
    const isSupplier = fd.get("is_supplier") === "on";
    const isCourier = fd.get("is_courier") === "on";
    const isHundi = fd.get("is_hundi") === "on";
    const isNonTrade = fd.get("is_non_trade") === "on";

    if (!id) return { error: await m("choosePartner") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (!isCustomer && !isSupplier && !isCourier && !isHundi && !isNonTrade) return { error: await m("chooseRole") };
    // Trade and non-trade stay apart (owner, 2026-12-21; 0291 refuses it too).
    if (isNonTrade && (isCustomer || isSupplier || isCourier || isHundi)) return { error: await m("nonTradeAlone") };

    const dup = await sql`
      select 1 from business_partner where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };
    // Left as it is when the form did not carry the place.
    const place = await placeFields(str(fd, "place_code"));

    await sql`
      update business_partner set
        code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
        company_name = ${str(fd, "company_name") || null},
        member_card_id = ${str(fd, "member_card_id") || null},
        contact_person = ${str(fd, "contact_person") || null}, email = ${str(fd, "email") || null},
        notes = ${str(fd, "notes") || null},
        is_customer = ${isCustomer}, is_supplier = ${isSupplier}, is_courier = ${isCourier}, is_hundi = ${isHundi}, is_non_trade = ${isNonTrade},
        -- How a courier charges for COD (0234); kept when the form does not ask.
        cod_fee_mode = coalesce(${feeMode(fd)}, cod_fee_mode),
        ${place ? sql`place_code = ${place.place_code}, city = ${place.city}, region = ${place.region}, township = ${place.township},` : sql``}
        address = ${str(fd, "address") || null},
        phone = ${str(fd, "phone") || null}, payment_terms_days = ${num(fd, "payment_terms_days")},
        -- Blank means "measure it", not zero: an empty override falls back
        -- to what the receipts say, and nought would claim same-day supply.
        lead_time_days = ${fd.get("lead_time_days") ? num(fd, "lead_time_days") : null},
        credit_limit = ${fd.get("credit_limit") ? num(fd, "credit_limit") : null},
        price_level_id = ${str(fd, "price_level_id") || null},
        at_cost = ${isCustomer} and coalesce(${atCostTick(user, fd)}::boolean, at_cost),
        category_id = ${str(fd, "category_id") || null},
        supplier_category_id = ${str(fd, "supplier_category_id") || null},
        -- What they bill in: a Shenzhen supplier is CNY, and every purchase
        -- document for them defaults to it. Blank is kyat.
        currency = ${(str(fd, "currency") || "").toUpperCase() || null},
        is_active = ${fd.get("is_active") === "on"}
      where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/partners");
  // Back to the list they were looking at. Editing a supplier and being
  // returned to the unfiltered list — reading customers — loses the filter
  // and the place in it, which on a long partner list is the whole search
  // again.
  redirectWithToast(listPath(fd), toastMsg);
}

/** Deactivates a partner without touching any document already against them. */
export async function deactivatePartner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("choosePartner") };

    await sql`update business_partner set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/partners");
  redirectWithToast(listPath(fd), await m("partnerDeactivated"));
}

/** Puts back what deactivatePartner retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activatePartner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("choosePartner") };

    await sql`update business_partner set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/partners");
  redirectWithToast(listPath(fd), await m("partnerReactivated"));
}

/** Hard delete only succeeds for a partner with no documents against them. Deactivating is the way to retire one. */
export async function deletePartner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("choosePartner") };

    await sql`delete from business_partner where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: await m("partnerInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/partners");
  redirectWithToast(listPath(fd), await m("partnerDeleted"));
}

// ------------------------------------------------------ categories & items --

export async function createCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  let returnTo: string | null = null;
  let composedCode: string | null = null;
  const toastMsg = await m("categoryAdded");

  try {
    const co = await companyId();

    const segment = str(fd, "segment").toUpperCase();
    const name = str(fd, "name");
    const parentId = str(fd, "parent_id") || null;
    returnTo = str(fd, "return_to") || null;

    if (!segment) return { error: await m("segmentRequired") };
    if (!name) return { error: await m("nameRequired") };

    if (parentId) {
      const [parent] = await sql`
        select parent_id from item_group where id = ${parentId} and company_id = ${co}`;
      if (!parent) return { error: await m("categoryGone") };
      if (parent.parent_id) {
        return { error: await m("twoLevels") };
      }
    }

    // The full code is the parent chain plus this segment, composed by
    // trigger. Two siblings sharing a segment would compose to the same
    // code, so check the composed value rather than the segment alone.
    const [composed] = await sql`
      select fn_compose_group_code(${parentId}::uuid, ${segment}) as code`;
    composedCode = composed.code;

    const dup = await sql`
      select name from item_group where company_id = ${co} and code = ${composed.code}`;
    if (dup.length) {
      return { error: await m("codeUsedBy", { code: composed.code, name: dup[0].name }) };
    }

    // A top category sold by this shop, where it tracks serial numbers (0200); a sub category follows its parent.
    const [shop] = await sql`select features from company where id = ${co}`;
    const identity = !parentId && str(fd, "purchase_only") !== "1" && serialTrackingOn(shop as never) && isTracking(fd.get("identity"))
      ? str(fd, "identity") : "NONE";
    await sql`
      insert into item_group (company_id, parent_id, segment, code, name, name_my, purchase_only, identity)
      values (${co}, ${parentId}, ${segment}, ${composed.code}, ${name},
              ${str(fd, "name_my") || null}, ${str(fd, "purchase_only") === "1"},
              ${identity})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code: String(composedCode) }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath("/items/new");
  redirectWithToast(returnTo || "/items/categories", toastMsg);
}

/**
 * Name only — not segment, parent, or code. Segment drives this category's
 * own composed code and every descendant's, and parent is a tree move; both
 * already have dedicated flows (createCategory's segment at creation time,
 * moveCategory/insertCategoryAbove for restructuring). This is the quick
 * "fix a typo" / "retire it" edit, not a restructure.
 */
export async function updateCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const toastMsg = await m("categoryUpdated");
  const returnTo = str(fd, "return_to") || "/items/categories";
  const id = str(fd, "id");

  try {
    const co = await companyId();
    const name = str(fd, "name");

    if (!id) return { error: await m("chooseCategory") };
    if (!name) return { error: await m("nameRequired") };

    const notForSale = fd.get("purchase_only") === "on";
    await sql.begin(async (tx) => {
      await tx`
        update item_group set
          name = ${name}, name_my = ${str(fd, "name_my") || null},
          is_active = ${fd.get("is_active") === "on"}
        where id = ${id} and company_id = ${co}`;
      const identity = fd.get("identity");
      if (isTracking(identity)) await setCategoryTracking(tx, co, id, identity);
      // Not for sale reaches every sub-category; its products are bought, never
      // stocked or sold (0267). Stocked products must be moved out first.
      const [was] = await tx`select purchase_only from item_group where id = ${id} and company_id = ${co}`;
      if (!was) return;
      if (was.purchase_only !== notForSale) {
        const branch = tx`with recursive b as (select id from item_group where id = ${id}
                            union all select g.id from item_group g join b on g.parent_id = b.id) select id from b`;
        if (notForSale) {
          const [s] = await tx`select count(*)::int as n from item where item_group_id in (${branch}) and is_stocked`;
          if (s.n > 0) throw new Error(await m("notForSaleStocked", { n: s.n }));
        }
        await tx`update item_group set purchase_only = ${notForSale} where id in (${branch}) and company_id = ${co}`;
      }
      if (!notForSale) return;
      // Where its purchases post: its own account, or blank to use the parent's.
      // Sub-categories without their own follow it (fn_resolve_account_for_item).
      const account = str(fd, "cost_account_id");
      if (account && !(await getNotForSaleAccounts(co)).some((a) => a.id === account)) {
        throw new Error(await m("costAccountInvalid"));
      }
      await tx`delete from account_determination
                where company_id = ${co} and role = 'COGS' and item_group_id = ${id}
                  and partner_id is null and location_id is null`;
      if (account) {
        await tx`insert into account_determination (company_id, role, item_group_id, account_id)
                 values (${co}, 'COGS', ${id}, ${account})`;
      } else {
        const [up] = await tx`
          with recursive up as (select id, parent_id from item_group where id = ${id}
                                union all select g.id, g.parent_id from item_group g join up on g.id = up.parent_id)
          select exists (select 1 from account_determination d join up on up.id = d.item_group_id
                          where d.role = 'COGS' and d.partner_id is null and d.location_id is null) as has`;
        if (!up.has) throw new Error(await m("costAccountRequired"));
      }
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath(`/items/categories/${id}`);
  redirectWithToast(returnTo, toastMsg);
}

/** Deactivates a category without touching any item or sub category already filed under it. */
export async function deactivateCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const returnTo = str(fd, "return_to") || "/items/categories";
  const id = str(fd, "id");

  try {
    const co = await companyId();
    if (!id) return { error: await m("chooseCategory") };

    await sql`update item_group set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath(`/items/categories/${id}`);
  redirectWithToast(returnTo, await m("categoryDeactivated"));
}

/** Puts back what deactivateCategory retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const returnTo = str(fd, "return_to") || "/items/categories";

  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseCategory") };

    await sql`update item_group set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath("/items/subcategories");
  redirectWithToast(returnTo, await m("categoryReactivated"));
}

/**
 * Hard delete only succeeds for a category with nothing filed under it —
 * no items, no sub categories. Deactivating is the way to retire one that
 * has history.
 */
export async function deleteCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const returnTo = str(fd, "return_to") || "/items/categories";

  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseCategory") };

    await sql`delete from item_group where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: await m("categoryInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  redirectWithToast(returnTo, await m("categoryDeleted"));
}

/**
 * Inserts a new category directly above an existing one: the new category
 * takes the target's place in the tree, and the target moves underneath it.
 * The whole branch below the target comes along, since it hangs off the
 * target rather than off its parent.
 */
export async function insertCategoryAbove(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const toastMsg = await m("categoryInserted");

  try {
    const co = await companyId();

    const targetId = str(fd, "target_id");
    const segment = str(fd, "segment").toUpperCase();
    const name = str(fd, "name");

    if (!targetId) return { error: await m("chooseCategoryToLift") };
    if (!segment) return { error: await m("segmentRequired") };
    if (!name) return { error: await m("nameRequired") };

    await sql.begin(async (tx) => {
      const [target] = await tx`
        select id, parent_id from item_group
         where id = ${targetId} and company_id = ${co}`;
      if (!target) throw new Error(await m("categoryGone"));
      if (target.parent_id) {
        throw new Error(await m("alreadySub"));
      }

      const [kid] = await tx`
        select 1 from item_group where parent_id = ${target.id} limit 1`;
      if (kid) {
        throw new Error(await m("hasSubs"));
      }

      const [composed] = await tx`
        select fn_compose_group_code(${target.parent_id}::uuid, ${segment}) as code`;

      const [dup] = await tx`
        select name from item_group where company_id = ${co} and code = ${composed.code}`;
      if (dup) throw new Error(await m("codeUsedBy", { code: composed.code, name: dup.name }));

      const [created] = await tx`
        insert into item_group (company_id, parent_id, segment, code, name, name_my)
        values (${co}, ${target.parent_id}, ${segment}, ${composed.code}, ${name},
                ${str(fd, "name_my") || null})
        returning id`;

      await tx`
        update item_group set parent_id = ${created.id} where id = ${target.id}`;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath("/items/new");
  redirectWithToast("/items/categories", toastMsg);
}

/** Re-parents a category. Refuses moves that would make the tree cyclic. */
export async function moveCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();

    const id = str(fd, "id");
    const newParent = str(fd, "new_parent_id") || null;

    if (!id) return { error: await m("chooseCategoryToMove") };
    if (id === newParent) return { error: await m("selfParent") };

    if (newParent) {
      // Moving a category under one of its own descendants would detach the
      // branch from the tree entirely and loop forever when walking it.
      const cycle = await sql`
        with recursive descendants as (
          select id from item_group where id = ${id} and company_id = ${co}
          union all
          select g.id from item_group g join descendants d on g.parent_id = d.id
        )
        select 1 from descendants where id = ${newParent}`;
      if (cycle.length) {
        return { error: await m("ownBranch") };
      }

      // Categories only nest two levels deep, so the new parent must itself
      // be a top-level category, and a branch with sub categories of its own
      // can only move to the top level (its children would land too deep).
      const [np] = await sql`
        select parent_id from item_group where id = ${newParent} and company_id = ${co}`;
      if (!np) return { error: await m("categoryGone") };
      if (np.parent_id) {
        return { error: await m("twoLevels") };
      }

      const [kid] = await sql`
        select 1 from item_group where parent_id = ${id} and company_id = ${co} limit 1`;
      if (kid) {
        return { error: await m("hasSubsMoveTop") };
      }
    }

    await sql`
      update item_group set parent_id = ${newParent}
       where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/categories");
  revalidatePath("/items/new");
  redirectWithToast("/items/categories", await m("categoryMoved"));
}

export async function createItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const me = await requirePermission("items.manage");
  let returnTo: string | null = null;
  let fullCode: string | null = null;
  let toastMsg = await m("itemAdded");
  // A product with variants lands on its variants page, where each one can be priced.
  let variantsOf: string | null = null;

  try {
    const co = await companyId();
    returnTo = str(fd, "return_to") || null;

    let serial = str(fd, "serial").toUpperCase();
    const name = str(fd, "name");
    const groupId = str(fd, "item_group_id");
    const uomId = str(fd, "base_uom_id");
    const brandId = str(fd, "brand_id") || null;

    /* The packs this item is bought and sold in, named at creation rather
       than discovered later on the edit panel. Same shape the edit path
       reads, so one component serves both. */
    let newPacks: { uomId: string; factor: number; price: number | null; retailPrice: number | null }[] = [];
    const rawNewPacks = str(fd, "packs");
    if (rawNewPacks) {
      try {
        newPacks = (JSON.parse(rawNewPacks) as any[])
          .map((p) => ({ uomId: String(p.uomId ?? ""), factor: Number(p.factor), price: packPrice(p.price), retailPrice: packPrice(p.retailPrice) }))
          .filter((p) => p.uomId && p.factor > 0);
      } catch {
        return { error: await m("packsUnreadable") };
      }
      if (newPacks.length > 0 && !(await packsAllowed(co))) return { error: PACKS_OFF };
      if (newPacks.some((p) => p.uomId === uomId)) {
        return { error: await m("packSameAsBase") };
      }
      const seen = new Set<string>();
      for (const p of newPacks) {
        if (seen.has(p.uomId)) return { error: await m("unitTwice") };
        seen.add(p.uomId);
      }
    }
    const salePrice = num(fd, "sale_price");
    // A wholesaler's second list: what each unit sells for at Retail.
    const retailPrices = [{ uomId, price: num(fd, "retail_price") || null }, ...newPacks.map((p) => ({ uomId: p.uomId, price: p.retailPrice }))]
      .filter((p): p is { uomId: string; price: number } => p.price != null);
    if (retailPrices.some((p) => p.price < 0)) return { error: "A price cannot be negative." };
    const nameMy = str(fd, "name_my") || null;
    /**
     * Which attributes this product varies by and which of their values it
     * uses. Absent for the overwhelming majority of items, which are one
     * thing and not twelve.
     */
    /**
     * What this product varies by, and which combinations of it exist.
     *
     * The two travel separately because they are different facts. The
     * attributes are recorded against the parent and stay true even for a
     * combination nobody stocks — a shirt varies by size whether or not it
     * is sold in XL. The combinations are the items to create, and the form
     * decides them: a shop selling Black in S/M/L and White only in M asks
     * for four, not the six the grid would produce.
     */
    const variantPlan: {
      attributes: string[]; combos: string[][]; codes: string[] | null; modelCode: string | null;
      /** Per combination: a typed name, or null for the generated one. */
      names: (string | null)[];
      /** Per combination: IMEI, SERIAL, OPTIONAL or NONE, or null for the product's. */
      tracking: (string | null)[];
      /** Per combination: kept on purpose beside an identical one. */
      separate: boolean[];
      /** Per combination: an activated phone — the same values with Activation on. */
      activated: boolean[];
    } = (() => {
      const empty = { attributes: [] as string[], combos: [] as string[][], codes: null, modelCode: null,
                      names: [], tracking: [], separate: [], activated: [] };
      const raw = str(fd, "variant_plan");
      if (!raw) return empty;
      try {
        const parsed = JSON.parse(raw);
        const attributes: string[] = Array.isArray(parsed?.attributes)
          ? parsed.attributes.map(String).filter(Boolean) : [];
        const combos: string[][] = Array.isArray(parsed?.combos)
          ? parsed.combos
              .map((c: any) => (Array.isArray(c) ? c.map(String).filter(Boolean) : []))
              .filter((c: string[]) => c.length > 0)
          : [];
        // Neither half means anything alone: attributes with no combinations
        // build nothing, and combinations with no attributes leave the parent
        // unable to say what it varies by. Either way it is an ordinary item.
        // Codes typed by hand, one per combination in the same order, when the
        // form was on its Manual codes tab. Absent means compose them.
        const codes: string[] | null = Array.isArray(parsed?.codes)
          ? parsed.codes.map((c: unknown) => String(c ?? "").trim().toUpperCase()) : null;
        // Or one model code (IPC) the variants are numbered under: IPC001, IPC002…
        const modelCode = !codes && typeof parsed?.modelCode === "string"
          ? parsed.modelCode.trim().toUpperCase() : null;
        const list = <T,>(k: string, f: (x: unknown) => T): T[] =>
          Array.isArray(parsed?.[k]) ? parsed[k].map(f) : combos.map(() => f(null));
        const names = list("names", (x) => (typeof x === "string" && x.trim() ? x.trim().slice(0, 200) : null));
        const tracking = list("tracking", (x) => (["IMEI", "SERIAL", "OPTIONAL", "NONE"].includes(String(x)) ? String(x) : null));
        const separate = list("separate", (x) => x === true);
        const activated = list("activated", (x) => x === true);
        return attributes.length > 0 && combos.length > 0
          ? { attributes, combos, codes, modelCode, names, tracking, separate, activated } : empty;
      } catch { return empty; }
    })();

    if (!serial && variantPlan.combos.length === 0 && str(fd, "code_mode") !== "model") return { error: await m("itemCodeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (!groupId) return { error: await m("chooseCategory") };
    if (!uomId) return { error: await m("chooseUnit") };

    const [grp] = await sql`
      select code from item_group where id = ${groupId} and company_id = ${co}`;
    if (!grp) return { error: await m("categoryGone") };

    /* How a product without variants gets its code, from the form's code
       assignment: numbered under a model code (VT005), or typed whole and kept
       as typed (ADP01). Neither — an older form — composes it from the
       category, as before. With variants the variants carry the codes. */
    const codeMode = str(fd, "code_mode");
    const single = variantPlan.combos.length === 0;
    const singleModel = single && codeMode === "model" ? str(fd, "model_code").toUpperCase() : null;
    const singleManual = single && codeMode === "manual";
    if (singleModel !== null && !MODEL_CODE.test(singleModel)) return { error: await m("modelCodeInvalid") };
    if (singleManual && !/^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(serial)) {
      return { error: serial ? await m("variantCodeInvalid", { code: serial }) : await m("itemCodeRequired") };
    }

    // A product with variants is not sold itself, so its own code may be left
    // blank: it is numbered within the category, as a quick-added item is.
    if (!serial && singleModel === null) {
      const [next] = await sql`
        select coalesce(max(serial::int), 0) + 1 as n from item
         where company_id = ${co} and item_group_id = ${groupId} and serial ~ '^[0-9]+$'`;
      serial = String(next.n).padStart(3, "0");
    }

    if (singleModel === null) {
      fullCode = singleManual ? serial : composeItemCode(grp.code, serial);
      const dup = await sql`
        select name from item where company_id = ${co} and code = ${fullCode}`;
      if (dup.length) {
        return { error: await m("codeUsedBy", { code: String(fullCode), name: dup[0].name }) };
      }
    }

    if (variantPlan.codes) {
      const problem = await manualCodeProblem(co, variantPlan.codes, variantPlan.combos.length, fullCode ? [fullCode] : []);
      if (problem) return { error: problem };
    }
    if (variantPlan.modelCode !== null && !MODEL_CODE.test(variantPlan.modelCode)) {
      return { error: await m("modelCodeInvalid") };
    }

    // Per unit, copied to every variant (a charger box weighs what its model does).
    const newWeight = weightKg(fd);
    if (newWeight === "bad") return { error: "Weight must be a number of kg above zero, or left blank." };

    // Before the transaction: re-encoding is the slow part and the part most
    // likely to be refused, and an unreadable file should fail the save rather
    // than hold a write open while sharp works.
    const photo = await photoFrom(fd);

    // How each unit is named: IMEI, serial number, or not at all. The older
    // yes/no switch still means IMEI where a form sends only that.
    // A company with serial numbers switched off counts every product (0200).
    const [feat] = await sql`select features from company where id = ${co}`;
    // A service or charge (not stocked) is never tracked unit by unit either.
    const identity = !serialTrackingOn(feat) || fd.get("is_stocked") === null ? "NONE"
      : (["IMEI", "SERIAL", "OPTIONAL", "NONE"] as const).find((v) => v === str(fd, "identity"))
        ?? (fd.get("tracks_serial") !== null ? "IMEI" : "NONE");

    // An option not offered for this kind of product — Memory on an iPhone —
    // is refused here as well as hidden on the form.
    if (variantPlan.attributes.length > 0) {
      const off = await sql`
        select name from variant_attribute
         where id in ${sql(variantPlan.attributes)}
           and identities is not null and not (${identity} = any(identities))`;
      if (off.length > 0) return { error: await m("notForThisKind", { name: off[0].name }) };
      if (brandId) {
        const notBrand = await sql`
          select a.name from variant_attribute a, brand b
           where a.id in ${sql(variantPlan.attributes)} and b.id = ${brandId}
             and (upper(b.code) = any(a.not_for_brands) or upper(b.name) = any(a.not_for_brands))`;
        if (notBrand.length > 0) return { error: await m("notForThisKind", { name: notBrand[0].name }) };
      }
    }

    await sql.begin(async (tx) => {
      // Numbered under the model code here, under a lock on the prefix, so
      // two products saved together cannot both take VT005.
      if (singleModel !== null) {
        await tx`select pg_advisory_xact_lock(hashtext(${co + ":" + singleModel}))`;
        serial = modelItemCode(singleModel, await firstFreeNumber(tx, co, singleModel));
        fullCode = serial;
      }
      const [item] = await tx`
        insert into item
          (company_id, item_group_id, brand_id, serial, code, code_is_manual, name, name_my, short_name, base_uom_id, is_stocked,
           tracks_batch, tracks_expiry, identity, warranty_months, supplier_warranty_months, weight_kg)
        values
          (${co}, ${groupId}, ${brandId}, ${serial}, ${fullCode}, ${singleModel !== null || singleManual},
           ${name}, ${str(fd, "name_my") || null}, ${str(fd, "short_name") || null},
           ${uomId}, ${fd.get("is_stocked") !== null},
           -- Expiry without batches is a date attached to nothing, so the
           -- second is only honoured when the first is on.
           ${fd.get("tracks_batch") !== null},
           ${fd.get("tracks_batch") !== null && fd.get("tracks_expiry") !== null},
           ${identity}, ${months(fd, "warranty_months")},
           ${months(fd, "supplier_warranty_months")}, ${newWeight})
        returning id`;

      for (const p of newPacks) {
        await tx`
          insert into item_uom (company_id, item_id, uom_id, factor)
          values (${co}, ${item.id}, ${p.uomId}, ${p.factor})`;
        if (p.price != null) await priceFromToday(tx, co, item.id, null, p.uomId, p.price);
      }
      const [retailLevel] = retailPrices.length
        ? await tx`select id from price_level where company_id = ${co} and code = 'RETAIL'` : [];
      const priceAtRetail = async (itemId: string) => {
        if (retailLevel) for (const p of retailPrices) await priceFromToday(tx, co, itemId, retailLevel.id, p.uomId, p.price);
      };
      await priceAtRetail(item.id);

      if (photo && "set" in photo) {
        await tx`
          update item
             set photo_key = ${photo.set.key}, photo_mime = ${"image/webp"},
                 photo_updated_at = now()
           where id = ${item.id}`;
      }

      if (salePrice > 0) {
        const [level] = await tx`
          select id from price_level where company_id = ${co}
           -- A retail shop's sale price is its retail price: the POS reads that level.
           order by (code = 'RETAIL' and (select retail_mode from company where id = ${co})) desc, sort_order, code limit 1`;
        if (level) {
          await tx`
            insert into item_price
              (company_id, item_id, price_level_id, uom_id, currency, price)
            values (${co}, ${item.id}, ${level.id}, ${uomId}, 'MMK', ${salePrice})`;
        }
      }

      /**
       * The combinations, if this product varies.
       *
       * Every combination becomes an ordinary item with the row just created
       * as its parent, which is what lets stock, cost, price and barcode work
       * with no change anywhere: a variant is an item, so everything that
       * knows about items already knows about it.
       *
       * Generated here rather than typed, because four sizes and three
       * colours is twelve rows and nobody should enter twelve rows by hand
       * to sell one shirt — and the form has already dropped the ones this
       * shop does not sell, so what arrives is the list, not a grid to
       * expand.
       */
      if (variantPlan.combos.length > 0) {
        /* An activated phone carries the Activation value as one more option, so
           it is a different configuration from the sealed one beside it. Added
           here, before anything reads the combinations, so the duplicate check
           and the names see it too. */
        if (variantPlan.activated.some(Boolean)) {
          const [act] = await tx`
            select a.id as attr, o.id as opt, a.identities
              from variant_attribute a
              join variant_option o on o.attribute_id = a.id and o.code = 'ACTIVATED'
             where a.company_id = ${co} and a.code = 'ACT'`;
          if (!act) throw new Error("Activation is not set up here.");
          if (act.identities && !(act.identities as string[]).includes(identity)) {
            throw new Error("Activation is only offered for phones tracked by IMEI.");
          }
          if (!variantPlan.attributes.includes(act.attr as string)) variantPlan.attributes.push(act.attr as string);
          variantPlan.combos = variantPlan.combos.map((c, i) =>
            variantPlan.activated[i] && !c.includes(act.opt as string) ? [...c, act.opt as string] : c);
        }

        // Set-based: a model with 1,000 combinations was ~7,000 round trips
        // when each variant, option, pack and price was its own insert.
        await tx`insert into item_variant_attribute ${tx(variantPlan.attributes.map((attributeId, order) =>
          ({ item_id: item.id, attribute_id: attributeId, sort_order: order })))}`;

        const optionRows = await tx`
          select o.id, o.code, o.name, o.physical_value, o.attribute_id, a.name as attribute_name
            from variant_option o join variant_attribute a on a.id = o.attribute_id
           where o.id = any(${[...new Set(variantPlan.combos.flat())]})`;
        const byId = new Map(optionRows.map((o: any) => [o.id, o]));

        // The declared order of the attributes, so a shirt is "M / Red" and
        // never "Red / M" however the form happened to send it.
        const rank = new Map(variantPlan.attributes.map((a, i) => [a, i]));
        const ordered = (combo: string[]) => [...combo].sort((x, y) =>
          (rank.get(byId.get(x)?.attribute_id) ?? 0) -
          (rank.get(byId.get(y)?.attribute_id) ?? 0));

        const [level] = salePrice > 0 ? await tx`
          select id from price_level where company_id = ${co}
           -- A retail shop's sale price is its retail price: the POS reads that level.
           order by (code = 'RETAIL' and (select retail_mode from company where id = ${co})) desc, sort_order, code limit 1` : [];

        const valueGone = await m("variantValueGone");

        /* The same physical configuration twice — 42MM / Black beside 42 /
           Black. Refused unless the form says each later one is kept on
           purpose, and only someone allowed to keep duplicates may say so;
           those are recorded as acknowledged by them. */
        const keyOf = (combo: string[]) => physicalKey(combo.map((id) => {
          const o: any = byId.get(id);
          return { attributeId: String(o?.attribute_id ?? ""), physical: String(o?.physical_value ?? id) };
        }));
        const dupOf = repeats(variantPlan.combos.map(keyOf));
        for (const [i, j] of dupOf) {
          if (!variantPlan.separate[i]) {
            const label = (c: string[]) => c.map((id) => (byId.get(id) as any)?.name ?? "?").join(" / ");
            throw new Error(`${label(variantPlan.combos[i])} is the same configuration as ${label(variantPlan.combos[j])}. `
              + "Use the existing variant, or keep it separate on purpose.");
          }
          if (!can(me, "items.duplicates")) {
            throw new Error("Only a manager or administrator can keep two variants of the same configuration.");
          }
        }
        /* Numbered under the model code, from the first free number, inside
           this transaction and under a lock on the prefix, so two products
           saved at the same moment cannot both take IPC004. */
        if (variantPlan.modelCode) {
          await tx`select pg_advisory_xact_lock(hashtext(${co + ":" + variantPlan.modelCode}))`;
          const first = await firstFreeNumber(tx, co, variantPlan.modelCode);
          variantPlan.codes = variantPlan.combos.map((_, i) =>
            modelItemCode(variantPlan.modelCode!, first + i));
        }
        const planned = variantPlan.combos.map((raw, at) => {
          // An option id the form invented, or one deleted between loading
          // the page and saving it, would otherwise become "undefined" in
          // the middle of a code.
          if (raw.some((id) => !byId.has(id))) {
            throw new Error(valueGone);
          }
          const combo = ordered(raw);
          const parts = combo.map((id) => byId.get(id));
          const suffix = parts.map((p: any) => p.code).join("-");
          const label = parts.map((p: any) => optionLabel(p.attribute_name, p.name)).join(" / ");
          // A cellular iPad or Watch has an IMEI where the Wi-Fi one has
          // only a serial: the variant says which.
          // Unless the person chose otherwise for this one in the preview.
          const childIdentity = !serialTrackingOn(feat) ? "NONE" : variantPlan.tracking[at] ?? (identity === "SERIAL"
            && parts.some((p: any) => /cellular/i.test(p.name)) ? "IMEI" : identity);
          const custom = variantPlan.names[at];
          return {
            combo,
            row: {
              company_id: co, item_group_id: groupId, parent_item_id: item.id,
              // A typed code is the whole code (IPC010); otherwise it is
              // composed from the product's piece and the options.
              serial: variantPlan.codes ? variantPlan.codes[at] : serial + "-" + suffix,
              code_is_manual: Boolean(variantPlan.codes),
              name: custom ?? name + " " + label, name_is_custom: custom !== null,
              name_my: nameMy ? nameMy + " " + label : null,
              base_uom_id: uomId, valuation_method: "FIFO",
              is_stocked: fd.get("is_stocked") !== null, brand_id: brandId,
              tracks_batch: fd.get("tracks_batch") !== null,
              tracks_expiry: fd.get("tracks_batch") !== null && fd.get("tracks_expiry") !== null,
              identity: childIdentity,
              warranty_months: months(fd, "warranty_months"),
              supplier_warranty_months: months(fd, "supplier_warranty_months"),
              weight_kg: newWeight,
              duplicate_ack_by: dupOf.has(at) ? me.id : null,
              duplicate_ack_at: dupOf.has(at) ? new Date() : null,
            },
          };
        });

        // Chunked to stay well inside Postgres's 65,535-parameter limit.
        const idBySerial = new Map<string, string>();
        for (let i = 0; i < planned.length; i += 1000) {
          const made = await tx`insert into item ${tx(planned.slice(i, i + 1000).map((p) => p.row))}
                                returning id, serial`;
          for (const m of made) idBySerial.set(m.serial as string, m.id as string);
        }

        const options = planned.flatMap((p) => p.combo.map((id) =>
          ({ item_id: idBySerial.get(p.row.serial)!, option_id: id })));
        for (let i = 0; i < options.length; i += 5000) {
          await tx`insert into item_variant_option ${tx(options.slice(i, i + 5000))}`;
        }
        /* The variants are what is actually bought and sold, so they
           inherit the packs as they already inherit the base unit and
           the price. A carton of shirts is a carton of each size; a
           pack left only on the parent would apply to nothing. */
        const packRows = planned.flatMap((p) => newPacks.map((pk) =>
          ({ company_id: co, item_id: idBySerial.get(p.row.serial)!, uom_id: pk.uomId, factor: pk.factor })));
        for (let i = 0; i < packRows.length; i += 5000) {
          await tx`insert into item_uom ${tx(packRows.slice(i, i + 5000))}`;
        }
        for (const p of planned) {
          for (const pk of newPacks) {
            if (pk.price != null) await priceFromToday(tx, co, idBySerial.get(p.row.serial)!, null, pk.uomId, pk.price);
          }
          await priceAtRetail(idBySerial.get(p.row.serial)!);
        }
        if (level) {
          const prices = planned.map((p) => ({ company_id: co, item_id: idBySerial.get(p.row.serial)!,
            price_level_id: level.id, uom_id: uomId, currency: "MMK", price: salePrice }));
          for (let i = 0; i < prices.length; i += 5000) {
            await tx`insert into item_price ${tx(prices.slice(i, i + 5000))}`;
          }
        }
        variantsOf = item.id as string;
        const n = planned.length;
        toastMsg = `${n} variant${n === 1 ? "" : "s"} created` +
          (level ? ` at ${salePrice.toLocaleString("en-US")} MMK. ` : ". ") +
          "Set a different price or barcode for any size or colour below.";
      }
    });
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code: String(fullCode) }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  // Finished: the draft it was carried on from (item_draft, 0263) has done its job.
  const fromItemDraft = str(fd, "draft_id");
  if (isUuid(fromItemDraft)) {
    await sql`delete from item_draft where id = ${fromItemDraft} and company_id = ${me.companyId}`;
    revalidatePath("/products");
  }
  revalidatePath("/items");
  revalidatePath("/items/categories");
  revalidatePath("/items/stock");
  redirectWithToast(variantsOf ? `/items/${variantsOf}/variants` : returnTo || "/products", toastMsg);
}

/**
 * Name, brand, unit, stocked/active — not code or category. The code is the
 * item's identity (composed from the category's own code plus a serial at
 * creation time); reclassifying it into a different category is a bigger,
 * rarer operation than this quick edit is for.
 */
export async function updateItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("items.manage");
  const toastMsg = await m("itemUpdated");

  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    const uomId = str(fd, "base_uom_id");

    if (!id) return { error: await m("chooseItem") };
    if (!name) return { error: await m("nameRequired") };
    if (!uomId) return { error: await m("chooseUnit") };

    /* The packs this item can be bought and sold in. Never a row for the
       item's own unit: that is the base, its factor is 1 by definition, and
       storing it would be a second answer to a settled question.

       Replacing the list cannot disturb a posted document — every line
       carries the factor it used, so a carton that becomes 20s next year
       leaves last year's receipts saying 24. */
    let packs: { uomId: string; factor: number; price: number | null; barcode: string | null }[] = [];
    const rawPacks = str(fd, "packs");
    if (rawPacks) {
      try {
        packs = (JSON.parse(rawPacks) as any[])
          .map((p) => ({ uomId: String(p.uomId ?? ""), factor: Number(p.factor), price: packPrice(p.price),
                         barcode: String(p.barcode ?? "").trim().slice(0, 64) || null }))
          .filter((p) => p.uomId && p.uomId !== uomId && p.factor > 0);
      } catch {
        return { error: await m("packsUnreadable") };
      }
      if (packs.length > 0 && !(await packsAllowed(co))) {
        const [had] = await sql`select 1 from item_uom where item_id = ${id} and company_id = ${co} limit 1`;
        if (!had) return { error: PACKS_OFF };
      }
      const seen = new Set<string>();
      for (const p of packs) {
        if (seen.has(p.uomId)) return { error: await m("unitTwice") };
        seen.add(p.uomId);
        if (p.factor === 1) {
          return { error: await m("packOfOne") };
        }
      }
    }

    const weight = weightKg(fd);
    if (weight === "bad") return { error: "Weight must be a number of kg above zero, or left blank." };
    /* A model (T-shirt) is never sold; its variants (Red / S) are. What the
       model's page says about units is said for all of them. */
    const [cur] = await sql`select base_uom_id from item where id = ${id} and company_id = ${co}`;
    if (!cur) return { error: await m("chooseItem") };
    const variantIds = (await sql`select id from item where parent_item_id = ${id} and company_id = ${co}`).map((r) => r.id as string);
    // Stock is counted in the unit: once anything was counted or written in it, it stays.
    if (uomId !== cur.base_uom_id) {
      const ids = [id, ...variantIds];
      const [used] = await sql`select 1 from stock_movement where item_id = any(${ids}) limit 1`;
      const [onDoc] = used ? [used] : await sql`select 1 from document_line where item_id = any(${ids}) limit 1`;
      if (onDoc) return { error: "The unit cannot change once stock or a document uses it: quantities already recorded would change meaning. Add a pack size instead." };
    }
    const photo = await photoFrom(fd);
    /** The object the old picture lived in, removed once the row is safely
     *  saved. Set inside the transaction, acted on after it. */
    let replaced: string | null = null;

    await sql.begin(async (tx) => {
      await tx`
        update item set
          name = ${name}, name_my = ${str(fd, "name_my") || null},
          -- Only from a form that has the field; another caller leaves it as it is.
          short_name = case when ${fd.has("short_name")} then ${str(fd, "short_name") || null} else short_name end,
          brand_id = ${str(fd, "brand_id") || null}, base_uom_id = ${uomId},
          is_stocked = ${fd.get("is_stocked") !== null},
          is_active = ${fd.get("is_active") === "on"}
        where id = ${id} and company_id = ${co}`;
      // Only when the form carries it: a model's page has no weight of its own.
      if (fd.has("weight_kg")) {
        await tx`update item set weight_kg = ${weight} where id = ${id} and company_id = ${co}`;
      }

      // Only when the form actually carried the field, so a caller that
      // does not know about packs cannot wipe them.
      if (rawPacks) {
        await tx`delete from item_uom where item_id = ${id}`;
        for (const p of packs) {
          if (p.barcode) {
            // A box's barcode must not be some product's own barcode: a scan would mean two things.
            const [clash] = await tx`select code from item where company_id = ${co} and barcode = ${p.barcode}`;
            if (clash) throw new Error(`Barcode ${p.barcode} is already ${clash.code}'s own barcode.`);
            const [other] = await tx`select i.code from item_uom iu join item i on i.id = iu.item_id
                                      where iu.company_id = ${co} and iu.barcode = ${p.barcode} and iu.item_id <> ${id}`;
            if (other) throw new Error(`Barcode ${p.barcode} is already on a pack of ${other.code}.`);
          }
          await tx`
            insert into item_uom (company_id, item_id, uom_id, factor, barcode)
            values (${co}, ${id}, ${p.uomId}, ${p.factor}, ${p.barcode})`;
          // "Sells at": the pack's price at the default level, dated; last month's stays.
          // A changed price needs the right to that list, as on Price levels (0286); an unchanged one writes nothing.
          if (p.price != null && await priceFromToday(tx, co, id, null, p.uomId, p.price)
              && await notMyPriceLists(user, [(await tx`select fn_default_price_level(${co}) as id`)[0].id as string])) {
            throw new Error(await m("priceListNotYours"));
          }
        }
      }
      // The unit purchases start in (0214): the stock unit, a pack, or a unit of its family.
      if (fd.has("purchase_uom_id")) {
        const buy = str(fd, "purchase_uom_id") || null;
        if (buy) {
          const [ok] = await tx`select 1 from v_item_pack where item_id = ${id} and uom_id = ${buy}`;
          if (!ok) throw new Error("Bought in has to be one of this product's packs.");
        }
        await tx`update item set purchase_uom_id = ${buy} where id = ${id} and company_id = ${co}`;
      }

      /* The variants follow their model: its unit, its pack sizes and the
         unit it is bought in. A variant keeps its own pack barcodes (a box of
         red smalls is not a box of blue larges); a pack the model no longer
         has goes from every variant. */
      if (variantIds.length) {
        await tx`update item set base_uom_id = ${uomId} where id = any(${variantIds})`;
        if (rawPacks) {
          const keep = packs.map((p) => p.uomId);
          await tx`delete from item_uom where item_id = any(${variantIds}) and not (uom_id = any(${keep}))`;
          for (const p of packs) {
            await tx`
              insert into item_uom (company_id, item_id, uom_id, factor)
              select ${co}, v, ${p.uomId}, ${p.factor} from unnest(${variantIds}::uuid[]) v
              on conflict (item_id, uom_id) do update set factor = excluded.factor`;
          }
        }
        if (fd.has("purchase_uom_id")) {
          await tx`update item set purchase_uom_id = ${str(fd, "purchase_uom_id") || null} where id = any(${variantIds})`;
        }
      }

      // Left alone unless the picker said otherwise. A form submitted with
      // the field untouched carries neither key, and the photo stays put.
      if (photo) {
        // The picture being replaced, read before it is overwritten so the
        // object it points at can be removed afterwards. Collected rather
        // than deleted here: a bucket is not part of this transaction, and
        // deleting inside one that then rolls back would take away the
        // picture of an item that still claims to have it.
        const [old] = await tx`
          select photo_key from item where id = ${id} and company_id = ${co}`;
        if (old?.photo_key) replaced = old.photo_key as string;
      }

      if (photo && "set" in photo) {
        await tx`
          update item
             set photo_key = ${photo.set.key}, photo_mime = ${"image/webp"},
                 photo_updated_at = now()
           where id = ${id} and company_id = ${co}`;
        // A model's photo, with "Also replace the colours' own photos": every variant shows it.
        if (fd.get("photo_replace_all") && variantIds.length) {
          await tx`update item set photo_key = null, photo = null, photo_mime = null, photo_updated_at = null where id = any(${variantIds})`;
        }
      } else if (photo) {
        await tx`
          update item
             set photo_key = null, photo = null, photo_mime = null,
                 photo_updated_at = null
           where id = ${id} and company_id = ${co}`;
      }
    });

    // After the commit, and best effort. An object that outlives its row is
    // unreachable and costs almost nothing; a failed delete that undid the
    // save would cost the edit.
    if (replaced) await deleteObject("public", replaced);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items");
  revalidatePath("/items/categories");
  revalidatePath("/items/stock");
  if (fd.get("no_redirect")) return { ok: true };
  // The item editor sends itself back to itself; the catalogue goes to the list.
  const back = str(fd, "return_to");
  redirectWithToast(/^\/items\/[0-9a-f-]{36}\/edit$/.test(back) ? back : "/products", toastMsg);
}

/** Deactivates an item without touching any document or stock history against it. */
export async function deactivateItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseItem") };

    await sql`update item set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast("/products", await m("itemDeactivated"));
}

/** Puts back what deactivateItem retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseItem") };

    await sql`update item set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast("/products", await m("itemReactivated"));
}

/** Hard delete only succeeds for an item nothing has ever touched. Deactivating is the way to retire one. */
export async function deleteItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseItem") };

    await sql`delete from item where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: await m("itemInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast("/products", await m("itemDeleted"));
}

// ------------------------------------------------------------- brands --

// --------------------------------------------------- credit / debit notes --

async function postNote(
  kind: "CREDIT_NOTE" | "DEBIT_NOTE", fd: FormData,
): Promise<ActionResult> {
  const isCredit = kind === "CREDIT_NOTE";
  let docId: string;
  try {
    const co = await companyId();
    const sourceDocumentId = str(fd, "source_document_id");
    const partnerId = str(fd, "partner_id");
    const amount = num(fd, "amount");
    const reason = str(fd, "reason");
    const docDate = str(fd, "doc_date");

    if (!sourceDocumentId) {
      return { error: isCredit ? "Choose the invoice to credit" : "Choose the bill to debit" };
    }
    if (!(amount > 0)) return { error: "Enter how much to take off" };
    if (!reason.trim()) return { error: "Say why — the note is read by people who were not here" };
    if (!str(fd, "category")) return { error: "Say which kind of correction this is" };

    const input = {
      companyId: co,
      partnerId,
      docDate,
      sourceDocumentId,
      amount,
      taxCodeId: str(fd, "tax_code_id") || null,
      category: (str(fd, "category") || "OTHER") as never,
      reason,
      reference: str(fd, "reference") || null,
    };

    const result = await postOnce(co, attemptKey(fd), (tx) =>
      isCredit ? postCreditNote(input, tx) : postDebitNote(input, tx));

    revalidatePath("/documents");
    revalidatePath(`/documents/${sourceDocumentId}`);
    docId = (result as { id: string }).id;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  // Outside the try, as every posting action here does: redirect() throws to
  // do its work, and catching it would turn a success into an error message.
  redirectWithToast(`/documents/${docId}`, `${isCredit ? "Credit" : "Debit"} note posted`);
}

/**
 * What a debit note would post, before it is posted: the note is posted for
 * real inside a transaction that is always rolled back, so the allocation
 * shown is the engine's own (stock held, cost of sales, price variance) and
 * cannot drift from what Post does. Nothing is kept, numbers included.
 */
export async function previewDebitNote(input: {
  sourceDocumentId: string; partnerId: string; docDate: string; amount: number;
  taxCodeId: string | null; category: string; reason: string;
}): Promise<{ lines: { code: string; name: string; amount: number }[] } | { error: string }> {
  await requirePermission("purchase.post");
  const co = await companyId();
  const done = new Error("preview");
  let lines: { code: string; name: string; amount: number }[] = [];
  try {
    await sql.begin(async (tx) => {
      const r = await postDebitNote({
        companyId: co, partnerId: input.partnerId, docDate: input.docDate,
        sourceDocumentId: input.sourceDocumentId, amount: Number(input.amount),
        taxCodeId: input.taxCodeId || null, category: input.category as never,
        reason: input.reason?.trim() || "Preview",
      }, tx);
      lines = (await tx`
        select a.code, a.name, sum(jl.base_amount)::float as amount
          from journal_line jl
          join journal_entry je on je.id = jl.journal_entry_id
          join account a on a.id = jl.account_id
         where je.source_id = ${(r as { id: string }).id}
         group by a.code, a.name order by sum(jl.base_amount) desc, a.code`) as never;
      throw done;
    });
  } catch (e) {
    if (e !== done) return { error: e instanceof Error ? e.message : String(e) };
  }
  return { lines };
}

/** The customer owes less, and no goods came back. */
export async function createCreditNote(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("sales.return");
  return postNote("CREDIT_NOTE", fd);
}

/** We owe the supplier less, and no goods went back. */
export async function createDebitNote(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  return postNote("DEBIT_NOTE", fd);
}

// ------------------------------------------------------------- tax codes --
//
// A rate and the two accounts it posts to. The accounts are not editable
// here on purpose: they come from the OUTPUT_TAX and INPUT_TAX roles, so
// every code posts to the same pair and a company that re-charts cannot end
// up with one code pointing at a deleted account.

export async function createTaxCode(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const name = str(fd, "name");
    const rate = num(fd, "rate");

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (rate < 0 || rate > 100) return { error: "A rate is a percentage between 0 and 100" };

    const dup = await sql`select 1 from tax_code where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    // A zero-rate code needs no accounts: nothing posts. A charging one does,
    // and both sides come from the roles rather than being chosen per code.
    //
    // The rate is a dated row from the start. Its first one runs from the
    // day given, or from before any document this company holds when none is
    // — a code whose rate began yesterday cannot tax last month's invoice.
    const from = str(fd, "valid_from") || "1900-01-01";
    const [created] = await sql`
      insert into tax_code (company_id, code, name, output_account_id, input_account_id)
      values (${co}, ${code}, ${name},
        case when ${rate} > 0 then (select account_id from system_account
          where company_id = ${co} and role = 'OUTPUT_TAX') end,
        case when ${rate} > 0 then (select account_id from system_account
          where company_id = ${co} and role = 'INPUT_TAX') end)
      returning id`;
    await sql`
      insert into tax_rate (company_id, tax_code_id, rate, valid_from)
      values (${co}, ${created.id}, ${rate}, ${from}::date)`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/tax-codes");
  redirectWithToast("/settings/tax-codes", "Tax code added");
}

export async function updateTaxCode(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");

    if (!id) return { error: "Choose a tax code" };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    /* The rate is not editable here — it is a dated series, changed by
       adding the next one. What this edits is the code's name, its code and
       whether it can still be chosen. */
    const dup = await sql`
      select 1 from tax_code where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      update tax_code set
        code = ${code}, name = ${name},
        is_active = ${fd.get("is_active") === "on"}
      where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/tax-codes");
  redirectWithToast("/settings/tax-codes", "Tax code updated");
}

/**
 * The next rate this code will charge, from the day it starts.
 *
 * Not an edit of the last one. A rate that changed in September is two
 * facts — 5% until then, 6% after — and an invoice raised in March is still
 * a 5% invoice. Backdating is allowed because notifications arrive after
 * the date they take effect; what it cannot do is change a document already
 * posted, since the tax on those lines was written when they posted.
 */
export async function addTaxRate(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "tax_code_id");
    const rate = num(fd, "rate");
    const from = str(fd, "valid_from");

    if (!id) return { error: "Choose a tax code" };
    if (!from) return { error: "Say which date the new rate starts from" };
    if (rate < 0 || rate > 100) return { error: "A rate is a percentage between 0 and 100" };

    const [code] = await sql`
      select id, code from tax_code where id = ${id} and company_id = ${co}`;
    if (!code) return { error: "That tax code does not belong to this company" };

    const dup = await sql`
      select rate from tax_rate where tax_code_id = ${id} and valid_from = ${from}::date`;
    if (dup.length) {
      return { error: `${code.code} already has a rate starting ${from} — `
        + `${Number(dup[0].rate)}%. Two rates cannot start the same day.` };
    }

    await sql`
      insert into tax_rate (company_id, tax_code_id, rate, valid_from)
      values (${co}, ${id}, ${rate}, ${from}::date)`;

    // A code that charges now needs the accounts for it, even if its first
    // rate was zero.
    if (rate > 0) {
      await sql`
        update tax_code set
          output_account_id = coalesce(output_account_id, (select account_id from system_account
            where company_id = ${co} and role = 'OUTPUT_TAX')),
          input_account_id = coalesce(input_account_id, (select account_id from system_account
            where company_id = ${co} and role = 'INPUT_TAX'))
        where id = ${id}`;
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/tax-codes");
  redirectWithToast("/settings/tax-codes", "Rate change scheduled");
}

// ----------------------------------------------------------- price list --
//
// A price belongs to a level, a unit and a date. Changing what something
// sells for is adding the next price from the day it applies, never
// overwriting the last one: an invoice raised in March was raised at March's
// price, and the line already stores what was charged, so the list is free
// to move on without dragging history with it.

export async function setItemPrice(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("items.manage");
  try {
    const co = await companyId();
    const itemId = str(fd, "item_id");
    let levelId = str(fd, "price_level_id");
    const branchId = str(fd, "branch_id");
    const uomId = str(fd, "uom_id");
    // Left empty at a branch: no price of its own from that day, so it sells at the one behind it (0306).
    const price = str(fd, "price") === "" ? null : num(fd, "price");
    const from = str(fd, "valid_from") || todayLocal();

    if (!itemId) return { error: await m("chooseItem") };
    if (!levelId) return { error: await m("choosePriceLevel") };
    if (branchId ? !pricesBranch(user, branchId) : await notMyPriceLists(user, [levelId])) return { error: await m("priceListNotYours") };
    if (!uomId) return { error: await m("choosePriceUnit") };
    if (price === null ? !branchId : !(price >= 0)) return { error: await m("priceNegative") };

    const [item] = await sql`
      select id, code, parent_item_id from item where id = ${itemId} and company_id = ${co}`;
    if (!item) return { error: await m("itemNotOurs") };

    if (branchId) {
      const used = await usedAt(co, levelId, branchId);
      if (!used) return { error: await m("priceLevelNotHere") };
      const own = price === null ? await branchLevel(sql, co, branchId, used) : await makeBranchLevel(sql, co, branchId, used);
      if (!own) return { ok: true };
      levelId = own;
    }

    /* One variant, or every variant of its model that is sold in this unit
       (Red S, Red M, Blue L… all at 12,000 a box): one dated price each. */
    const ids = fd.get("all_variants") && item.parent_item_id
      ? (await sql`select i.id from item i where i.parent_item_id = ${item.parent_item_id} and i.company_id = ${co} and i.is_active
                     and (i.base_uom_id = ${uomId} or exists (select 1 from item_uom iu where iu.item_id = i.id and iu.uom_id = ${uomId}))`)
          .map((r) => r.id as string)
      : [itemId];

    /* One price per item, level, unit and day. Asked for twice on the same
       day, the later answer wins — which is what somebody correcting a typo
       means, and a second row for the same morning would leave the two
       arguing. */
    await sql`
      insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from, note)
      select ${co}, v, ${levelId}, ${uomId}, 'MMK', ${price}, ${from}::date, ${str(fd, "note") || null} from unnest(${ids}::uuid[]) v
       where ${price}::numeric is not null or exists (select 1 from item_price ip where ip.item_id = v and ip.price_level_id = ${levelId} and ip.uom_id = ${uomId})
      on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from)
      do update set price = excluded.price, note = excluded.note`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/prices");
  revalidatePath("/sales/new");
  if (fd.get("stay")) return { ok: true };
  redirectWithToast("/items/prices", await m("priceSet"));
}

/** The company level behind a level id, when this branch uses it; null otherwise, and for another branch's own prices. */
async function usedAt(co: string, levelId: string, branchId: string): Promise<string | null> {
  if (!isUuid(levelId) || !isUuid(branchId)) return null;
  const [l] = await sql`
    select b.id from price_level p join price_level b on b.id = coalesce(p.of_level_id, p.id)
     where p.id = ${levelId} and p.company_id = ${co} and (p.branch_id is null or p.branch_id = ${branchId})
       and (not ${branchId}::uuid = any(b.not_at) or b.id = fn_sale_price_level(${co}))`;
  return (l?.id as string) ?? null;
}

/** Back to "no price": every price this item had at this level goes, so the cell reads Set again. */
export async function clearItemPrice(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("items.manage");
  try {
    const co = await companyId();
    const itemId = str(fd, "item_id"), levelId = str(fd, "price_level_id");
    if (!itemId) return { error: await m("chooseItem") };
    if (!levelId) return { error: await m("choosePriceLevel") };
    if (await notMyPriceLists(user, [levelId])) return { error: await m("priceListNotYours") };
    // No price from today; every price before stays in the history (0237).
    await priceFromToday(sql, co, itemId, levelId, str(fd, "uom_id") || null, null);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/prices");
  revalidatePath("/sales/new");
  if (fd.get("stay")) return { ok: true };
  redirectWithToast("/items/prices", "Price removed");
}

/**
 * Change prices (2026-11-28): many prices up or down at once — by an amount
 * or a percentage, at the chosen levels and units, for the chosen products —
 * each as a new dated price with the note given, so the history keeps what
 * it was. The amount goes onto each unit's own price as it is: a pack raised
 * 10,000 leaves its pieces alone; they change only when their unit is chosen
 * too. Only prices already set change (a blank stays blank), the figure being
 * the one in force on the effective date. Nothing is written if any price
 * would fall to zero or below.
 */
export async function changePrices(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("items.manage");
  let changed = 0;
  try {
    const co = await companyId();
    const itemIds = fd.getAll("item_id").map(String).filter(Boolean);
    const levelIds = fd.getAll("price_level_id").map(String).filter(Boolean);
    const uomIds = fd.getAll("uom_id").map(String).filter(Boolean);
    const up = str(fd, "direction") !== "down";
    const percent = str(fd, "by") === "percent";
    const value = num(fd, "value");
    const round = [0, 100, 500, 1000, 10000].includes(num(fd, "round")) ? num(fd, "round") : 0;
    const from = str(fd, "valid_from") || todayLocal();
    const note = str(fd, "note").slice(0, 200) || null;

    if (!itemIds.length) return { error: "Choose the products to change." };
    if (!levelIds.length) return { error: "Choose at least one price level." };
    if (await notMyPriceLists(user, levelIds)) return { error: await m("priceListNotYours") };
    if (!uomIds.length) return { error: "Choose at least one unit." };
    if (!(value > 0)) return { error: percent ? "Enter a percentage above 0." : "Enter an amount above 0." };
    if (percent && !up && value >= 100) return { error: "A decrease must be less than 100%." };

    const delta = up ? value : -value;
    changed = await sql.begin(async (tx) => {
      const rows = await tx`
        with base as (
          select distinct on (ip.item_id, ip.price_level_id, ip.uom_id)
                 ip.item_id, ip.price_level_id, ip.uom_id, ip.price
            from item_price ip
            join item i on i.id = ip.item_id and i.company_id = ${co}
            join price_level pl on pl.id = ip.price_level_id and pl.company_id = ${co}
           where ip.company_id = ${co} and ip.currency = 'MMK' and ip.valid_from <= ${from}::date
             and ip.item_id = any(${itemIds}::uuid[]) and ip.price_level_id = any(${levelIds}::uuid[]) and ip.uom_id = any(${uomIds}::uuid[])
           order by ip.item_id, ip.price_level_id, ip.uom_id, ip.valid_from desc
        ), nxt as (
          select *, (case when ${round}::numeric > 0 then round(x / ${round}::numeric) * ${round}::numeric else round(x) end) as next
            from (select *, case when ${percent} then price * (1 + ${delta}::numeric / 100) else price + ${delta}::numeric end as x
                    from base where price is not null) b
        )
        select item_id, price_level_id, uom_id, price, next from nxt where next <> price`;
      if (rows.some((r) => Number(r.next) <= 0)) throw new Error("Some prices would fall to zero or below. Lower the amount, or leave those products out.");
      if (!rows.length) return 0;
      await tx`
        insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from, note)
        select ${co}, r.item_id, r.price_level_id, r.uom_id, 'MMK', r.next, ${from}::date, ${note}
          from jsonb_to_recordset(${tx.json(rows.map((r) => ({ item_id: r.item_id, price_level_id: r.price_level_id, uom_id: r.uom_id, next: Number(r.next) })))})
               as r(item_id uuid, price_level_id uuid, uom_id uuid, next numeric)
        on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from)
        do update set price = excluded.price, note = excluded.note`;
      return rows.length;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/prices");
  revalidatePath("/sales/new");
  return changed ? { ok: true } : { error: "No price changed: none is set at these levels and units for these products." };
}

export async function createBrand(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const me = await requirePermission("items.manage");
  // The shop sells Apple. Another brand is the owner's decision, made twice.
  if (!can(me, "brands.manage")) return { error: await m("ownerOnlyBrand") };
  if (fd.get("confirm_other_brand") !== "yes") return { error: await m("confirmOtherBrand") };
  const toastMsg = await m("brandAdded");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();

    const name = str(fd, "name");

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`select 1 from brand where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      insert into brand (company_id, code, name, name_my)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/brands");
  revalidatePath("/items/new");
  redirectWithToast("/items/brands", toastMsg);
}

export async function updateBrand(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const toastMsg = await m("brandUpdated");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");

    if (!id) return { error: await m("chooseBrand") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`
      select 1 from brand where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      update brand set
        code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
        is_active = ${fd.get("is_active") === "on"}
      where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/brands");
  redirectWithToast("/items/brands", toastMsg);
}

/** Deactivates a brand without touching any item that already uses it. */
export async function deactivateBrand(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseBrand") };

    await sql`update brand set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/brands");
  redirectWithToast("/items/brands", await m("brandDeactivated"));
}

/** Puts back what deactivateBrand retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateBrand(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseBrand") };

    await sql`update brand set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/brands");
  redirectWithToast("/items/brands", await m("brandReactivated"));
}

/** Hard delete only succeeds for a brand no item has ever used. Deactivating is the way to retire one. */
export async function deleteBrand(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseBrand") };

    await sql`delete from brand where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: await m("brandInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/brands");
  redirectWithToast("/items/brands", await m("brandDeleted"));
}

export type NewBrandInput = { name: string; nameMy?: string; confirmed?: boolean };
export type PickerBrand = { id: string; code: string; name: string };

/** Quick-add from inside the item form, same shape as createItemInline. */
export async function createBrandInline(
  input: NewBrandInput
): Promise<{ ok: true; brand: PickerBrand } | { ok: false; error: string }> {
  const me = await requirePermission("items.manage");
  if (!can(me, "brands.manage")) return { ok: false, error: await m("ownerOnlyBrand") };
  if (!input.confirmed) return { ok: false, error: await m("confirmOtherBrand") };
  try {
    const co = await companyId();

    const name = input.name.trim();
    if (!name) return { ok: false, error: await m("nameRequired") };

    // Auto-code from the name — BRAKE PADS -> BRAKEPADS, deduped with a
    // numeric suffix if that code is already taken.
    const base = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "BRAND";
    let code = base;
    let n = 1;
    while ((await sql`select 1 from brand where company_id = ${co} and code = ${code}`).length) {
      code = `${base}${++n}`;
    }

    const [brand] = await sql`
      insert into brand (company_id, code, name, name_my)
      values (${co}, ${code}, ${name}, ${input.nameMy?.trim() || null})
      returning id, code, name`;

    revalidatePath("/items/brands");
    return { ok: true, brand: { id: brand.id, code: brand.code, name: brand.name } };
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, error: await m("brandCodeTaken") };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// --------------------------------------------------------------- units --

/**
 * Units of measure — Piece, Box, Carton, Kilogram.
 *
 * Small, but not cosmetic: a unit is what every quantity of an item is
 * counted in, so changing one after stock exists changes what the numbers
 * mean without changing the numbers. That is why an item's base unit is set
 * once when the item is created and the sheet importer refuses to guess
 * "Btl" into "Bottle" — and why a unit in use is retired rather than deleted.
 */
/**
 * A unit's rules from the form (0214), when the form carried them: what it
 * equals in a reference unit, and whole numbers only. One level of reference:
 * the reference has none of its own, and a unit others refer to takes none.
 */
/** Packs and unit relations wait for the provider's switch (lib/features.ts). */
const PACKS_OFF = "Packs and unit conversion are not set up for this shop. Ask your provider.";
async function packsAllowed(co: string) {
  const [c] = await sql`select retail_mode, features from company where id = ${co}`;
  return unitPacksOn(c);
}

async function unitRules(fd: FormData, co: string, id: string | null) {
  if (!fd.has("unit_rules")) return null;
  const refId = str(fd, "ref_uom_id") || null;
  if (refId && !(await packsAllowed(co))) throw new Error(PACKS_OFF);
  const qty = refId ? Number(str(fd, "ref_qty")) : null;
  if (refId) {
    if (!(qty! > 0)) throw new Error("Say how much of the reference unit one of this unit is, e.g. 0.3048.");
    if (refId === id) throw new Error("A unit cannot be its own reference.");
    const [ref] = await sql`select ref_uom_id from uom where id = ${refId} and company_id = ${co}`;
    if (!ref) throw new Error("Choose the reference unit again.");
    if (ref.ref_uom_id) throw new Error("The reference has to be a base measure (M, L, KG), not one defined from another.");
    if (id) {
      const [used] = await sql`select code from uom where ref_uom_id = ${id} limit 1`;
      if (used) throw new Error(`${used.code} is defined from this unit, so this one stays a reference.`);
    }
  }
  return { refId, qty, whole: fd.get("whole_numbers") === "on" };
}

export async function createUnit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const name = str(fd, "name");

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`select 1 from uom where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    const rules = await unitRules(fd, co, null);
    await sql`
      insert into uom (company_id, code, name, name_my, ref_uom_id, ref_qty, whole_numbers)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null},
              ${rules?.refId ?? null}, ${rules?.qty ?? null}, ${rules?.whole ?? false})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/units");
  revalidatePath("/items/new");
  redirectWithToast("/items/units", await m("unitAdded"));
}

export async function updateUnit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");

    if (!id) return { error: await m("chooseUnit") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`
      select 1 from uom where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      update uom set
        code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
        is_active = ${fd.get("is_active") === "on"}
      where id = ${id} and company_id = ${co}`;
    const rules = await unitRules(fd, co, id);
    if (rules) {
      await sql`update uom set ref_uom_id = ${rules.refId}, ref_qty = ${rules.qty}, whole_numbers = ${rules.whole}
                 where id = ${id} and company_id = ${co}`;
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/units");
  redirectWithToast("/items/units", await m("unitUpdated"));
}

/** Which branches take phones in, and the warehouse each one's parts come from (0305). None ticked: every branch, from its own shelf. */
export async function setRepairPlaces(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("settings.manage");
  try {
    const places = await outPlaces(user), at: Record<string, string | null> = {};
    for (const b of fd.getAll("at").map(String)) {
      const from = str(fd, `from:${b}`) || null;
      if (!places.some((p) => p.branchId === b) || (from && !places.some((p) => p.id === from && p.branchId !== b))) return { error: "Could not read this. Reload the page and try again." };
      at[b] = from;
    }
    await sql`update company set features = coalesce(features, '{}'::jsonb) || jsonb_build_object('repairs_at', ${sql.json(at)}::jsonb) where id = ${user.companyId}`;
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save." };
  }
}

/**
 * The usual measures in one click (0214): length from M, volume from L,
 * weight from KG, and pieces whole. A code the shop already has is left as
 * it is, apart from gaining its reference if it had none.
 */
export async function addStandardUnits(_prev: unknown, _fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const STD: [string, string, string | null, number | null, boolean][] = [
    ["M", "Metre", null, null, false], ["CM", "Centimetre", "M", 0.01, false], ["MM", "Millimetre", "M", 0.001, false],
    ["IN", "Inch", "M", 0.0254, false], ["FT", "Foot", "M", 0.3048, false], ["YD", "Yard", "M", 0.9144, false],
    ["L", "Litre", null, null, false], ["ML", "Millilitre", "L", 0.001, false], ["GAL", "Gallon (US)", "L", 3.785412, false],
    ["KG", "Kilogram", null, null, false], ["G", "Gram", "KG", 0.001, false], ["LB", "Pound", "KG", 0.453592, false],
    ["PCS", "Piece", null, null, true], ["SET", "Set", null, null, true], ["PAIR", "Pair", null, null, true],
  ];
  // Myanmar first on screen (lib/uom-labels.ts): the name the counter says.
  const MY: Record<string, string> = {
    M: "မီတာ", CM: "စင်တီမီတာ", MM: "မီလီမီတာ", IN: "လက်မ", FT: "ပေ", YD: "ကိုက်",
    L: "လီတာ", ML: "မီလီလီတာ", GAL: "ဂါလံ", KG: "ကီလိုဂရမ်", G: "ဂရမ်", LB: "ပေါင်",
    PCS: "ခု", SET: "စုံ", PAIR: "ရံ",
  };
  let added = 0;
  try {
    const co = await companyId();
    await sql.begin(async (tx) => {
      for (const [code, name, ref, qty, whole] of STD) {
        const [have] = await tx`select id, ref_uom_id from uom where company_id = ${co} and code = ${code}`;
        if (have) await tx`update uom set name_my = coalesce(name_my, ${MY[code]}) where id = ${have.id}`;
        const [r] = ref ? await tx`select id, ref_uom_id from uom where company_id = ${co} and code = ${ref}` : [];
        const refId = r && !r.ref_uom_id ? r.id : null;
        if (!have) {
          await tx`insert into uom (company_id, code, name, name_my, ref_uom_id, ref_qty, whole_numbers)
                   values (${co}, ${code}, ${name}, ${MY[code]}, ${refId}, ${refId ? qty : null}, ${whole})`;
          added++;
          continue;
        } else if (whole) {
          await tx`update uom set whole_numbers = true where id = ${have.id}`;
        } else if (refId && !have.ref_uom_id
                   && !(await tx`select 1 from uom where ref_uom_id = ${have.id} limit 1`).length) {
          await tx`update uom set ref_uom_id = ${refId}, ref_qty = ${qty} where id = ${have.id}`;
        }
      }
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/units");
  redirectWithToast("/items/units", added ? `${added} standard units added` : "Standard units already in place");
}

/**
 * Retires a unit without touching a single item that already counts in it.
 *
 * Deactivating takes it off the pickers and out of what an import will
 * accept; everything historic keeps reading exactly as it did, which is the
 * whole reason this is not a delete.
 */
export async function deactivateUnit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseUnit") };

    await sql`update uom set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/units");
  redirectWithToast("/items/units", await m("unitDeactivated"));
}

/** Puts back what deactivateUnit retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateUnit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseUnit") };

    await sql`update uom set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/units");
  redirectWithToast("/items/units", await m("unitReactivated"));
}

/** Hard delete only succeeds for a unit nothing has ever been counted in.
 *  Deactivating is the way to retire one that has. */
export async function deleteUnit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseUnit") };

    await sql`delete from uom where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return {
        error: "This unit is in use by an item, a price or a document line — " +
               "deactivate it instead of deleting",
      };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/units");
  redirectWithToast("/items/units", await m("unitDeleted"));
}

// ------------------------------------------------- inline item creation --

export type NewItemInput = {
  name: string;
  nameMy?: string;
  groupId: string;
  serial?: string;
  uomId: string;
  price?: number;
  isStocked: boolean;
};

export type PickerItem = {
  id: string; code: string; name: string; is_stocked: boolean;
  item_group_id: string; on_hand: string; sale_price: string; next_cost: string;
  uom_code: string;
  base_uom_id?: string;
  /** The packs this item is bought and sold in. Empty for an item handled
   *  only in its own unit, which is most of a catalogue. */
  packs?: { uomId: string; code: string; factor: string | number; price?: string | number | null; barcode?: string | null; whole?: boolean }[];
  /** The unit purchase lines start in (0214); null for the stock unit. */
  purchase_uom_id?: string | null;
  /** The stock unit takes whole numbers only (0214). */
  whole?: boolean;
  /** Whether goods of this item arrive in identifiable lots, and whether
   *  those lots have a shelf life. A receipt form asks for what these say. */
  tracks_batch?: boolean; tracks_expiry?: boolean;
  /** Each unit is named by IMEI / serial: the form asks for one per unit. */
  tracks_serial?: boolean;
  /** IMEI, SERIAL, OPTIONAL (each receipt says) or NONE: how each unit is named on a receipt. */
  identity?: "IMEI" | "SERIAL" | "OPTIONAL" | "NONE";
  /** Which size, which colour — `[{a: "Colour", o: "Red"}]`. Null for an
   *  ordinary item, which is most of a catalogue. Typed loosely because it
   *  arrives as json; asVariant() in variant-tags is what checks it. */
  variant?: unknown;
  /** What a scanner reads off the packet. */
  barcode?: string | null;
  /** Its other barcodes: a second supplier's, new packaging (0272). */
  barcodes?: string[] | null;
  /** Part numbers (OEM, equivalents, supplier codes), with `norm` the number without spaces or dashes. */
  parts?: { no: string; kind: string; norm: string }[] | null;
  /** The product a variant belongs to — "iPhone 18 Pro Max". Null for an item with no variants. */
  model?: string | null;
  /** Its picture, or its product's. */
  photo?: string | null;
  /** Its brand, or its product's — null while the shop carries only one. */
  brand?: string | null;
};

/**
 * Creates an item from inside a voucher and hands it straight back, so the
 * line it was needed for can select it without leaving the page. Returns a
 * result rather than redirecting — the caller is mid-entry.
 */
export async function createItemInline(
  input: NewItemInput
): Promise<{ ok: true; item: PickerItem } | { ok: false; error: string }> {
  await requirePermission("items.manage");
  let fullCode: string | null = null;

  try {
    const co = await companyId();

    const name = input.name.trim();
    if (!name) return { ok: false, error: await m("nameRequired") };
    if (!input.groupId) return { ok: false, error: await m("chooseCategory") };
    if (!input.uomId) return { ok: false, error: await m("chooseUnit") };
    // Read here rather than returned from the insert, because the picker
    // quotes quantities in it and only has the code to show.
    const [uomRow] = await sql`select code from uom where id = ${input.uomId}`;
    const uomCode: string | null = uomRow?.code ?? null;

    const [grp] = await sql`
      select code from item_group where id = ${input.groupId} and company_id = ${co}`;
    if (!grp) return { ok: false, error: await m("categoryGone") };

    // Auto-number within the category unless the user typed a serial. Only
    // numeric serials count toward the next value; a hand-typed "A1" is left
    // alone rather than breaking the sequence.
    let serial = (input.serial ?? "").trim().toUpperCase();
    if (!serial) {
      const [next] = await sql`
        select coalesce(max(serial::int), 0) + 1 as n
          from item
         where company_id = ${co} and item_group_id = ${input.groupId}
           and serial ~ '^[0-9]+$'`;
      serial = String(next.n).padStart(3, "0");
    }

    fullCode = composeItemCode(grp.code, serial);
    const dup = await sql`
      select name from item where company_id = ${co} and code = ${fullCode}`;
    if (dup.length) {
      return { ok: false, error: await m("codeUsedBy", { code: String(fullCode), name: dup[0].name }) };
    }

    const created = await sql.begin(async (tx) => {
      const [item] = await tx`
        insert into item
          (company_id, item_group_id, serial, code, name, name_my, base_uom_id, is_stocked)
        values
          (${co}, ${input.groupId}, ${serial}, ${fullCode}, ${name},
           ${input.nameMy?.trim() || null}, ${input.uomId}, ${input.isStocked})
        returning id, code, name, is_stocked, item_group_id, base_uom_id`;

      if (input.price && input.price > 0) {
        const [level] = await tx`
          select id from price_level where company_id = ${co}
           -- A retail shop's sale price is its retail price: the POS reads that level.
           order by (code = 'RETAIL' and (select retail_mode from company where id = ${co})) desc, sort_order, code limit 1`;
        if (level) {
          await tx`
            insert into item_price
              (company_id, item_id, price_level_id, uom_id, currency, price)
            values (${co}, ${item.id}, ${level.id}, ${input.uomId}, 'MMK', ${input.price})`;
        }
      }
      return item;
    });

    // The row is already committed. Cache revalidation is a hint, and letting
    // it throw here would report failure for an item that exists — the user
    // would retry and hit "code already used" for their own creation.
    try {
      revalidatePath("/items");
      revalidatePath("/items/categories");
    } catch {
      // Outside a request context (scripts, tests). Nothing to revalidate.
    }

    return {
      ok: true,
      item: {
        id: created.id,
        code: created.code,
        name: created.name,
        is_stocked: created.is_stocked,
        item_group_id: created.item_group_id,
        on_hand: "0",
        sale_price: String(input.price ?? 0),
        next_cost: "0",
        // The unit it was just created in — the picker needs it to quote a
        // quantity back, and this item is not in the list that was loaded
        // with the page.
        uom_code: uomCode ?? "",
      },
    };
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, error: await m("codeUsed", { code: String(fullCode) }) };
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// --------------------------------------------------------------- invoices --

/** A pack's own selling price, or null for "piece price times the size". */
function packPrice(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!(n >= 0)) throw new Error("A pack price cannot be negative");
  return n;
}

function parseLines(fd: FormData): InvoiceLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the invoice lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the invoice lines");

  const lines = parsed
    .map((l: any) => ({
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      // The unit the quantity and price are in. Dropped here, a line typed
      // in boxes posted as that many pieces.
      uomId: l.uomId ? String(l.uomId) : null,
      unitPrice: Number(l.unitPrice),
      discountPct: Number(l.discountPct) || 0,
      // Which commercial tax this line carries. A blank means the form did
      // not ask, and the engine falls back to the company's zero-rate code —
      // which is what every document posted before tax existed carries.
      taxCodeId: l.taxCodeId || null,
      focReasonId: l.focReasonId || null,
      // A free line under a buy-and-get offer (0271): the engine checks it was earned.
      promotionId: l.focReasonId && isUuid(String(l.promotionId ?? "")) ? String(l.promotionId) : null,
      sourceLineId: l.sourceLineId || null,
      // The lot, where a bill receives the goods itself. Meaningless on the
      // sales side and on a bill that receives nothing, and the engine
      // ignores it there; dropping it here instead is what stopped a
      // batch-tracked item being buyable through the purchase voucher.
      batchNo: l.batchNo || null,
      expiryDate: l.expiryDate || null,
      // Which pool the goods came out of, and whose. A parser that drops
      // these turns a deliberate choice on the form into owned stock leaving
      // the building — silently, because the entry still balances.
      source: l.source === "CONSIGNMENT" ? "CONSIGNMENT" as const : "OWNED" as const,
      consignorId: l.consignorId || null,
      // The handsets on this line. Dropped here, a phone could never be sold
      // or received through a form at all — the engine requires them.
      ...serialFields(l),
      ...batchFields(l),
      // A purchase bill's goods that arrived bad (0224): the engine checks the count and the words.
      ...(l.faulty ? { faulty: {
        qty: Number(l.faulty.qty) || 0, reason: String(l.faulty.reason ?? ""),
        serials: Array.isArray(l.faulty.serials) ? l.faulty.serials.map(String) : [],
        outcome: l.faulty.outcome === "REPLACE" ? "REPLACE" as const : "CREDIT" as const,
      } } : {}),
      warrantyMonths: l.warrantyMonths === undefined || l.warrantyMonths === "" || l.warrantyMonths === null
        ? null : Number(l.warrantyMonths),
      discountAmount: l.discountAmount === undefined || l.discountAmount === "" || l.discountAmount === null
        ? null : Number(l.discountAmount),
    }))
    .filter((l) => l.itemId && l.qty > 0);

  // Blank rows are dropped above; a negative price is a mistake, not a
  // blank, so it is named rather than passed down to the posting engine.
  const bad = lines.findIndex((l) => l.unitPrice !== undefined && Number(l.unitPrice) < 0);
  if (bad >= 0) throw new Error(`Line ${bad + 1}: price cannot be negative`);
  return lines;
}

/** A courier's COD fee default (0234), or null when the form did not ask. */
function feeMode(fd: FormData): "DEDUCTED" | "BILLED" | null {
  const v = fd.get("cod_fee_mode");
  return v === "BILLED" ? "BILLED" : v === "DEDUCTED" ? "DEDUCTED" : null;
}

/**
 * A balance left owing needs a due date: v_open_item reads a null one as
 * CURRENT for ever, so it could never turn overdue. Checked after posting,
 * against the engine's total (discounts, offers, member tier, voucher, tax),
 * not the list prices — a discounted Cash invoice was refused for a "balance".
 */
async function needsDueDate(tx: any, invoiceId: string, dueDate: string | null) {
  if (dueDate) return;
  const [o] = await tx`
    select d.gross_total::float - coalesce((select sum(base_amount) from payment_allocation where invoice_id = d.id), 0)::float as owing
      from document d where d.id = ${invoiceId}`;
  if (Number(o?.owing ?? 0) > 0.004) throw new Error("This invoice leaves a balance owing — add a due date");
}

/** Whether this customer is sold everything at purchase price (0295). */
async function buysAtCost(co: string, partnerId: string | null): Promise<boolean> {
  if (!partnerId || !isUuid(partnerId)) return false;
  const [p] = await sql`select at_cost from business_partner where id = ${partnerId} and company_id = ${co}`;
  return !!p?.at_cost;
}

/**
 * What each line costs, for the sales form of a customer sold at purchase
 * price (0295). Answered only for such a customer: for anyone else it would
 * show the cost to a seller who may not see it.
 */
export async function atCostPricesAction(
  partnerId: string, locationId: string,
  lines: { itemId: string; qty: number; uomId?: string | null; serials?: string[]; batches?: BatchPick[] }[],
): Promise<{ prices: (number | null)[] } | { error: string }> {
  await requirePermission("sales.post");
  try {
    const co = await companyId();
    if (!isUuid(locationId) || !(await buysAtCost(co, partnerId))) return { error: "This customer is not sold at purchase price." };
    await assertMyBranch(locationId);
    return { prices: await previewAtCost(co, locationId, lines.slice(0, 500).map((l) => ({
      itemId: String(l.itemId), qty: Number(l.qty) || 0, unitPrice: 0, uomId: l.uomId || null, serials: l.serials, batches: l.batches }))) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function createSalesInvoice(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const seller = await requirePermission("sales.post");
  let docId: string;
  let toastMsg = "Sales invoice posted";

  try {
    const co = await companyId();
    const lines = parseLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    // The till's rule: discount, typed price, free goods and the voucher, against the price list.
    const voucher = str(fd, "voucher_discount_kind") === "pct" ? { pct: num(fd, "voucher_discount") } : { amount: num(fd, "voucher_discount") };
    const buyer = str(fd, "partner_id") || null, at = str(fd, "location_id") || null;
    // Sold at purchase price (0295): the engine holds goods to their cost, so no manager is asked.
    // It does not price a service, so a service keeps the usual guard.
    const atCost = await buysAtCost(co, buyer);
    const services = !atCost ? null : new Set((await sql`
      select id from item where company_id = ${co} and not is_stocked and id = any(${lines.map((l) => l.itemId)})`).map((r) => r.id as string));
    const guarded = services ? lines.filter((l) => services.has(l.itemId)) : withVoucher(lines, voucher);
    const problem = await priceProblem(seller, co, guarded, buyer,
      (ids) => priceFacts(co, ids, buyer, at && isUuid(at) ? at : null));
    if (problem) return { error: (await serverT("pos"))(problem.key, problem.values) };
    if (!str(fd, "partner_id")) return { error: "Choose a customer" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const paymentType: "CASH" | "CREDIT" | "COD" = (["CASH", "COD"] as const).find((t) => t === str(fd, "payment_type")) ?? "CREDIT";
    // COD: nothing is taken at posting (the driver collects it at the door),
    // and it is due on delivery, the invoice date unless one is given.
    const dueDate = str(fd, "due_date") || (paymentType === "COD" ? str(fd, "doc_date") || null : null);
    let cashIn = paymentType === "COD" ? 0 : num(fd, "cash_in");
    // Who carries it (0233): "D:<driver>" or "C:<courier>", for a dispatch.
    const carrier = str(fd, "collector");
    const driverId = carrier.startsWith("D:") ? carrier.slice(2) : null;
    const courierId = carrier.startsWith("C:") ? carrier.slice(2) : null;
    if (courierId) {
      const [c] = await sql`select 1 from business_partner where id = ${courierId} and company_id = ${co} and is_courier and is_active`;
      if (!c) return { error: "That courier is not on the courier list." };
    }
    if (driverId) {
      const [d] = await sql`select 1 from driver where id = ${driverId} and company_id = ${co} and is_active`;
      if (!d) return { error: "That driver is not on the driver list." };
    }
    const toDeliver = fd.get("to_deliver") !== null;
    const deliveryId = str(fd, "delivery_id") || null;
    await assertSourcesSeen(co, [deliveryId], lines.map((l) => l.sourceLineId));
    const deliveryFee = num(fd, "delivery_fee");

    // Money taken now, by payment channel: its account at this location's
    // branch is where the receipt posts; the receipt is labelled after.
    // Several methods, or part of the total, are both fine: the first is the
    // invoice's own receipt, the rest follow it, and what is left is owed.
    const sent: unknown = JSON.parse((paymentType === "CASH" && str(fd, "tenders")) || "[]");
    if (!Array.isArray(sent) || sent.length > 10) return { error: "Take one payment by 10 methods at most." };
    let tenders: Tender[] = [];
    if (sent.length > 0) {
      const r = await resolveTenders(co, str(fd, "location_id"), sent.map((x) => ({
        channelId: cleanStr(x?.channelId, "Paid by", 60), amount: cleanNum(x?.amount, "Amount"),
        reference: cleanStr(x?.reference, "Transaction ID", 80), accountId: cleanStr(x?.accountId, "Bank account", 60) || null,
      })), null);
      if (!r.ok) {
        const tr = await serverT("pos");
        return { error: tr(`tender.${r.problem.key}`, r.problem.values) };
      }
      tenders = r.tenders;
      cashIn = tenders[0].amount;
      fd.set("cash_account_id", tenders[0].channel.accountId as string);
    }

    // The level named on the invoice is one of its own branch's (0306): never another branch's prices.
    const askedLevel = str(fd, "price_level_id"), sellsAt = str(fd, "location_id");
    const [sellingBranch] = askedLevel && isUuid(sellsAt) ? await sql`select fn_location_branch(${sellsAt}::uuid) as id` : [];
    const priceLevelId = sellingBranch?.id ? await usedAt(co, askedLevel, sellingBranch.id as string) : null;
    if (askedLevel && !priceLevelId) return { error: await m("priceLevelNotHere") };

    const input = {
      companyId: co,
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate: str(fd, "doc_date"),
      dueDate,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      salesmanId: str(fd, "salesman_id") || null,
      paymentType,
      courierId,
      driverId,
      // Prices as typed already contain the tax. The counter price in a shop
      // usually does; a wholesale quote usually does not.
      priceIncludesTax: fd.get("price_includes_tax") !== null,
      // Which column of the price list filled the lines, kept as a record of
      // what was applied rather than as a control over what was charged.
      priceLevelId,
      toDeliver,
      cashIn,
      cashAccountId: str(fd, "cash_account_id") || null,
      paidBesides: tenders.slice(1).reduce((s, p) => s + Math.round(p.amount * 100), 0) / 100,
      deliveryFee,
      // The voucher discount on the whole bill, typed as an amount or a rate.
      voucherDiscountAmount: str(fd, "voucher_discount_kind") === "pct" ? null : (num(fd, "voucher_discount") || null),
      voucherDiscountPct: str(fd, "voucher_discount_kind") === "pct" ? (num(fd, "voucher_discount") || null) : null,
      // Selling past what a customer may owe: a decision somebody makes and
      // signs, never a default. The engine requires the reason whenever the
      // limit is actually breached.
      allowOverCreditLimit: fd.get("allow_over_credit_limit") !== null,
      creditOverrideReason: str(fd, "credit_override_reason") || null,
      // Offers and the member's tier discount, worked out by the engine (0271).
      // Not on a bill for a sales order or a delivery: that bills the order's
      // terms as agreed (2026-12-13). Points are still earned below.
      retailPerks: !deliveryId && !lines.some((l) => l.sourceLineId),
      atCost,
      lines,
    };
    if (atCost && (deliveryId || toDeliver || paymentType === "COD" || fd.get("fulfil") === "later")) {
      return { error: "This customer buys at purchase price, so the goods leave with the invoice: choose Customer takes now or Send now, paid now or on credit." };
    }

    // Three ways this can go, mirroring purchases: matched to a delivery
    // that already moved the stock (nothing should move it again); deferred
    // (revenue only, a real delivery fulfils it later); or "take now"
    // (delivery and invoice post together). Matching and deferring are
    // mutually exclusive — the form only shows one at a time.
    // Retail: the invoice is the hand-over, so it moves the stock itself and
    // no delivery exists (docs/06-phone-retail.md, D-P1). Consigned goods
    // still go through the delivery, which is the only path that settles them.
    const [mode] = await sql`select retail_mode, features from company where id = ${co}`;
    // Only a take-now sale: "we deliver now" records its delivery like any shop.
    // With orders and deliveries switched off (lib/features.ts) every retail
    // sale is take-now and deliver-later is refused.
    const deliveriesOn = ordersAndDeliveriesOn(mode);
    const fulfil = deliveriesOn ? (str(fd, "fulfil") || "counter") : "counter";
    // Filled from a sales order it records its delivery too: that is what
    // closes the order and lets go of the goods it was holding.
    const retail = Boolean(mode?.retail_mode) && fulfil === "counter"
      && !lines.some((l) => l.source === "CONSIGNMENT" || l.sourceLineId);
    if (!deliveriesOn && toDeliver) {
      return { error: "This shop sells at the counter: the invoice hands the goods over, so there is no deliver-later." };
    }
    /* Cash on delivery (0233) is paid at the door, so it is always carried:
       Dispatch now (with a named driver or courier) or Dispatch later. Never
       a counter pickup, and never billing a delivery that already went. */
    const cod = paymentType === "COD";
    if (cod) {
      if (!deliveriesOn) return { error: "Cash on delivery needs deliveries, which is switched off for this shop." };
      if (deliveryId || fulfil === "match") return { error: "Cash on delivery is billed when it is delivered, not after a delivery that already went." };
      if (fulfil !== "send" && fulfil !== "later") return { error: "Cash on delivery is paid at the door: choose Send now or Send later, not Customer takes now." };
      if (fulfil === "send" && !driverId && !courierId) return { error: "Send now: choose the driver or courier taking it." };
      if (lines.some((l) => l.source === "CONSIGNMENT")) return { error: "Consigned stock cannot go out on cash on delivery." };
    }
    /* Dispatch now (0300): on the customer's own transport the goods are theirs
       as they leave, like a counter sale. With our driver or a courier they
       stay ours until received, so they go out as a parcel and the sale waits.
       Consigned goods, and a branch buying at our cost, still post as they leave. */
    if (fulfil === "send" && !cod && !driverId && !courierId && carrier !== "PICKUP") {
      return { error: "Send now: choose who carries it, one of your drivers, a courier, or the customer's own transport." };
    }
    const byUs = fulfil === "send" && !cod && !atCost && !deliveryId && !toDeliver && Boolean(driverId || courierId)
      && !lines.some((l) => l.source === "CONSIGNMENT");
    const userId = (await requireUser()).id;
    // Gift baskets: what is inside is printed under them.
    const printContents = str(fd, "print_contents") === "1";
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      // Leaving now or billed to go later: only what is here and nobody else holds, and the order's own goods on the order's own line.
      const held = deliveryId ? null : await reservedProblem(tx, co, input.locationId, lines);
      if (held) throw new Error(held);
      const sendOut = async (inv: { id: string }) => {
        const invLines = await tx`
          select dl.id, dl.base_qty::float as qty, i.is_stocked from document_line dl join item i on i.id = dl.item_id
           where dl.document_id = ${inv.id} order by dl.line_no`;
        // Dispatch counts pieces: 2 packets of 30 go out as 60, not as 2.
        const going = lines.map((l, i) => ({ lineId: invLines[i]?.id as string, qty: invLines[i]?.qty as number, stocked: !!invLines[i]?.is_stocked, serials: l.serials ?? [], batches: l.batches }))
          .filter((l) => l.lineId && l.stocked);
        if (going.length) await codDispatch(tx, { companyId: co, invoiceId: inv.id, docDate: input.docDate, driverId, courierId, lines: going });
      };
      if (cod) {
        const inv = await postSalesInvoice({ ...input, toDeliver: true, codOnHandover: true, cashIn: 0, cashAccountId: null }, tx);
        if (printContents) await tx`update document set print_contents = true where id = ${inv.id}`;
        if (fulfil === "send") await sendOut(inv);
        return inv;
      }
      const posted = await (deliveryId
        ? postSalesInvoice({
            ...input, deliveryId,
            // Blank means "whatever the delivery charged" — the field is only
            // shown when composing a new delivery, so leaving it empty here
            // must not wipe a fee entered when the goods went out.
            deliveryFee: fd.get("delivery_fee") === null ? undefined : deliveryFee,
          }, tx)
        : toDeliver || byUs
          ? postSalesInvoice({ ...input, toDeliver: true }, tx)
          : retail
            ? postRetailSale(input, tx)
            : postSaleWithDelivery(input, tx));
      if (byUs) await sendOut(posted);
      if (tenders.length > 0) {
        const [rc] = await tx`
          select id from document where source_document_id = ${posted.id} and doc_type = 'CUSTOMER_RECEIPT'`;
        if (rc) await stampReceipt(tx as never, rc.id, tenders[0].channel.id, tenders[0].reference, userId);
        await postMoreTenders(tx as never, { ...input, id: posted.id, docNo: posted.docNo, userId }, tenders.slice(1));
      }
      // A member earns points on the invoice (0271); owned by it, so a void takes them back.
      if (!atCost) {
      const [pd] = await tx`select gross_total::float as total, doc_no from document where id = ${posted.id}`;
      await earnPoints(tx as never, { companyId: co, partnerId: input.partnerId, saleId: posted.id, docNo: pd.doc_no,
        docDate: input.docDate, locationId: input.locationId, base: pd.total });
      }
      // Answered yes on the form's popup: what the invoice still owes comes out of the customer's advance.
      if (str(fd, "use_advance") === "1") await useAdvanceOnAccount(tx, co, posted.id, input.partnerId, "receive", input.docDate);
      await needsDueDate(tx, posted.id, dueDate);
      // Part paid, the rest on account: a credit sale, as the POS records it, so nobody is told to collect it at the door.
      if (paymentType === "CASH") {
        await tx`
          update document d set payment_type = 'CREDIT' from v_open_item o
           where d.id = ${posted.id} and o.document_id = d.id and o.outstanding > 0.005`;
      }
      if (printContents) await tx`update document set print_contents = true where id = ${posted.id}`;
      // The customer took it at the counter, or on their own transport: its delivery was a handover, so it says delivered (0233).
      if ((fulfil === "counter" || (fulfil === "send" && carrier === "PICKUP")) && !retail && !deliveryId && !toDeliver) {
        await tx`
          insert into dispatch_event (company_id, parcel_id, invoice_id, kind, acted_by)
          select ${co}, d.id, ${posted.id}, 'DELIVERED', ${userId}
            from document i join document d on d.id = i.source_document_id and d.doc_type = 'DELIVERY'
           where i.id = ${posted.id}`;
      }
      return posted;
    });

    docId = result.id;
    toastMsg = `Invoice ${result.docNo} posted`;

    // The draft has become an invoice, so it stops being a draft. Outside
    // the posting transaction on purpose: a delete that fails must not undo
    // a posting that succeeded. The worst case is a draft left behind, which
    // the list lets somebody throw away.
    const fromDraft = str(fd, "draft_id");
    if (fromDraft) await deleteDocumentDraft(co, fromDraft);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/receivables");
  revalidatePath("/ledger");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

export async function createPurchaseInvoice(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let docId: string;
  let toastMsg = "Purchase invoice posted";

  try {
    const co = await companyId();
    const lines = parseLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: await m("chooseSupplier") };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const goodsReceiptId = str(fd, "goods_receipt_id") || null;
    await assertSourcesSeen(co, [goodsReceiptId], lines.map((l) => l.sourceLineId));
    const cashOut = num(fd, "cash_out");
    const dueDate = str(fd, "due_date") || null;

    // Paid now, by payment channel (in kyat): the channel's account at this
    // branch pays it, and the payment is labelled after posting.
    const fx0 = fxFields(fd);
    const payChannelId = cashOut > 0 && !(fx0.currency && fx0.currency !== "MMK") ? str(fd, "payment_channel_id") : "";
    let payRef: string | null = null;
    if (payChannelId) {
      const r = await resolveTenders(co, str(fd, "location_id"),
        [{ channelId: payChannelId, amount: cashOut, reference: str(fd, "payment_reference"), accountId: str(fd, "payment_account_id") || null }], null);
      if (!r.ok) {
        const tr = await serverT("pos");
        return { error: tr(`tender.${r.problem.key}`, r.problem.values) };
      }
      fd.set("cash_account_id", r.tenders[0].channel.accountId as string);
      payRef = r.tenders[0].reference;
    }

    const input = {
      companyId: co,
      ...fxFields(fd),
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate: str(fd, "doc_date"),
      dueDate,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      cashOut,
      cashAccountId: str(fd, "cash_account_id") || null,
      // Supplier invoices from Myanmar wholesalers are usually quoted with
      // the tax already inside the price.
      priceIncludesTax: fd.get("price_includes_tax") !== null,
      // The supplier's discount on the whole bill: a rate or an amount, never both.
      billDiscountPct: str(fd, "bill_discount_kind") === "pct" ? num(fd, "bill_discount") || null : null,
      billDiscountAmount: str(fd, "bill_discount_kind") === "amount" ? num(fd, "bill_discount") || null : null,
      lines,
    };

    // Three ways this can go: matched to a receipt that already exists (the
    // goods are already in the warehouse, so nothing should create a second
    // one); received now (composes a fresh receipt in the same breath); or
    // deferred (only the GR/IR-clearing side posts, a receipt clears it
    // later). "Received now" and "match an existing receipt" are mutually
    // exclusive — the form only shows one at a time.
    const receivedNow = !goodsReceiptId && fd.get("received_now") !== null;
    const me = await requireUser();
    const userId = me.id;
    // Arriving with this bill composes a goods receipt, so it takes the
    // receipt's courier charge too, onto that receipt, in the same posting.
    const cf = receivedNow ? carriageFields(me, fd) : { carriage: null };
    if ("error" in cf) return cf;
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const posted = await (goodsReceiptId
        ? postPurchaseInvoice({ ...input, goodsReceiptId }, tx)
        : receivedNow
          ? postPurchaseWithReceipt({ ...input, userId }, tx)
          : postPurchaseInvoice(input, tx));
      if (cf.carriage) {
        const [gr] = await tx`
          select r.id, r.doc_no from document b join document r on r.id = b.source_document_id
           where b.id = ${posted.id} and r.doc_type = 'GOODS_RECEIPT'`;
        if (!gr) throw new Error("The goods receipt for this bill was not found, so the courier charge has nowhere to go.");
        await courierBill(tx as never, {
          companyId: co, userId, partnerId: cf.carriage.partnerId, docDate: str(fd, "doc_date"),
          receiptIds: [gr.id], amount: cf.carriage.amount, method: cf.carriage.method, perUomId: cf.carriage.perUomId,
          reference: cf.carriage.reference, notes: `Courier charge on ${gr.doc_no}`,
          paidFromAccountId: cf.carriage.paidFromAccountId,
        });
      }
      if (payChannelId) {
        const [pay] = await tx`
          select id from document where source_document_id = ${posted.id} and doc_type = 'SUPPLIER_PAYMENT'`;
        if (pay) await stampReceipt(tx as never, pay.id, payChannelId, payRef, userId);
      }
      // Answered yes on the form's popup: what the bill still owes comes out of the advance paid this supplier.
      if (str(fd, "use_advance") === "1") await useAdvanceOnAccount(tx, co, posted.id, input.partnerId, "pay", input.docDate);
      await needsDueDate(tx, posted.id, dueDate);
      return posted;
    });

    docId = result.id;
    toastMsg = `Invoice ${result.docNo} posted`;

    // The draft has become an invoice, so it stops being a draft. Outside
    // the posting transaction on purpose: a delete that fails must not undo
    // a posting that succeeded. The worst case is a draft left behind, which
    // the list lets somebody throw away.
    const fromDraft = str(fd, "draft_id");
    if (fromDraft) await deleteDocumentDraft(co, fromDraft);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/payables");
  revalidatePath("/ledger");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// -------------------------------------------------------------- returns --

/** The return a form describes, and the refund with it if any. */
async function salesReturnFrom(fd: FormData, co: string) {
  const lines = parseLines(fd);
  if (lines.length === 0) throw new Error("Add at least one line with a quantity");
  if (!str(fd, "partner_id")) throw new Error("Choose a customer");
  if (!str(fd, "location_id")) throw new Error(await m("chooseWarehouse"));
  await assertMyBranch(str(fd, "location_id"));
  const input = {
    companyId: co,
    partnerId: str(fd, "partner_id"),
    locationId: str(fd, "location_id"),
    docDate: str(fd, "doc_date"),
    receivedAt: dateTime(fd, "doc_date", "received_time"),
    memo: str(fd, "memo") || null,
    reference: str(fd, "reference") || null,
    sourceDocumentId: str(fd, "source_document_id") || null,
    // Came back faulty (D-P7): into quarantine, not onto the shelf.
    faulty: fd.get("faulty") === "on" ? { reason: str(fd, "faulty_reason") } : null,
    lines,
  };
  // Money paid back now, by payment channel. Blank amount is "everything the
  // return leaves owed"; the engine caps it and refuses more.
  const refund: RefundSpec = str(fd, "refund") === "now" && str(fd, "refund_channel_id")
    ? { channelId: str(fd, "refund_channel_id"), amount: num(fd, "refund_amount"),
        reference: str(fd, "refund_reference") || null, accountId: str(fd, "refund_account_id") || null }
    : null;
  return { input, refund };
}

/**
 * Records on an open warranty claim the return it led to (0221), in the
 * return's own transaction so the two cannot disagree. A claim already
 * pointing at another return keeps it; the second is refused.
 */
async function linkClaim(
  tx: import("postgres").TransactionSql, co: string, claimId: string,
  column: "return_document_id" | "supplier_return_document_id", documentId: string,
) {
  const [c] = await tx`
    select claim_no, status, return_document_id, supplier_return_document_id
      from warranty_claim where id = ${claimId} and company_id = ${co} for update`;
  if (!c) throw new Error("That warranty claim does not exist.");
  if (c.status !== "OPEN") throw new Error(`${c.claim_no} is closed.`);
  if (c[column]) throw new Error(`${c.claim_no} already names a return for this.`);
  await tx`update warranty_claim set ${tx(column)} = ${documentId} where id = ${claimId}`;
}

/**
 * What a sale still has owing, for the return form's money choice: a return
 * on an unpaid invoice only lowers the debt, so there is nothing to refund
 * (the engine refuses it too, refundableOnReturn). One sale at a time.
 */
export async function saleStillOwed(id: string): Promise<number | null> {
  await requirePermission("sales.return");
  if (!isUuid(id)) return null;
  const co = await companyId();
  const [o] = await sql`select outstanding::float as o from v_open_item where document_id = ${id} and company_id = ${co}`;
  return o ? Math.max(0, Number(o.o)) : 0;
}

export async function createSalesReturn(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("sales.return");
  let docId: string;
  let toastMsg = "Sales return posted";

  try {
    const co = await companyId();
    const { input, refund } = await salesReturnFrom(fd, co);
    if (refund && !(refund.amount > 0)) return { error: "Enter the amount to refund" };
    const tr = await serverT("pos");
    const claimId = str(fd, "claim_id") || null;
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const r = await postReturnWithRefund(tx, input, user.id, refund, tr);
      // Taken back on a warranty claim (0221): the claim names the return.
      if (claimId) await linkClaim(tx, co, claimId, "return_document_id", r.id);
      return r;
    });

    docId = result.id;
    toastMsg = result.refund
      ? `Return ${result.docNo} posted · refund ${result.refund.docNo} paid`
      : `Return ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/receivables");
  revalidatePath("/ledger");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  revalidatePath("/finance/payments");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

/**
 * The return (and refund) the form would post, posted and rolled back: the
 * review screen's figures are the engine's own. Nothing is kept.
 */
export async function previewSalesReturn(fd: FormData): Promise<{ ok: true; preview: MoneyPreview } | { error: string }> {
  const user = await requirePermission("sales.return");
  try {
    const co = await companyId();
    const { input, refund } = await salesReturnFrom(fd, co);
    const tr = await serverT("pos");
    const preview = await dryRun(co, input.partnerId, async (tx) => {
      const r = await postReturnWithRefund(tx, input, user.id, refund, tr);
      return { docIds: [r.id, ...(r.refund ? [r.refund.id] : [])], returnId: r.id };
    });
    return { ok: true, preview };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Paying back a return already posted. */
function refundFrom(fd: FormData) {
  if (!str(fd, "return_id")) throw new Error("Choose the return being refunded");
  if (!str(fd, "refund_channel_id")) throw new Error("Choose how the money goes back");
  if (!(num(fd, "refund_amount") > 0)) throw new Error("Enter the amount to refund");
  return {
    returnId: str(fd, "return_id"), docDate: str(fd, "doc_date"),
    spec: { channelId: str(fd, "refund_channel_id"), amount: num(fd, "refund_amount"),
            reference: str(fd, "refund_reference") || null, accountId: str(fd, "refund_account_id") || null },
  };
}

async function refundScope(co: string, returnId: string) {
  const [r] = await sql`select partner_id, location_id from document
                         where id = ${returnId} and company_id = ${co} and doc_type in ('SALES_RETURN', 'CREDIT_NOTE')`;
  if (!r) throw new Error("That return or credit note no longer exists");
  await assertMyBranch(r.location_id as string | null);
  return r.partner_id as string;
}

export async function createCustomerRefund(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("sales.return");
  let docId: string;
  let toastMsg = "Refund paid";
  try {
    const co = await companyId();
    const f = refundFrom(fd);
    await refundScope(co, f.returnId);
    const tr = await serverT("pos");
    const r = await postOnce(co, attemptKey(fd), (tx) => refundReturn(tx, co, user.id, f.returnId, f.docDate, f.spec, tr));
    docId = r.id;
    toastMsg = `Refund ${r.docNo} paid`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/receivables");
  revalidatePath("/finance/payments");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

/**
 * A supplier paying back what a debit note left owing on a bill already
 * paid (0206). Raised from the note; the money comes into a cash or bank
 * account and the bill climbs back to zero.
 */
export async function createSupplierRefund(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let docId: string;
  let toastMsg = "Refund recorded";
  try {
    const co = await companyId();
    const noteId = str(fd, "note_id");
    const [n] = await sql`select location_id from document
                           where id = ${noteId} and company_id = ${co} and doc_type = 'DEBIT_NOTE'`;
    if (!n) return { error: "That debit note no longer exists" };
    await assertMyBranch(n.location_id as string | null);
    const cashAccountId = str(fd, "cash_account_id");
    if (!cashAccountId) return { error: "Choose the cash or bank account the money came into" };
    const r = await postOnce(co, attemptKey(fd), (tx) => postSupplierRefund({
      companyId: co, noteId, docDate: str(fd, "doc_date"), cashAccountId,
      amount: num(fd, "amount"), reference: str(fd, "reference") || null,
    }, tx));
    docId = r.id;
    toastMsg = `Refund ${r.docNo} recorded`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents");
  revalidatePath("/payables");
  revalidatePath("/finance/payments");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

export async function previewCustomerRefund(fd: FormData): Promise<{ ok: true; preview: MoneyPreview } | { error: string }> {
  const user = await requirePermission("sales.return");
  try {
    const co = await companyId();
    const f = refundFrom(fd);
    const partnerId = await refundScope(co, f.returnId);
    const tr = await serverT("pos");
    const preview = await dryRun(co, partnerId, async (tx) => {
      const r = await refundReturn(tx, co, user.id, f.returnId, f.docDate, f.spec, tr);
      return { docIds: [r.id], returnId: f.returnId };
    });
    return { ok: true, preview };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function createPurchaseReturn(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let docId: string;
  let toastMsg = "Purchase return posted";

  try {
    const co = await companyId();
    const lines = parseLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: await m("chooseSupplier") };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const claimId = str(fd, "claim_id") || null;
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const r = await postPurchaseReturn({
        companyId: co,
        ...fxFields(fd),
        partnerId: str(fd, "partner_id"),
        locationId: str(fd, "location_id"),
        docDate: str(fd, "doc_date"),
        memo: str(fd, "memo") || null,
        reference: str(fd, "reference") || null,
        sourceDocumentId: str(fd, "source_document_id") || null,
        lines,
      }, tx);
      // Sent to the supplier on a warranty claim (0221): the claim names it.
      if (claimId) await linkClaim(tx, co, claimId, "supplier_return_document_id", r.id);
      return r;
    });

    docId = result.id;
    toastMsg = `Return ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/payables");
  revalidatePath("/ledger");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// -------------------------------------------------- orders & fulfilment --

function parseOrderLines(fd: FormData): OrderLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the order lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the order lines");

  const lines = parsed
    .map((l: any) => ({
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      unitPrice: l.unitPrice ? Number(l.unitPrice) : undefined,
      // Empty means the item's own unit; the engine resolves the factor and
      // refuses a unit the item has no pack for.
      uomId: l.uomId ? String(l.uomId) : null,
    }))
    .filter((l) => l.itemId && l.qty > 0);

  // Blank rows are dropped above; a negative price is a mistake, not a
  // blank, so it is named rather than passed down to the posting engine.
  const bad = lines.findIndex((l) => l.unitPrice !== undefined && Number(l.unitPrice) < 0);
  if (bad >= 0) throw new Error(`Line ${bad + 1}: price cannot be negative`);
  return lines;
}

/**
 * The handsets a form line names: IMEIs, and for a receipt the optional second
 * IMEI and maker's serial of each. Blank entries dropped; the engine checks
 * the count against the quantity and every IMEI against the shelf.
 */
function serialFields(l: any): { serials?: string[]; unitDetails?: UnitDetail[] } {
  const serials = Array.isArray(l.serials)
    ? l.serials.map((s: unknown) => String(s).trim()).filter(Boolean) : [];
  const unitDetails = Array.isArray(l.unitDetails)
    ? l.unitDetails
        .filter((d: any) => d && String(d.serial ?? "").trim())
        .map((d: any) => ({
          serial: String(d.serial).trim(),
          imei2: d.imei2 ? String(d.imei2).trim() : null,
          deviceSerial: d.deviceSerial ? String(d.deviceSerial).trim() : null,
        }))
    : [];
  return {
    serials: serials.length ? serials : undefined,
    unitDetails: unitDetails.length ? unitDetails : undefined,
  };
}

/** The batches chosen on a sale or delivery line; the engine holds each to what is on the shelf. */
function batchFields(l: any): { batches?: BatchPick[] } {
  if (!Array.isArray(l.batches) || !l.batches.length) return {};
  return { batches: l.batches.map((b: any) => {
    const qty = Number(b?.qty);
    if (!(qty > 0)) throw new Error("Could not read the batches chosen. Choose them again.");
    return { batchNo: b.batchNo ? String(b.batchNo) : null, expiryDate: b.expiryDate ? String(b.expiryDate).slice(0, 10) : null, qty };
  }) };
}

function parseFulfillmentLines(fd: FormData): FulfillmentLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the lines");

  const lines = parsed
    .map((l: any) => ({
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      // Dropped here, a receipt typed in cartons stocked that many pieces.
      uomId: l.uomId ? String(l.uomId) : null,
      unitCost: l.unitCost ? Number(l.unitCost) : undefined,
      // The lot these goods arrived under. The engine requires it for an
      // item that tracks batches and ignores it for one that does not.
      batchNo: l.batchNo || null,
      expiryDate: l.expiryDate || null,
      // The engine has always accepted this; the parser dropped it, so a
      // delivery raised anywhere but the sales voucher could not mark units
      // free and their cost went to cost of sales instead of the expense the
      // reason names.
      focReasonId: l.focReasonId || null,
      /* Carried only so the check below can see it. A line given away
         without a reason has nowhere to put its cost: the engine would
         charge it to cost of sales, which says the goods were sold. */
      free: !!l.free,
      sourceLineId: l.sourceLineId || null,
      // Same again, and it matters most here: the delivery is the document
      // that actually takes the goods off the shelf.
      source: l.source === "CONSIGNMENT" ? "CONSIGNMENT" as const : "OWNED" as const,
      consignorId: l.consignorId || null,
      ...serialFields(l),
      ...batchFields(l),
      // Units refused at the door (D-P7): the engine checks the reason and
      // the outcome, and sends them to the branch's quarantine.
      rejected: l.rejected ? {
        reason: String(l.rejected.reason ?? ""),
        outcome: (l.rejected.outcome === "REPLACE" || l.rejected.outcome === "CREDIT") ? l.rejected.outcome : ("" as never),
      } : null,
    }))
    .filter((l) => l.itemId && l.qty > 0);

  // Blank rows are dropped above; a negative cost is a mistake, not a
  // blank, so it is named rather than passed down to the posting engine.
  const bad = lines.findIndex((l) => l.unitCost !== undefined && Number(l.unitCost) < 0);
  if (bad >= 0) throw new Error(`Line ${bad + 1}: cost cannot be negative`);

  /* A giveaway must say why it was given. The reason decides which expense
     carries the cost, and without one the engine charges cost of sales —
     which records the goods as sold. The screen asks for it; this is here
     so no other caller can skip the question. */
  if (lines.some((l) => l.free && !l.focReasonId)) {
    throw new Error(
      "A free line needs a reason — it decides which expense carries its cost."
    );
  }
  return lines;
}

export async function createSalesOrder(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("sales.post");
  let docId: string;
  let toastMsg = "Sales order saved";

  try {
    const co = await companyId();
    const lines = parseOrderLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: "Choose a customer" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));
    if (await buysAtCost(co, str(fd, "partner_id"))) {
      return { error: "This customer buys at purchase price, which is known only when the goods leave. Make a sales invoice instead of an order." };
    }

    const result = await postOnce(co, attemptKey(fd), (tx) => postSalesOrder({
      companyId: co,
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate: str(fd, "doc_date"),
      dueDate: str(fd, "due_date") || null,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      lines,
    }, tx));

    docId = result.id;
    toastMsg = `Order ${result.docNo} saved`;

    // The draft has become an order, so it stops being a draft.
    const fromDraft = str(fd, "draft_id");
    if (fromDraft) await deleteDocumentDraft(co, fromDraft);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/sales/orders");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

export async function createPurchaseOrder(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let docId: string;
  let toastMsg = "Purchase order saved";

  try {
    const co = await companyId();
    const lines = parseOrderLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: await m("chooseSupplier") };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const result = await postOnce(co, attemptKey(fd), (tx) => postPurchaseOrder({
      companyId: co,
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate: str(fd, "doc_date"),
      dueDate: str(fd, "due_date") || null,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      ...fxFields(fd),
      lines,
    }, tx));

    docId = result.id;
    toastMsg = `Order ${result.docNo} saved`;

    // The draft has become an order, so it stops being a draft.
    const fromDraft = str(fd, "draft_id");
    if (fromDraft) await deleteDocumentDraft(co, fromDraft);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/purchases/orders");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

export async function createDelivery(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("sales.post");
  let docId: string;
  let toastMsg = "Delivery posted";

  try {
    const co = await companyId();
    const lines = parseFulfillmentLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    // Nothing but free goods, for no order or invoice: a standalone giveaway
    // (sample, promotion), stock leaving at the company's expense with no
    // sale — so its cost goes to the reason's account, not cost of sales.
    // That is authorised by someone who manages stock, not by whoever is at
    // the counter. A free item given with a sale needs no such sign-off.
    if (!str(fd, "source_document_id") && lines.every((l) => l.focReasonId) && !can(user, "inventory.manage")) {
      return { error: "Every line is free and there is no sale behind it, so this is a giveaway. Ask a manager (or whoever manages stock) to post it." };
    }
    if (!str(fd, "partner_id")) return { error: "Choose a customer" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const sourceId = str(fd, "source_document_id") || null;
    await assertSourcesSeen(co, [sourceId], lines.map((l) => l.sourceLineId));
    // Invoiced goods leave through Send (0300), which says who carries them and when the sale is earned.
    const [billed] = await sql`
      select doc_no from document
       where doc_type in ('SALES_INVOICE', 'FREE_GOODS') and company_id = ${co}
         and (id = ${sourceId} or id in (select document_id from document_line where id = any(${lines.map((l) => l.sourceLineId).filter((x): x is string => !!x)}::uuid[])))
       limit 1`;
    if (billed) return { error: `${billed.doc_no} is already invoiced. Open Today's deliveries and press Send, then Delivered when the customer has the goods.` };

    const delivery = await postOnce(co, attemptKey(fd), async (tx) => {
      const held = await reservedProblem(tx, co, str(fd, "location_id"), lines, { from: sourceId });
      if (held) throw new Error(held);
      return postDelivery({
        companyId: co,
        partnerId: str(fd, "partner_id"),
        locationId: str(fd, "location_id"),
        docDate: str(fd, "doc_date"),
        memo: str(fd, "memo") || null,
        reference: str(fd, "reference") || null,
        sourceDocumentId: sourceId,
        // Recorded here, billed by the invoice that follows this delivery.
        deliveryFee: num(fd, "delivery_fee"),
        // Selling past what a customer may owe: a decision somebody makes and
        // signs, never a default. The engine requires the reason whenever the
        // limit is actually breached.
        allowOverCreditLimit: fd.get("allow_over_credit_limit") !== null,
        creditOverrideReason: str(fd, "credit_override_reason") || null,
        lines,
      }, tx);
    });

    docId = delivery.id;
    toastMsg = `Delivery ${delivery.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

/** The courier charge a receiving form carries, read and checked once. */
function carriageFields(user: Parameters<typeof can>[0], fd: FormData):
  { error: string } | { carriage: { partnerId: string; amount: number; method: "VALUE" | "EQUAL" | "WEIGHT"; perUomId: string | null; reference: string | null; paidFromAccountId: string | null } | null } {
  const carriage = str(fd, "carriage_on") === "1" ? {
    partnerId: str(fd, "carriage_partner_id"), amount: num(fd, "carriage_amount"),
    method: (["VALUE", "WEIGHT"] as const).find((m) => m === str(fd, "carriage_method")) ?? "EQUAL" as const,
    perUomId: str(fd, "carriage_per_uom") || null,
    reference: str(fd, "carriage_reference") || null,
    paidFromAccountId: str(fd, "carriage_paid") === "1" ? str(fd, "carriage_paid_from") || null : null,
  } : null;
  if (carriage) {
    if (!can(user, "cost.view")) return { error: "Your account cannot see stock costs, so it cannot add a courier charge to the items. Choose “Bill comes later” and ask a manager or accountant to record it with Record carriage inward." };
    if (str(fd, "carriage_paid") === "1" && !carriage.paidFromAccountId) return { error: "The courier charge is marked paid now but no cash or bank account is chosen. Pick the account it was paid from, or choose “Pay later · owed to courier”." };
    if (!(carriage.amount > 0)) return { error: "The courier charge has no amount. Type the charge, or choose “Bill comes later” or “No charge”." };
  }
  return { carriage };
}

export async function createGoodsReceipt(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("inventory.manage");
  let docId: string;
  let toastMsg = "Goods receipt posted";

  try {
    const co = await companyId();
    const lines = parseFulfillmentLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: await m("chooseSupplier") };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    await assertSourcesSeen(co, [str(fd, "source_document_id")], lines.map((l) => l.sourceLineId));

    // The courier's charge for bringing these goods, when the receiver knows
    // it: booked to Carriage Inward under the courier and spread onto the
    // phones in the same transaction as the receipt, so both post or neither.
    const c = carriageFields(user, fd);
    if ("error" in c) return c;
    const carriage = c.carriage;

    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const gr = await postGoodsReceipt({
        companyId: co,
        ...fxFields(fd),
        partnerId: str(fd, "partner_id"),
        locationId: str(fd, "location_id"),
        docDate: str(fd, "doc_date"),
        receivedAt: dateTime(fd, "doc_date", "received_time"),
        memo: str(fd, "memo") || null,
        reference: str(fd, "reference") || null,
        sourceDocumentId: str(fd, "source_document_id") || null,
        lines,
      }, tx);
      if (carriage) {
        await courierBill(tx, {
          companyId: co, userId: user.id, partnerId: carriage.partnerId, docDate: str(fd, "doc_date"),
          receiptIds: [gr.id], amount: carriage.amount, method: carriage.method, perUomId: carriage.perUomId,
          reference: carriage.reference, notes: `Courier charge on ${gr.docNo}`,
          paidFromAccountId: carriage.paidFromAccountId,
        });
      }
      return gr;
    });

    docId = result.id;
    toastMsg = `Goods receipt ${result.docNo} posted`;
    const fromDraft = str(fd, "draft_id");
    if (fromDraft) await deleteDocumentDraft(co, fromDraft);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// ------------------------------------------------------------- settlement --

function parseAllocations(fd: FormData, field = "allocations"): Allocation[] {
  const raw = String(fd.get(field) ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the allocations");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the allocations");

  return parsed
    .map((a: any) => ({ invoiceId: String(a.invoiceId ?? ""), amount: Number(a.amount) }))
    .filter((a) => a.invoiceId && a.amount > 0);
}

/**
 * The currency a purchase form was filled in, and the rate typed for it.
 * Blank currency is kyat; a blank rate lets the engine use the rate on file
 * for the document date.
 */
function fxFields(fd: FormData): { currency: string | null; exchangeRate: number | null } {
  const currency = str(fd, "currency").toUpperCase() || null;
  const rate = Number(str(fd, "exchange_rate"));
  return { currency, exchangeRate: rate > 0 ? rate : null };
}

/**
 * After an invoice posts: what it still owes, paid from the advance this
 * partner has on account, oldest advance first (2026-11-25). Kyat invoices
 * only; a yuan bill is settled from the Pay screen, where the rate is shown.
 * Nothing happens when there is no advance or nothing is owed.
 */
async function useAdvanceOnAccount(tx: import("postgres").TransactionSql, co: string, invoiceId: string, partnerId: string,
                                   kind: "pay" | "receive", docDate: string) {
  const [inv] = await tx`
    select o.outstanding::float as owed, d.currency from v_open_item o join document d on d.id = o.document_id
     where o.document_id = ${invoiceId} and o.company_id = ${co}`;
  if (!inv || inv.currency !== "MMK" || Number(inv.owed) <= 0.005) return;
  const pool = await tx`
    select payment_id, available::float as left from v_partner_advance
     where company_id = ${co} and partner_id = ${partnerId} and currency = 'MMK' and available > 0.005
       and doc_type = ${kind === "pay" ? "SUPPLIER_PAYMENT" : "CUSTOMER_RECEIPT"} and ${notForRepair(tx as never)}
     order by doc_date, doc_no`;
  let need = Number(inv.owed);
  const allocations: { paymentId: string; amount: number }[] = [];
  for (const a of pool) {
    if (need <= 0.005) break;
    const take = Math.round(Math.min(Number(a.left), need) * 100) / 100;
    if (take > 0) { allocations.push({ paymentId: a.payment_id as string, amount: take }); need -= take; }
  }
  if (allocations.length) await applyAdvance({ companyId: co, invoiceId, allocations, docDate }, tx);
}

async function settle(
  fd: FormData,
  kind: "pay" | "receive"
): Promise<{ error: string } | { id: string; docNo: string }> {
  const co = await companyId();
  const allocations = parseAllocations(fd);

  // Money taken with no invoice to put it against. Kept apart from the
  // allocations rather than mixed with them: a receipt is either settling
  // bills or sitting on account, and the engine refuses anything that tries
  // to be both.
  const advance = str(fd, "purpose") === "advance" ? num(fd, "advance") : 0;
  /* More money than the ticked invoices owe (2026-11-25): the rest is kept
     as an advance for this partner, in the same act, after the popup said
     so. Posted as a second receipt beside the settling one, because one
     receipt is either settling or on account, never both. */
  const leftover = advance > 0 ? 0 : Math.max(0, num(fd, "extra_advance"));
  // Advance already on account, put against bills in the same act: per bill,
  // how much. Which advance it comes from is decided below, oldest first.
  const advanceUse = advance > 0 ? [] : parseAllocations(fd, "advance_use");
  // Withholding tax the customer kept back (0292): it settles the invoices with the money, but no money moves for it.
  const withheld = kind === "receive" && advance <= 0 ? Math.max(0, num(fd, "withheld") || 0) : 0;
  if (withheld > 0) {
    // The form hides WHT when the shop's switch is off; the server must refuse it too.
    const [c] = await sql`select features from company where id = ${co}`;
    if (!whtOn(c)) throw new Error("Withholding tax is not set up for this shop. Ask your provider.");
  }
  await assertMyBranch(str(fd, "location_id"));

  if (advance <= 0 && leftover <= 0 && allocations.length === 0 && advanceUse.length === 0) {
    return { error: "Enter an amount against at least one invoice, or record it as an advance" };
  }
  if (advance > 0 && !str(fd, "location_id")) {
    return {
      error: "Choose which branch is taking this money — an advance has no invoice to follow",
    };
  }
  if (!str(fd, "partner_id")) {
    return { error: kind === "pay" ? "Choose a supplier" : "Choose a customer" };
  }
  // How the money moved — cash, bank, a wallet — names the account: the
  // channel's account at the branch taking or paying it. A payment in a
  // foreign currency still names its account directly (its own yuan account).
  const foreign = Boolean(fxFields(fd).currency && fxFields(fd).currency !== "MMK");
  // Only advances and no new money: nothing leaves the till, so no account is asked for.
  const cashMoves = advance > 0 || leftover > 0 || allocations.length > 0;
  /* Paid by a hundi agent (0282): out of Hundi Advance under the agent, a
     kyat bill only. The engine decides how much the agent held and how much
     is now owed to it. */
  const hundiAgentId = kind === "pay" && !foreign && cashMoves && str(fd, "payment_channel_id") === "HUNDI"
    ? str(fd, "hundi_agent_id") : "";
  if (kind === "pay" && !foreign && cashMoves && str(fd, "payment_channel_id") === "HUNDI") {
    if (!hundiAgentId) return { error: "Choose which hundi agent paid" };
    const { advance: hundiAccount } = await hundiAccounts(sql, co);
    if (!hundiAccount) return { error: "No account is set for Hundi Advance." };
    fd.set("cash_account_id", hundiAccount);
    if (!str(fd, "reference") && str(fd, "payment_reference")) fd.set("reference", str(fd, "payment_reference"));
  }
  const channelId = foreign || !cashMoves || hundiAgentId ? "" : str(fd, "payment_channel_id");
  let channelRef: string | null = null;
  if (channelId) {
    let where = str(fd, "location_id") || null;
    if (!where && allocations[0]) {
      const [inv] = await sql`select location_id from document where id = ${allocations[0].invoiceId} and company_id = ${co}`;
      where = (inv?.location_id as string) ?? null;
    }
    const total = advance > 0 ? advance : allocations.reduce((s, a) => s + a.amount, 0) - withheld + leftover;
    const r = await resolveTenders(co, where, [{ channelId, amount: total, reference: str(fd, "payment_reference"), accountId: str(fd, "payment_account_id") || null }], null);
    if (!r.ok) {
      const tr = await serverT("pos");
      return { error: tr(`tender.${r.problem.key}`, r.problem.values) };
    }
    fd.set("cash_account_id", r.tenders[0].channel.accountId as string);
    channelRef = r.tenders[0].reference;
  }
  if (cashMoves && !str(fd, "cash_account_id")) {
    return { error: "Choose which cash or bank account to use" };
  }

  const input = {
    companyId: co,
    ...fxFields(fd),
    partnerId: str(fd, "partner_id"),
    docDate: str(fd, "doc_date"),
    cashAccountId: str(fd, "cash_account_id"),
    cashPartnerId: hundiAgentId || null,
    reference: str(fd, "reference") || null,
    memo: str(fd, "memo") || null,
    // Blank means "follow the invoices being settled", which postSettlement
    // resolves. Only worth setting when a payment spans branches, or when the
    // cash leaves a different branch from the one that raised the bill.
    locationId: str(fd, "location_id") || null,
    allocations: advance > 0 ? [] : allocations,
    advance,
    withheld,
    withheldReference: str(fd, "wht_reference") || null,
  };

  const result = await postOnce(co, attemptKey(fd), async (tx) => {
    // Advances first, oldest advance against the bills in the order given,
    // then the new money for whatever is left. One transaction: a payment
    // that fails takes the applications back with it.
    let firstApplied: { id: string; docNo: string } | null = null;
    if (advanceUse.length > 0) {
      const ids = advanceUse.map((u) => u.invoiceId);
      const [{ cur }] = await tx`select coalesce(max(currency), 'MMK') as cur from document where id = any(${ids}) and company_id = ${co}`;
      const pool = (await tx`
        select payment_id, (case when currency = 'MMK' then available else fc_available end)::float as left
          from v_partner_advance
         where company_id = ${co} and partner_id = ${input.partnerId} and currency = ${cur}
           and doc_type = ${kind === "pay" ? "SUPPLIER_PAYMENT" : "CUSTOMER_RECEIPT"} and ${notForRepair(tx as never)}
         order by doc_date, doc_no`) as unknown as { payment_id: string; left: number }[];
      // ponytail: one application document per bill, each a few round trips
      // inside this transaction — fine for the dozens of bills a payment
      // settles; batch into one multi-invoice application if it ever is hundreds.
      for (const use of advanceUse) {
        let need = use.amount;
        const from: { paymentId: string; amount: number }[] = [];
        for (const a of pool) {
          if (need <= 0.00005) break;
          const take = Math.min(a.left, need);
          if (take <= 0.00005) continue;
          from.push({ paymentId: a.payment_id, amount: Math.round(take * 10000) / 10000 });
          a.left -= take; need -= take;
        }
        if (need > 0.005) throw new Error("There is not that much advance left on account. Reload the page and try again.");
        const applied = await applyAdvance({ companyId: co, invoiceId: use.invoiceId, allocations: from, docDate: input.docDate }, tx);
        firstApplied ??= applied;
      }
    }
    if (!cashMoves) return firstApplied!;
    const post = (x: typeof input) => (kind === "pay" ? postSupplierPayment(x, tx) : postCustomerReceipt(x, tx));
    const stamp = async (id: string) => { if (channelId) await stampReceipt(tx as never, id, channelId, channelRef, (await requireUser()).id); };
    const posted = input.allocations.length > 0 || advance > 0 ? await post(input) : null;
    if (posted) await stamp(posted.id);
    if (leftover > 0) {
      // An advance has no invoice to follow: it is taken where the settled
      // invoices were, unless a branch was chosen.
      let where = input.locationId;
      if (!where && allocations[0]) {
        const [inv] = await tx`select location_id from document where id = ${allocations[0].invoiceId} and company_id = ${co}`;
        where = (inv?.location_id as string) ?? null;
      }
      if (!where) throw new Error("Choose which branch is taking this money: the part kept as an advance has no invoice to follow");
      const adv = await post({ ...input, locationId: where, allocations: [], advance: leftover, withheld: 0,
        memo: input.memo ?? (posted ? `Paid over ${posted.docNo}: kept as an advance` : null) });
      await stamp(adv.id);
      return posted ?? adv;
    }
    return posted!;
  });

  return { id: result.id, docNo: result.docNo };
}

export async function createSupplierPayment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let docId: string;
  let toastMsg = "Payment posted";
  try {
    const r = await settle(fd, "pay");
    if ("error" in r) return { error: r.error };
    docId = r.id;
    toastMsg = `Payment ${r.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/payables");
  revalidatePath("/documents");
  revalidatePath("/ledger");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

export async function createCustomerReceipt(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("sales.post");
  let docId: string;
  let toastMsg = "Receipt posted";
  try {
    const r = await settle(fd, "receive");
    if ("error" in r) return { error: r.error };
    docId = r.id;
    toastMsg = `Receipt ${r.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/");
  revalidatePath("/receivables");
  revalidatePath("/documents");
  revalidatePath("/ledger");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

/** Open invoices for one partner, for the settlement screens. */
export async function getSettlementData(kind: "pay" | "receive") {
  await requireUser();
  const co = await companyId();
  // Invoices of the person's own branch only, unless they may see every branch.
  const locs = await seenLocations();
  const docType = kind === "pay" ? "PURCHASE_INVOICE" : "SALES_INVOICE";
  const role = kind === "pay" ? "is_supplier" : "is_customer";

  const [partners, invoices, cashAccounts] = await Promise.all([
    kind === "pay"
      ? sql`select id, code, name, currency from business_partner
             where company_id = ${co} and is_supplier and is_active order by code`
      : sql`select id, code, name from business_partner
             where company_id = ${co} and is_customer and is_active order by code`,
    sql`select s.document_id, s.doc_no, s.partner_id, s.posting_date, s.due_date,
                s.gross_total, s.paid, s.outstanding, s.payment_status, s.days_overdue,
                -- A bill owed in yuan is paid in yuan: its own currency, the
                -- rate it is carried at, and what is left in that currency.
                coalesce(o.currency, 'MMK') as currency,
                coalesce(o.exchange_rate, 1)::float as exchange_rate,
                coalesce(o.fc_outstanding, s.outstanding)::float as fc_outstanding,
                -- Of what is paid, how much came from an advance applied to it.
                coalesce(adv.adv, 0)::float as adv_applied,
                -- A balance brought in at the opening, with the number from the old books.
                d.opening_batch_id is not null as opening, d.reference
           from v_invoice_status s
           join document d on d.id = s.document_id
           left join v_open_item o on o.document_id = s.document_id
           left join ${advAppliedByInvoice(co)} adv on adv.invoice_id = s.document_id
          where s.company_id = ${co} and s.doc_type = ${docType} and s.outstanding <> 0
            ${locs ? sql`and s.document_id in (select id from document where location_id = any(${locs}))` : sql``}
          order by s.due_date nulls last, s.posting_date`,
    // Foreign cash with what it holds (0249), so a yuan bill is paid from Yuan Cash by default.
    sql`select a.id, a.code, a.name, a.currency,
               case when a.currency is not null then
                 (select coalesce(sum(jl.amount), 0) from journal_line jl
                   where jl.account_id = a.id and jl.currency = a.currency) end::float as held,
               case when a.currency is not null then
                 (select coalesce(sum(jl.base_amount), 0) from journal_line jl
                   where jl.account_id = a.id) end::float as cost
          from account a
         where a.company_id = ${co} and a.is_cash_account and a.is_active order by a.code`,
  ]);
  // Money already paid or taken on account, oldest first: the pay screen
  // offers it against the bills before any new money moves.
  const advances = await sql`
    select payment_id, partner_id, doc_no, to_char(doc_date, 'YYYY-MM-DD') as doc_date, currency,
           (case when currency = 'MMK' then available else fc_available end)::float as available
      from v_partner_advance
     where company_id = ${co} and doc_type = ${kind === "pay" ? "SUPPLIER_PAYMENT" : "CUSTOMER_RECEIPT"} and ${notForRepair(sql)}
       ${locs ? sql`and location_id = any(${locs})` : sql``}
     order by doc_date, doc_no`;

  return { partners, invoices, cashAccounts, role, advances, fx: await fxOptions(co) };
}

// ------------------------------------------------------ finance vouchers --

function parseVoucherLines(fd: FormData): VoucherLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the voucher lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the voucher lines");

  return parsed
    .map((l: any) => ({
      accountId: String(l.accountId ?? ""),
      amount: Number(l.amount),
      memo: l.memo ? String(l.memo) : null,
      partnerId: /^[0-9a-f-]{36}$/i.test(String(l.partnerId ?? "")) ? String(l.partnerId) : null,
    }))
    .filter((l) => l.accountId && Number.isFinite(l.amount) && l.amount !== 0);
}

/**
 * Which branch a manual posting happened at.
 *
 * Money moves somewhere. A ledger line with no branch is real activity
 * belonging to none of them: it lands in the company total and in no branch
 * view, so adding the branches up never reaches the company figure and the
 * reports look broken rather than incomplete. The forms ask; this is what
 * stops it arriving without one anyway, since a required attribute is a
 * client-side courtesy and not a rule.
 *
 * A company with exactly one branch is never asked a question with one
 * answer — it is filled in here instead.
 *
 * Returns the branch id, or the error result the caller should return.
 */
async function resolveBranch(
  co: string,
  given: string,
  msg: { none: string; choose: string }
): Promise<string | { error: string }> {
  if (given) return given;
  const branches = await sql`
    select id from location
     where company_id = ${co} and parent_id is null and is_active
     order by code`;
  if (branches.length === 0) return { error: msg.none };
  if (branches.length > 1) return { error: msg.choose };
  return branches[0].id as string;
}

async function postVoucherFrom(
  fd: FormData,
  kind: "cash" | "bank" | "journal"
): Promise<{ error: string } | { id: string; docNo: string }> {
  const co = await companyId();
  const lines = parseVoucherLines(fd);

  if (lines.length < 2) {
    return { error: "A voucher needs at least two lines that balance" };
  }

  const locationId = await resolveBranch(co, str(fd, "location_id"), {
    none: "Set up a branch before posting a voucher",
    choose: "Choose the branch this voucher happened at",
  });
  if (typeof locationId !== "string") return locationId;
  await assertMyBranch(locationId);

  // A person only on Other Receivables or Other Payables (0290); the posting
  // checks they are Non-trade. One person on the voucher is the voucher's partner.
  const nt = await nonTradeAccounts(sql, co);
  for (const l of lines) if (l.accountId !== nt.receivable && l.accountId !== nt.payable) l.partnerId = null;
  const persons = [...new Set(lines.map((l) => l.partnerId).filter(Boolean))];
  const input = {
    companyId: co,
    docDate: str(fd, "doc_date"),
    memo: str(fd, "memo") || null,
    reference: str(fd, "reference") || null,
    locationId,
    lines,
    partnerId: persons.length === 1 ? persons[0] : null,
  };

  // A journal voucher may be a period-end adjustment (accrual, deferral,
  // prepaid write-off); the trial balance shows it apart. Cash and bank
  // vouchers move money and are routine.
  const adjusting = kind !== "cash" && kind !== "bank" && fd.get("is_adjusting") !== null;
  const r = await postOnce(co, attemptKey(fd), async (tx) => {
    const posted = await (kind === "cash" ? postCashVoucher(input, tx)
      : kind === "bank" ? postBankVoucher(input, tx)
      : postJournalVoucher(input, tx));
    if (adjusting) await tx`update document set is_adjusting = true where id = ${posted.id}`;
    return posted;
  });

  return { id: r.id, docNo: r.docNo };
}

/**
 * Link goods that have already arrived to the order they answered.
 *
 * The repair for a receipt that named an invoice, or named nothing: the order
 * behind it stays at zero received and goes overdue with the stock on the
 * shelf. This changes what the order says it is owed, and nothing else — no
 * stock moves, no journal is written, no invoice or payment is touched. The
 * engine checks every allocation against what the order still expects and
 * what the receipt has not already given away.
 */
export async function linkReceiptToOrder(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    const raw = String(fd.get("allocations") ?? "[]");
    let parsed: { fulfilmentLineId: string; orderLineId: string; qty: number }[];
    try { parsed = JSON.parse(raw); } catch { return { error: "Could not read the allocation" }; }

    const lines = (Array.isArray(parsed) ? parsed : [])
      .map((l) => ({
        fulfilmentLineId: String(l.fulfilmentLineId ?? ""),
        orderLineId: String(l.orderLineId ?? ""),
        qty: Number(l.qty),
      }))
      .filter((l) => l.fulfilmentLineId && l.orderLineId && l.qty > 0);
    if (lines.length === 0) return { error: "Choose an order line and a quantity" };

    await linkFulfilmentToOrder({
      companyId: co,
      lines,
      reason: str(fd, "reason") || null,
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents", "layout");
  revalidatePath("/purchases/orders");
  revalidatePath("/sales/orders");
  revalidatePath("/purchases/receive");
  revalidatePath("/");
  return { ok: true } as ActionResult;
}

/** The remainder is not coming — a different statement from "it arrived". */
export async function closeOrderAction(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    const documentId = str(fd, "document_id");
    const reason = str(fd, "reason");
    if (!documentId) return { error: "No order named" };
    if (!reason.trim()) return { error: "Say why the rest is not expected" };
    // What the panel had on screen when the button was pressed. The engine
    // checks its own reading against these and refuses if the order moved in
    // between, so a confirmation never promises one thing and records another.
    const saw = fd.get("saw_outstanding") === null ? null : {
      fulfilled: num(fd, "saw_fulfilled"),
      outstanding: num(fd, "saw_outstanding"),
    };
    if (fd.get("reopen") !== null) {
      await reopenOrder({ companyId: co, documentId, reason, saw });
    } else {
      await closeOrderRemaining({ companyId: co, documentId, reason, saw });
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents", "layout");
  revalidatePath("/purchases/orders");
  revalidatePath("/sales/orders");
  revalidatePath("/");
  return { ok: true } as ActionResult;
}

export type PreviewResult =
  | { error: string }
  | { ok: true; plan: AmendmentPlan; fingerprint: string };

/**
 * What the confirmation returns when the world moved under it: the plan as it
 * is now, for the reader to look at before deciding again.
 */
export type CorrectionResult =
  | ActionResult
  | { stale: true; plan: AmendmentPlan; fingerprint: string };

/**
 * The corrected order, assembled once.
 *
 * Built here rather than twice, because the preview and the confirmation have
 * to be posting the same thing. Two builders drift, and a preview that shows a
 * figure the confirmation does not post is worse than no preview.
 */
async function orderCorrection(co: string, fd: FormData) {
  const documentId = str(fd, "document_id");
  const [order] = await sql`
    select partner_id, location_id,
           to_char(doc_date, 'YYYY-MM-DD') as doc_date,
           to_char(due_date, 'YYYY-MM-DD') as due_date,
           memo, reference
      from document where id = ${documentId} and company_id = ${co}`;
  if (!order) throw new Error("That order no longer exists");

  const edits = correctionLines(fd);
  if (edits.length === 0) throw new Error("An order needs at least one line");

  return {
    documentId,
    order: {
      companyId: co,
      partnerId: order.partner_id as string,
      locationId: order.location_id as string,
      docDate: order.doc_date as string,
      dueDate: (order.due_date as string) ?? null,
      memo: order.memo as string | null,
      reference: order.reference as string | null,
      lines: await correctedLines(documentId, edits),
    },
  };
}

/** The corrected invoice, assembled once — same reason as above. */
async function invoiceCorrection(co: string, fd: FormData) {
  const documentId = str(fd, "document_id");
  const [inv] = await sql`
    select doc_type, partner_id, location_id, source_document_id, to_deliver,
           salesman_id, payment_type, delivery_fee, voucher_discount_amount,
           to_char(doc_date, 'YYYY-MM-DD') as doc_date,
           to_char(due_date, 'YYYY-MM-DD') as due_date,
           memo, reference, negative_stock_confirmed, negative_stock_reason
      from document where id = ${documentId} and company_id = ${co}`;
  if (!inv) throw new Error("That invoice no longer exists");

  const edits = correctionLines(fd);
  if (edits.length === 0) throw new Error("An invoice needs at least one line");

  /* Offers, the member discount and points (0271) carry into the corrected
     version only where the original had them: an invoice from before them,
     or one that never had any, is corrected as it was priced. */
  const [perk] = inv.doc_type === "SALES_INVOICE" ? await sql`
    select exists (select 1 from document_line l where l.document_id = ${documentId}
                    and (l.promotion_id is not null or l.offer_discount_amount <> 0 or l.member_discount_amount <> 0)) as priced,
           exists (select 1 from document v join journal_line jl on jl.journal_entry_id = v.journal_entry_id
                    where v.lifecycle_owner_id = ${documentId} and v.doc_type = 'JOURNAL_VOUCHER'
                      and jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING')) as points` : [null];

  // Whatever it was raised from, it stays raised from — the correction is
  // about price, not about which goods it bills. The source keeps GR/IR
  // clearing against the same receipt or delivery it always did.
  const [src] = inv.source_document_id
    ? await sql`select doc_type from document where id = ${inv.source_document_id}`
    : [null];

  return {
    documentId,
    invoice: {
      companyId: co,
      partnerId: inv.partner_id as string,
      locationId: inv.location_id as string,
      docDate: inv.doc_date as string,
      dueDate: (inv.due_date as string) ?? null,
      memo: inv.memo as string | null,
      reference: inv.reference as string | null,
      toDeliver: !!inv.to_deliver,
      deliveryId: src?.doc_type === "DELIVERY" ? (inv.source_document_id as string) : null,
      goodsReceiptId:
        src?.doc_type === "GOODS_RECEIPT" ? (inv.source_document_id as string) : null,
      salesmanId: (inv.salesman_id as string) ?? null,
      paymentType: (inv.payment_type as "CASH" | "CREDIT" | "COD") ?? undefined,
      // The charge for carrying the goods is not revenue on them and is not
      // what is being corrected. Carried across unchanged, or a correction
      // would hand the customer their delivery back for nothing.
      deliveryFee: inv.delivery_fee === null || inv.delivery_fee === undefined
        ? undefined
        : Number(inv.delivery_fee),
      // The voucher as typed, carried like the delivery charge; the form may change it.
      voucherDiscountAmount: fd.has("voucher_discount") ? (num(fd, "voucher_discount") || null)
        : Number(inv.voucher_discount_amount) || null,
      lines: await correctedLines(documentId, edits, await goodsMovedFor(documentId)),
      retailPerks: !!(perk?.priced || perk?.points),
      // The same goods, so the original's "they are physically here" stands
      // (a correction cannot change quantities); without it the corrected
      // version of a sale into negative stock was refused.
      allowNegativeStock: !!inv.negative_stock_confirmed,
      negativeStockReason: inv.negative_stock_reason ?? null,
    },
    earnsPoints: !!perk?.points,
  };
}

/**
 * What correcting this order would change — read-only, for the screen that
 * asks before doing it.
 *
 * Returned rather than rendered so the confirmation can show the real
 * consequence: the order's own total before and after, which invoices inherit
 * from it, what each of those would become, and which of them cannot be
 * carried because something has settled against it.
 */
export async function previewOrderCorrection(
  _prev: unknown, fd: FormData,
): Promise<PreviewResult> {
  await requirePermission("documents.void");
  try {
    const co = await companyId();
    const { documentId, order } = await orderCorrection(co, fd);
    const plan = await planOrderAmendment({
      companyId: co, documentId, order, reason: str(fd, "reason"),
    });
    return {
      ok: true,
      plan,
      fingerprint: amendmentFingerprint(plan),
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * What the document already said, with the edit laid over it.
 *
 * A correction changes a quantity or a price. It does not change the discount
 * that was agreed, the reason goods were given free, which receipt line a bill
 * settles, or anything else the line carries — but rebuilding a line from an
 * item and a price silently drops all of it, so a corrected invoice quietly
 * lost a 10% discount and billed the customer more than the original did.
 * That is the opposite of what correcting is for.
 *
 * So the stored line is the starting point and the edit is applied to it. A
 * line the form did not send is one the user removed, and is dropped; a line
 * it sent that no longer exists is ignored rather than invented.
 */
async function correctedLines(
  documentId: string,
  edits: { lineId: string | null; itemId: string; qty: number; unitPrice: number; uomId?: string | null }[],
  /** Goods that already moved were counted in their unit: only the price is open. */
  unitsSettled = false,
) {
  const stored = await sql`
    select id, item_id, entered_uom_id, (select base_uom_id from item i where i.id = document_line.item_id) as base_uom_id,
           coalesce(nullif(conversion_factor, 0), 1)::float as factor,
           -- Whether its pack is still the size it was then; if not, the line is restated in pieces.
           (coalesce(conversion_factor, 1) = 1 or exists (select 1 from v_item_pack pk where pk.item_id = document_line.item_id
              and pk.uom_id = document_line.entered_uom_id and pk.factor = document_line.conversion_factor)) as same_pack,
           discount_pct, foc_reason_id, promotion_id,
           source_line_id, is_consignment, batch_no, expiry_date
      from document_line where document_id = ${documentId} order by line_no`;

  // Consigned goods are somebody else's until they sell, and which consignor's
  // is recorded in the consumption rather than on the line. Re-posting the
  // line without it would settle the sale against owned stock and quietly
  // change whose goods were sold, so this refuses rather than guesses.
  if ((stored as Record<string, unknown>[]).some((l) => l.is_consignment)) {
    // No route is offered because none is correct yet. Voiding is not blocked
    // — a consigned line writes no stock movement, so the void guards never
    // fire — but nothing releases consignment_lot_consumption on the way out,
    // so the consignor's goods would stay drawn down against a document that
    // no longer exists. Pointing somebody at that would be worse than saying
    // it cannot be done.
    throw new Error(
      "This document sells consigned goods, which cannot be corrected yet: the " +
      "correction would have to restate whose goods were sold. Voiding it will " +
      "not help either — the consignor's stock stays drawn down. Leave it and " +
      "record the difference separately until consignment corrections are built."
    );
  }

  const byId = new Map(
    (stored as Record<string, unknown>[]).map((l) => [String(l.id), l]));

  return edits
    .map((e) => {
      const was = e.lineId ? byId.get(e.lineId) : undefined;
      const own = was && { uomId: (was.entered_uom_id as string) ?? null, baseUomId: was.base_uom_id as string, factor: Number(was.factor), samePack: !!was.same_pack };
      if (unitsSettled && own && e.uomId !== undefined && (e.uomId ?? own.baseUomId) !== (own.uomId ?? own.baseUomId)) {
        throw new Error("These goods have already moved, so their unit cannot be changed here. Return them, or void this invoice and make it again.");
      }
      return {
        itemId: e.itemId,
        ...correctedUnit(own, e),
        discountPct: was ? Number(was.discount_pct ?? 0) : 0,
        focReasonId: was ? ((was.foc_reason_id as string) ?? null) : null,
        // A free item under an offer stays claimed under it (0271).
        promotionId: was && was.foc_reason_id ? ((was.promotion_id as string) ?? null) : null,
        sourceLineId: was ? ((was.source_line_id as string) ?? null) : null,
        // Which line this one replaces. The form has always sent it and this
        // has always thrown it away, leaving everything downstream to infer
        // the pairing from the item or the position — wrong the moment one
        // item sits on two lines, or a line is inserted.
        supersedesLineId: was ? String(was.id) : null,
      };
    });
}

/**
 * The key this submission carries, if any.
 *
 * Generated by the form when it mounts, so a double-click, a browser
 * resending a request it could not confirm, or a platform retry all carry the
 * same one — and a deliberately new document is a new form and a new key.
 */
function attemptKey(fd: FormData): string | null {
  const k = str(fd, "idempotency_key");
  return k && k.length <= 100 ? k : null;
}

/** The edited lines, as the correction form sends them. */
function correctionLines(fd: FormData) {
  let parsed: { lineId?: string; itemId?: string; qty?: number; unitPrice?: number; uomId?: string | null }[];
  try {
    parsed = JSON.parse(String(fd.get("lines") ?? "[]"));
  } catch {
    throw new Error("Could not read the corrected lines");
  }
  return parsed
    .map((l) => ({
      lineId: l.lineId ? String(l.lineId) : null,
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      unitPrice: Number(l.unitPrice ?? 0),
      uomId: l.uomId === undefined ? undefined : l.uomId ? String(l.uomId) : null,
    }))
    .filter((l) => l.itemId && Number.isFinite(l.qty) && l.qty > 0);
}

/**
 * Correct a posted order, and everything that inherited from it.
 *
 * One confirmation, one transaction: the order becomes its next version, the
 * invoices raised through it become theirs, and the accounts follow. If any
 * part is blocked — a payment against one of those invoices — nothing moves
 * and the message names the document in the way.
 */
async function correctOrderInner(
  _prev: unknown, fd: FormData,
): Promise<CorrectionResult> {
  await requirePermission("documents.void");
  let landOn: string;
  const co = await companyId();
  const reason = str(fd, "reason");
  if (!reason.trim()) return { error: "Say why this is being corrected" };

  try {
    const { documentId, order } = await orderCorrection(co, fd);

    // A retry of a confirmation that already went through is handed what it
    // did, before anything compares plans: by now the order is on its next
    // version, and that is this retry's own doing.
    //
    // Only the destination is decided here. Redirecting from inside this
    // block would be caught by the catch below — a Next redirect is thrown,
    // not returned — and the reader would be shown an error for a correction
    // that had worked.
    const replayed = await alreadyPosted(co, attemptKey(fd));

    if (replayed) {
      landOn = replayed.id;
    } else {
      // What the reader was shown, checked against what the correction
      // actually does — inside the transaction that does it, so there is no
      // window between the two and no second run of the whole thing.
      const shown = str(fd, "fingerprint") || null;

      // A correction is a posting too: a resent confirmation must not correct
      // the same order twice, each version chaining onto the last.
      //
      // Read as `id`, which every answer carries. A duplicate is answered
      // from the recorded attempt and has no replacementId of its own —
      // destructuring that sent the reader to /documents/undefined, on the
      // one path this was written to make reliable.
      const posted = await postOnce(co, attemptKey(fd), async (tx) => {
        const done = await amendOrder(
          { companyId: co, documentId, reason, cascade: true, order, expect: shown }, tx);
        return { ...done, id: done.replacementId, docNo: done.docNo ?? "" };
      });

      // The reader is sent to the version that now stands, not the one they
      // were reading — which the correction has just retired. Landing back on
      // v1 shows the old figure under a "Superseded" banner and reads as
      // though the correction had not taken.
      landOn = posted.id;
    }
  } catch (e) {
    // Not an error: the world moved, nothing was posted, and the reader gets
    // the revised plan to look at before deciding again.
    if (e instanceof StalePlan) {
      const again = await orderCorrection(co, fd);
      const now = await planOrderAmendment({
        companyId: co, documentId: again.documentId, order: again.order, reason });
      return { stale: true, plan: now, fingerprint: amendmentFingerprint(now) };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents", "layout");
  revalidatePath("/purchases/orders");
  revalidatePath("/sales/orders");
  revalidatePath("/");
  redirectWithToast(`/documents/${landOn}`, "Correction posted");
}

/**
 * What correcting this invoice would change.
 *
 * Shorter than the order's plan by nature: an invoice raised outside an order
 * carries nothing downstream that inherits from it, so the only questions are
 * what its total becomes and whether anything has settled against it.
 */
export async function previewInvoiceCorrection(
  _prev: unknown, fd: FormData,
): Promise<PreviewResult> {
  await requirePermission("documents.void");
  try {
    const co = await companyId();
    const { documentId, invoice } = await invoiceCorrection(co, fd);
    const plan = await planInvoiceAmendment({
      companyId: co, documentId, invoice: invoice as never, reason: str(fd, "reason"),
    });
    return {
      ok: true,
      plan,
      fingerprint: amendmentFingerprint(plan),
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Correct an invoice that was raised on its own.
 *
 * The tester's second workflow. An invoice with an order behind it is
 * corrected at the order — that is where the price was agreed, and editing
 * the bill alone would leave the two disagreeing with nothing recording which
 * is right. An invoice raised directly agreed its price here, so here is
 * where it is corrected.
 */
/**
 * Correct a voucher — cash, bank or journal.
 *
 * The date and the branch are the original's and are not offered for editing.
 * Moving a correction to another date would put the reversal and its
 * replacement in different periods, which is a different operation from
 * fixing a figure and should not be reachable by accident; the branch decides
 * which books carry it, and changing it silently would move money between
 * branches under the same document number.
 */
async function correctVoucherInner(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("documents.void");
  let landOn: string;
  try {
    const co = await companyId();
    const documentId = str(fd, "document_id");
    if (!documentId) return { error: "No voucher given" };
    const reason = str(fd, "reason");
    if (!reason.trim()) return { error: "Say why this is being corrected" };

    const lines = parseVoucherLines(fd);
    if (lines.length < 2) return { error: "A voucher needs at least two lines that balance" };
    const net = lines.reduce((t, l) => t + l.amount, 0);
    if (Math.abs(net) > 0.0001) {
      return { error: `Debits and credits differ by ${Math.abs(net).toLocaleString()}` };
    }
    // The person stays only on a line still on Other Receivables or Other Payables (0290).
    const nt = await nonTradeAccounts(sql, co);
    for (const l of lines) if (l.accountId !== nt.receivable && l.accountId !== nt.payable) l.partnerId = null;

    const [orig] = await sql`
      select to_char(doc_date, 'YYYY-MM-DD') as doc_date, location_id, reference
        from document where id = ${documentId} and company_id = ${co}`;
    if (!orig) return { error: "That voucher no longer exists" };

    const posted = await postOnce(co, attemptKey(fd), (tx) =>
      amendVoucher({
        companyId: co,
        documentId,
        reason,
        voucher: {
          docDate: String(orig.doc_date),
          locationId: (orig.location_id as string) ?? null,
          memo: str(fd, "memo") || null,
          reference: str(fd, "reference") || (orig.reference as string) || null,
          lines,
        },
      }, tx).then((done) => ({ ...done, id: done.replacementId, docNo: done.docNo ?? "" })));
    landOn = posted.id;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath("/documents", "layout");
  redirectWithToast(`/documents/${landOn}`, "Correction posted");
}

/**
 * Correct a receipt or a payment — in practice, move it to the right invoice.
 *
 * The date, the branch and the partner are the original's. A correction that
 * changed the partner would be a different payment from a different person
 * wearing this one's number, and moving the date would split the reversal and
 * its replacement across periods.
 */
async function correctSettlementInner(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("documents.void");
  let landOn: string;
  try {
    const co = await companyId();
    const documentId = str(fd, "document_id");
    if (!documentId) return { error: "No receipt given" };
    const reason = str(fd, "reason");
    if (!reason.trim()) return { error: "Say why this is being corrected" };

    const allocations = parseAllocations(fd);
    if (allocations.length === 0) {
      return { error: "Put the money against at least one invoice" };
    }

    const [orig] = await sql`
      select partner_id, location_id, reference,
             to_char(doc_date, 'YYYY-MM-DD') as doc_date
        from document where id = ${documentId} and company_id = ${co}`;
    if (!orig) return { error: "That document no longer exists" };

    // Paid by a hundi agent: corrected through the same agent, whatever the form sent (0282).
    const money = await settlementMoneySide(documentId);
    const posted = await postOnce(co, attemptKey(fd), (tx) =>
      amendSettlement({
        companyId: co,
        documentId,
        reason,
        settlement: {
          partnerId: orig.partner_id as string,
          docDate: String(orig.doc_date),
          cashAccountId: money?.agentId ? money.accountId : str(fd, "cash_account_id"),
          cashPartnerId: money?.agentId ?? null,
          locationId: (orig.location_id as string) ?? null,
          memo: str(fd, "memo") || null,
          reference: (orig.reference as string) ?? null,
          allocations,
          // The tax the customer kept back stays as it was (0292).
          withheld: money?.withheld ?? 0,
          withheldReference: money?.withheldReference ?? null,
        },
      }, tx).then((done) => ({ ...done, id: done.replacementId, docNo: done.docNo ?? "" })));
    landOn = posted.id;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath("/documents", "layout");
  revalidatePath("/receivables");
  revalidatePath("/payables");
  redirectWithToast(`/documents/${landOn}`, "Correction posted");
}

async function correctInvoiceInner(
  _prev: unknown, fd: FormData,
): Promise<CorrectionResult> {
  await requirePermission("documents.void");
  let landOn: string;
  try {
    const co = await companyId();
    const reason = str(fd, "reason");
    if (!reason.trim()) return { error: "Say why this is being corrected" };

    const { documentId, invoice, earnsPoints } = await invoiceCorrection(co, fd);

    // A retry of the confirmation that already went through. Asked before the
    // staleness check, because that check compares what the reader was shown
    // against what the document says now — and what it says now is the result
    // of the correction this retry is repeating. Left in the other order, a
    // resent confirmation is told it is out of date rather than handed what
    // it did.
    //
    // Only the destination is decided here: a Next redirect is thrown, not
    // returned, so redirecting from inside this block would be caught below
    // and shown to the reader as a failure of a correction that worked.
    const replayed = await alreadyPosted(co, attemptKey(fd));

    if (replayed) {
      landOn = replayed.id;
    } else {
      const shown = str(fd, "fingerprint");
      if (shown) {
        const now = await planInvoiceAmendment({
          companyId: co, documentId, invoice: invoice as never, reason,
        });
        const fingerprint = amendmentFingerprint(now);
        if (fingerprint !== shown) {
          return { stale: true, plan: now, fingerprint };
        }
      }

      // Read as `id`: a duplicate is answered from the recorded attempt and
      // carries no replacementId of its own.
      const posted = await postOnce(co, attemptKey(fd), async (tx) => {
        // Billed to go later, a correction may raise what is billed: the extra has to be here and free like any other sale.
        const more = !invoice.toDeliver ? [] : await tx`
          select l.item_id as "itemId", (sum(l.qty * coalesce(p.factor, 1))
                 - coalesce((select sum(o.base_qty) from document_line o where o.document_id = ${documentId} and o.item_id = l.item_id), 0))::float as qty
            from jsonb_to_recordset(${tx.json(invoice.lines.map((l) => ({ item_id: l.itemId, qty: l.qty, uom_id: l.uomId ?? null })) as never)}) as l(item_id uuid, qty numeric, uom_id uuid)
            left join v_item_pack p on p.item_id = l.item_id and p.uom_id = l.uom_id
           group by l.item_id having sum(l.qty * coalesce(p.factor, 1))
                 > coalesce((select sum(o.base_qty) from document_line o where o.document_id = ${documentId} and o.item_id = l.item_id), 0) + 0.0001`;
        const held = more.length ? await reservedProblem(tx, co, invoice.locationId, more as unknown as { itemId: string; qty: number }[]) : null;
        if (held) throw new Error(held);
        const done = await amendInvoice(
          { companyId: co, documentId, reason, invoice: invoice as never }, tx);
        // The void took the original's points back; the corrected version earns its own (0271).
        if (earnsPoints && done.replacementId) {
          const [pd] = await tx`select gross_total::float as total, doc_no from document where id = ${done.replacementId}`;
          await earnPoints(tx as never, { companyId: co, partnerId: invoice.partnerId, saleId: done.replacementId,
            docNo: pd.doc_no, docDate: invoice.docDate, locationId: invoice.locationId, base: pd.total });
        }
        return { ...done, id: done.replacementId, docNo: done.docNo ?? "" };
      });
      landOn = posted.id;
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents", "layout");
  revalidatePath("/sales/invoices");
  revalidatePath("/purchases/invoices");
  revalidatePath("/");
  redirectWithToast(`/documents/${landOn}`, "Correction posted");
}
/**
 * Put money already received against this invoice.
 *
 * No cash moves — the money came in when the advance was taken. All this does
 * is stop it being owed back and start it settling a bill, which is the whole
 * reason it exists: somebody who took a deposit and then invoiced the goods is
 * otherwise one keystroke from recording the same money twice.
 */
export async function applyAdvanceAction(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("sales.post");
  let invoiceId: string;
  try {
    const co = await companyId();
    invoiceId = str(fd, "invoice_id");
    if (!invoiceId) return { error: "Which invoice is this for?" };

    let parsed: { paymentId?: string; amount?: number }[];
    try {
      parsed = JSON.parse(String(fd.get("allocations") ?? "[]"));
    } catch {
      return { error: "Could not read which advances to apply" };
    }
    const allocations = parsed
      .map((a) => ({ paymentId: String(a.paymentId ?? ""), amount: Number(a.amount) }))
      .filter((a) => a.paymentId && Number.isFinite(a.amount) && a.amount > 0);
    if (allocations.length === 0) return { error: "Choose an advance to apply" };

    await applyAdvance({
      companyId: co,
      invoiceId,
      allocations,
      docDate: todayLocal(),
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/documents", "layout");
  revalidatePath("/receivables");
  revalidatePath("/payables");
  revalidatePath("/");
  redirectWithToast(`/documents/${invoiceId}`, "Advance applied");
}

function financeRevalidate() {
  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/ledger");
  revalidatePath("/finance/cash-detail");
  revalidatePath("/finance/bank-detail");
}

export async function createCashVoucher(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let id: string;
  let toastMsg = "Cash voucher posted";
  try {
    const r = await postVoucherFrom(fd, "cash");
    if ("error" in r) return { error: r.error };
    id = r.id;
    toastMsg = `Voucher ${r.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  redirectWithToast(`/documents/${id}`, toastMsg);
}

export async function createBankVoucher(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let id: string;
  let toastMsg = "Bank voucher posted";
  let back: string | null = null;
  try {
    const co = await companyId();
    // Raised from a bank statement line the books had never seen (a charge,
    // an unannounced transfer): checked before posting, matched after.
    const stlId = str(fd, "statement_line_id");
    const [stl] = stlId ? await sql`
      select l.id, l.statement_id, l.status, s.account_id from bank_statement_line l
        join bank_statement s on s.id = l.statement_id
       where l.id = ${stlId} and s.company_id = ${co} and s.status = 'OPEN'` : [];
    if (stlId && (!stl || stl.status !== "UNMATCHED")) {
      return { error: "That statement line is already matched or set aside, or its statement is reconciled" };
    }
    const r = await postVoucherFrom(fd, "bank");
    if ("error" in r) return { error: r.error };
    id = r.id;
    toastMsg = `Voucher ${r.docNo} posted`;
    if (stl) {
      back = `/finance/bank-reconciliation/${stl.statement_id}`;
      const bankLines = await sql`
        select jl.id from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id
         where d.id = ${id} and jl.account_id = ${stl.account_id}`;
      if (bankLines.length === 1) {
        await sql.begin(async (tx) => {
          await tx`select id from bank_statement where id = ${stl.statement_id} for update`;
          await tx`insert into bank_reconciliation_match (company_id, statement_line_id, journal_line_id, note)
                   values (${co}, ${stl.id}, ${bankLines[0].id}, ${`Raised from the statement: ${r.docNo}`})`;
          await tx`update bank_statement_line set status = 'MATCHED', ignore_reason = null where id = ${stl.id}`;
        });
        toastMsg = `Voucher ${r.docNo} posted and matched`;
      } else {
        toastMsg = `Voucher ${r.docNo} posted on another account: match it by hand`;
      }
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  redirectWithToast(back ?? `/documents/${id}`, toastMsg);
}

export async function createJournalVoucher(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let id: string;
  let toastMsg = "Journal voucher posted";
  try {
    const r = await postVoucherFrom(fd, "journal");
    if ("error" in r) return { error: r.error };
    id = r.id;
    toastMsg = `Voucher ${r.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  redirectWithToast(`/documents/${id}`, toastMsg);
}

export async function createCashTransfer(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let id: string;
  let toastMsg = "Transfer posted";
  try {
    const co = await companyId();
    const from = str(fd, "from_account_id");
    const to = str(fd, "to_account_id");
    const amount = num(fd, "amount");
    // An exchange (0249): the foreign money bought, sold or moved, and any fee
    // the bank kept. The engine checks the combination against the accounts.
    const fcAmount = num(fd, "fc_amount");
    const fee = num(fd, "fee");

    if (!from || !to) return { error: "Choose both accounts" };
    if (from === to) return { error: "Choose two different accounts" };
    if (!(amount > 0) && !(fcAmount > 0)) return { error: "Enter an amount" };

    // Both ends. A transfer whose far end has no branch moves money out of a
    // branch and into the company at large, which is the same hole as a
    // branchless voucher with an extra step.
    const fromLocationId = await resolveBranch(co, str(fd, "from_location_id"), {
      none: "Set up a branch before transferring money",
      choose: "Choose the branch the money is leaving",
    });
    if (typeof fromLocationId !== "string") return fromLocationId;
    // Money may be sent to another branch's till, never taken out of one.
    await assertMyBranch(fromLocationId);
    const toLocationId = await resolveBranch(co, str(fd, "to_location_id"), {
      none: "Set up a branch before transferring money",
      choose: "Choose the branch the money is going to",
    });
    if (typeof toLocationId !== "string") return toLocationId;

    const r = await postOnce(co, attemptKey(fd), (tx) => postCashTransfer({
      companyId: co,
      docDate: str(fd, "doc_date"),
      fromAccountId: from,
      toAccountId: to,
      fromLocationId,
      toLocationId,
      amount,
      fcAmount: fcAmount > 0 ? fcAmount : null,
      fee: fee > 0 ? fee : null,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
    }, tx));
    id = r.id;
    toastMsg = `Transfer ${r.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  redirectWithToast(`/documents/${id}`, toastMsg);
}

export async function createAccountOpening(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let id: string;
  let toastMsg = "Opening balances posted";
  try {
    const co = await companyId();
    const lines = parseVoucherLines(fd);
    if (lines.length === 0) return { error: "Enter at least one opening balance" };

    // The same rule the voucher action enforces, and for a sharper reason:
    // an opening balance with no branch is the figure every later balance is
    // built on, so a branch that opens with nothing never catches up and the
    // branch reports are wrong from day one rather than drifting.
    const locationId = await resolveBranch(co, str(fd, "location_id"), {
      none: "Set up a branch before posting opening balances",
      choose: "Choose the branch these opening balances belong to",
    });
    if (typeof locationId !== "string") return locationId;
    await assertMyBranch(locationId);

    const r = await postAccountOpening({
      companyId: co,
      docDate: str(fd, "doc_date"),
      memo: str(fd, "memo") || null,
      locationId,
      lines: lines.map((l) => ({ accountId: l.accountId, amount: l.amount })),
    });
    id = r.id;
    toastMsg = "Opening balances posted";
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  redirectWithToast(`/documents/${id}`, toastMsg);
}

/** Accounts and locations for the finance voucher screens. */
/**
 * The number the next voucher of this kind will carry, asked of the database
 * rather than spelled out on the page.
 *
 * The five voucher screens each printed a literal prefix — "CV-", "BV-",
 * "JV-" — which stopped being true when numbering moved to type + date +
 * daily sequence in migration 0035. They showed "No. CV-" with no number at
 * all, next to a form that posts P20260905001.
 *
 * Read-only on purpose: fn_peek_document_no takes no lock and consumes
 * nothing, so opening a screen never burns a number.
 */
export async function peekVoucherNo(
  type: "CASH_VOUCHER" | "BANK_VOUCHER" | "JOURNAL_VOUCHER",
  direction?: "IN" | "OUT",
): Promise<string> {
  await requireUser();
  const co = await companyId();
  const [row] = await sql`
    select fn_peek_document_no(${co}, ${type}, fn_shop_today(), ${direction ?? null}) as no`;
  return (row?.no as string) ?? "";
}

export async function getFinanceData() {
  await requirePermission("accounting.view");
  const co = await companyId();

  const [accounts, accountTree, cashAccounts, bankAccounts, branches, costCenters] = await Promise.all([
    sql`select id, code, name, parent_id, account_type, is_control, is_cash_account,
               is_bank_account, subledger, currency, name_my
          from account
         where company_id = ${co} and is_postable and is_active
         order by code`,
    // Every account including the non-postable section headings, which the
    // list above deliberately excludes. Grouping a picker the way the chart
    // groups itself means walking up to the section an account sits under —
    // that is where the finer distinctions live, since the stored
    // account_type has six members and the chart draws eight (a tax payable
    // is a LIABILITY underneath and reads as Tax on screen).
    sql`select id, code, name, parent_id, is_postable from account where company_id = ${co}`,
    // With the currency: foreign cash (0249) is listed in its books but kept out of kyat vouchers.
    sql`select id, code, name, currency from account
         where company_id = ${co} and is_cash_account and not is_bank_account and is_active
         order by code`,
    sql`select id, code, name, currency from account
         where company_id = ${co} and is_bank_account and is_active order by code`,
    // Branches only, not every location. A voucher happens at a branch — a
    // receipt is taken at an office, money is transferred between them — and
    // a warehouse is where stock sits, which is a different question. Listing
    // warehouses under a control labelled "Branch" invited someone to file a
    // cash receipt into a shed.
    sql`select id, code, name from location
         where company_id = ${co} and parent_id is null and is_active order by code`,
    sql`select id, code, name from cost_center
         where company_id = ${co} and is_active order by code`,
  ]);

  // Non-trade people and their two accounts (0290): a voucher line on either names the person.
  const [nonTrade, people] = await Promise.all([nonTradeAccounts(sql, co),
    sql`select id, code, name from business_partner where company_id = ${co} and is_non_trade and is_active order by name`]);
  // A voucher is written at the person's own branch; money may be sent to any.
  return { accounts, accountTree, cashAccounts, bankAccounts,
           branches: await onlyMyLocations(branches as unknown as { id: string }[]),
           allBranches: branches, costCenters,
           nonTrade, people: people as unknown as { id: string; code: string; name: string }[],
           personAccounts: [nonTrade.receivable, nonTrade.payable].filter(Boolean) as string[] };
}

/** Lines at these locations only (a branch's book); the view names its location by code, unique in a company. */
const atLocations = (co: string, locs: string[] | null) =>
  locs ? sql`and location_code in (select code from location where company_id = ${co} and id = any(${locs}))` : sql``;

/** Movements on one account with its running balance (for one branch: that branch's lines, balance run over them alone). */
export async function getAccountLedger(accountId: string, from?: string, to?: string, locs: string[] | null = null) {
  await requirePermission("accounting.view");
  const co = await companyId();
  if (locs) return sql`
    select * from (
      select entry_no, entry_date, memo, source_type, doc_no, doc_type,
             partner_name, location_code, debit, credit,
             sum(base_amount) over (order by entry_date, entry_no rows between unbounded preceding and current row) as running_balance,
             journal_entry_id, source_id
        from v_account_ledger
       where company_id = ${co} and account_id = ${accountId} ${atLocations(co, locs)}
         ${to ? sql`and entry_date <= ${to}::date` : sql``}) x
     ${from ? sql`where entry_date >= ${from}::date` : sql``}
     order by entry_date, entry_no`;
  return sql`
    select entry_no, entry_date, memo, source_type, doc_no, doc_type,
           partner_name, location_code, debit, credit, running_balance,
           -- The ids behind the two numbers on screen. Without them the
           -- entry and document columns were text a reader could see and not
           -- follow, which on a ledger is the one thing they want to do.
           journal_entry_id, source_id
      from v_account_ledger
     where company_id = ${co} and account_id = ${accountId}
       ${from ? sql`and entry_date >= ${from}::date` : sql``}
       ${to ? sql`and entry_date <= ${to}::date` : sql``}
     order by entry_date, entry_no`;
}

/**
 * Every movement across a set of accounts — the cash book read as one list
 * rather than one account at a time.
 *
 * No running balance, deliberately. A balance that ran across two tills
 * would be the sum of things nobody holds together, and the number people
 * check a cash book against is the balance of *an* account. Closing
 * balances are reported per account beside the list instead.
 */
export async function getAccountsLedger(accountIds: string[], from?: string, to?: string, locs: string[] | null = null) {
  await requirePermission("accounting.view");
  const co = await companyId();
  if (accountIds.length === 0) return [];
  return sql`
    select entry_no, entry_date, memo, source_type, doc_no, doc_type,
           partner_name, location_code, debit, credit,
           account_id, account_code, account_name,
           journal_entry_id, source_id
      from v_account_ledger
     where company_id = ${co} and account_id = any(${accountIds}) ${atLocations(co, locs)}
       ${from ? sql`and entry_date >= ${from}::date` : sql``}
       ${to ? sql`and entry_date <= ${to}::date` : sql``}
     order by entry_date, entry_no`;
}

/**
 * Money in and out per account per day, every day — what the cash and bank
 * book's account cards, calendar and balance bars are drawn from (2026-12-05).
 * Read from the same view as the book itself, so the cards cannot disagree
 * with the lines under them.
 */
export async function getAccountsDaily(accountIds: string[], locs: string[] | null = null) {
  await requirePermission("accounting.view");
  const co = await companyId();
  if (accountIds.length === 0) return [];
  return (await sql`
    select account_id, to_char(entry_date, 'YYYY-MM-DD') as d,
           sum(debit)::float as dr, sum(credit)::float as cr, count(*)::int as n
      from v_account_ledger
     where company_id = ${co} and account_id = any(${accountIds}) ${atLocations(co, locs)}
     group by account_id, entry_date
     order by entry_date`) as unknown as { account_id: string; d: string; dr: number; cr: number; n: number }[];
}

/** In and out on these accounts between two dates, by the kind of document that moved it. */
export async function getAccountsByType(accountIds: string[], from: string, to: string, locs: string[] | null = null) {
  await requirePermission("accounting.view");
  const co = await companyId();
  if (accountIds.length === 0) return [];
  return (await sql`
    select coalesce(doc_type, source_type, 'OTHER') as t, sum(debit)::float as dr, sum(credit)::float as cr
      from v_account_ledger
     where company_id = ${co} and account_id = any(${accountIds}) ${atLocations(co, locs)}
       and entry_date >= ${from}::date and entry_date <= ${to}::date
     group by 1`) as unknown as { t: string; dr: number; cr: number }[];
}

// ------------------------------------------------------------- form lookups --

export async function getFormData() {
  const user = await requireUser();
  const co = await companyId();

  const [
    customers, suppliers, items, locations, volumeDiscounts, groups, uoms,
    salesmen, promotions, cashAccounts, focReasons, itemPrices, priceLevels,
    openInvoices, nextNo, stockByLocation, moneyScale, taxCodes, customerCredit,
  ] = await Promise.all([
    // A member's tier (0271): its name, rank and discount for the form's
    // preview, and its price level where the customer has none of their own.
    sql`select bp.id, bp.code, bp.name, bp.payment_terms_days, bp.phone, bp.township,
               coalesce(bp.price_level_id, case when t.id is not null then t.price_level_id end) as price_level_id, bp.at_cost,
               t.name as tier_name, t.sort_order as tier_rank, t.discount_pct::float as tier_pct,
               case when t.id is not null then bp.member_card_id end as member_card_id
          from business_partner bp
          left join member_tier t on t.is_active and nullif(trim(bp.member_card_id), '') is not null and bp.code <> 'WALKIN'
           and t.id = coalesce(bp.member_tier_id, (select x.id from member_tier x where x.company_id = bp.company_id and x.is_active
                                                    order by x.sort_order, x.min_spend limit 1))
         where bp.company_id = ${co} and bp.is_customer and bp.is_active order by bp.code`,
    sql`select id, code, name, payment_terms_days, currency, company_name, address, phone, township, region
          from business_partner
         where company_id = ${co} and is_supplier and is_active order by code`,
    sql`select i.id, i.code, i.name, i.is_stocked, i.item_group_id,
                (select g.purchase_only from item_group g where g.id = i.item_group_id) as purchase_only,
                i.tracks_batch, i.tracks_expiry, i.tracks_serial, i.identity,
                -- What a scanner types. Without it the one moment
                -- scanning exists for — putting a line on a document —
                -- could not find the item it had just read.
                i.barcode,
                -- The other barcodes it answers to (0272).
                (select array_agg(xb.barcode order by xb.created_at) from item_barcode xb where xb.item_id = i.id) as barcodes,
                -- The model a variant belongs to, and its picture, so a line
                -- can show "iPhone 18 Pro Max" over its options.
                (select p.name from item p where p.id = i.parent_item_id) as model,
                case when i.photo_updated_at is not null
                       then '/items/' || i.id || '/photo?v=' || to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS')
                     when (select p.photo_updated_at from item p where p.id = i.parent_item_id) is not null
                       then '/items/' || i.parent_item_id || '/photo?v=' ||
                            to_char((select p.photo_updated_at from item p where p.id = i.parent_item_id), 'YYYYMMDDHH24MISSMS')
                end as photo,
                (select b.name from brand b
                  where b.id = coalesce((select p.brand_id from item p where p.id = i.parent_item_id),
                                        i.brand_id)) as brand,
                -- What a variant is, so the line says "Colour Red, Size M"
                -- rather than leaving it buried in a name the picker has
                -- already truncated. Null for an ordinary item.
                (select json_agg(json_build_object('a', attr.name, 'o', o.name)
                                 order by coalesce(iva.sort_order, 0), attr.name)
                   from item_variant_option ivo
                   join variant_option o on o.id = ivo.option_id
                   join variant_attribute attr on attr.id = o.attribute_id
                   left join item_variant_attribute iva
                          on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
                  where ivo.item_id = i.id) as variant,
                -- The unit every quantity of this item is counted in, so a
                -- figure quoted back to the user can carry it rather than
                -- being a bare number.
                u.code as uom_code,
                i.base_uom_id,
                -- The packs this item can be bought and sold in, so a line
                -- can offer them without a second round trip per item.
                coalesce((
                  select json_agg(json_build_object(
                           'uomId', iu.uom_id, 'code', pu.code, 'factor', iu.factor, 'price', iu.sale_price,
                           'barcode', iu.barcode, 'whole', pu.whole_numbers)
                         order by iu.standard, iu.factor desc)
                    from v_item_pack iu join uom pu on pu.id = iu.uom_id
                   where iu.item_id = i.id
                ), '[]'::json) as packs,
                -- What a purchase line starts in (0214): oil by the DRUM.
                i.purchase_uom_id,
                (select bu.whole_numbers from uom bu where bu.id = i.base_uom_id) as whole,
                -- The numbers a part is asked for by (0213): OEM, other
                -- brands', the supplier's. Searched by the picker.
                (select json_agg(json_build_object('no', pn.part_no, 'kind', pn.kind, 'norm', pn.norm) order by pn.kind, pn.part_no)
                   from item_part_number pn where pn.item_id = i.id) as parts,
                coalesce(s.qty, 0) as on_hand,
                coalesce((
                  select unit_cost from v_stock_lot_open
                   where company_id = ${co} and item_id = i.id
                   order by received_date, created_at limit 1
                ), 0) as next_cost,
                0 as sale_price
           from item i
           join uom u on u.id = i.base_uom_id
           -- Quarantine (0218) and goods on the way (0300) are stock, but not stock anyone can sell or use.
           left join (select item_id, sum(qty_on_hand) as qty
                        from v_stock_on_hand where not is_quarantine and location_id not in (select id from location where is_transit) group by item_id) s on s.item_id = i.id
          where i.company_id = ${co} and i.is_active
            -- A product with variants is a name for a group, not a thing on
            -- a shelf, and fn_document_line_not_parent refuses it at posting.
            -- Leaving it in the list only lets somebody fill in a whole
            -- voucher before being told the first line was never possible.
            and not exists (select 1 from item c where c.parent_item_id = i.id)
          order by i.code`,
    sql`select id, code, name, is_quarantine, is_transit, fn_location_branch(id) as branch_id,
               (select b.name from location b where b.id = fn_location_branch(location.id)) as branch_name from location
         where company_id = ${co} and is_stock_location and is_active order by code`,
    // Volume bands in force today, so the voucher previews the same discounts
    // the engine will apply.
    sql`select id, code, name, basis, item_id, item_group_id,
               min_value, max_value, discount_pct
          from volume_discount
         where company_id = ${co} and is_active
           and valid_from <= fn_shop_today()
           and (valid_to is null or valid_to >= fn_shop_today())
         order by basis, min_value`,
    sql`select g.id, g.code, g.name, g.name_my, g.parent_id, p.name as parent_name
           from item_group g
           left join item_group p on p.id = g.parent_id
          where g.company_id = ${co} order by g.code`,
    sql`select id, code, name, name_my from uom where company_id = ${co} and is_active order by code`,

    sql`select id, code, name, name_my, commission_pct from salesman
         where company_id = ${co} and is_active order by code`,

    // The offers in force (0271), in the shape lib/offers.ts reads, plus names to show.
    sql`select p.id, p.code, p.name, p.kind, p.discount_pct, p.amount_off, p.bundle_price, p.buy_qty, p.free_qty,
                p.get_item_id, p.members_only, p.valid_from, p.valid_to, p.item_id, p.item_group_id,
                (select t.sort_order from member_tier t where t.id = p.min_tier_id) as min_rank,
                coalesce((select json_agg(json_build_object('item_id', pi.item_id, 'qty', pi.qty))
                            from promotion_item pi where pi.promotion_id = p.id), '[]'::json) as bundle,
                i.code as item_code, g.name as group_name
           from promotion p
           left join item i on i.id = p.item_id
           left join item_group g on g.id = p.item_group_id
          where p.company_id = ${co} and p.is_active
            and p.valid_from <= fn_shop_today()
            and (p.valid_to is null or p.valid_to >= fn_shop_today())
          order by p.code`,

    sql`select id, code, name from account
         where company_id = ${co} and is_cash_account and is_active order by code`,

    sql`select id, code, name from foc_reason where company_id = ${co} and applies_to = 'SALE' order by code`,

    // Every price at every level. The voucher picks the one matching the
    // customer, so a wholesale buyer is not quoted the retail price.
    // Today's price per product, level and unit (0236): a box has its own.
    sql`select * from (
          select distinct on (ip.item_id, ip.price_level_id, ip.uom_id) ip.item_id, ip.price_level_id, ip.uom_id, ip.price
            from item_price ip
           where ip.company_id = ${co} and ip.valid_from <= fn_shop_today()
             -- Someone kept to one branch is not sent the others' own prices (0306).
             and (${user.branchId}::uuid is null or not exists (select 1 from price_level v where v.id = ip.price_level_id and v.branch_id <> ${user.branchId}::uuid))
           order by ip.item_id, ip.price_level_id, ip.uom_id, ip.valid_from desc) cur
         where cur.price is not null`,

    // The shop's default level first (Retail on a retail shop, 0236), so every
    // form that falls back to the first level falls back to the same one.
    sql`select id, code, name, sort_order, branch_id, of_level_id, not_at from price_level
         where company_id = ${co} and (${user.branchId}::uuid is null or branch_id is null or branch_id = ${user.branchId}::uuid)
         order by id = fn_default_price_level(${co}) desc, sort_order, code`,

    sql`select document_id, doc_no, partner_id, posting_date, due_date,
                gross_total, outstanding, aging_bucket
           from v_open_item
          where company_id = ${co} and doc_type = 'SALES_INVOICE'
          order by posting_date desc`,

    // Shown on the voucher before posting. The real number is taken under a
    // row lock at posting time, so this is a preview and may move if someone
    // else posts first.
    //
    // Asked of the database rather than assembled here: the number carries
    // the date and a daily sequence, and a second hand-written copy of that
    // format is how the two drift apart.
    sql`select fn_peek_document_no(${co}, 'SALES_INVOICE', fn_shop_today()) as no`,

    // Per item, per location — what the company-wide on_hand above can't
    // show: whether the specific warehouse making this sale actually has it.
    sql`select item_id, location_id, qty_on_hand from v_stock_on_hand where company_id = ${co}`,
    // What the money can express, so a voucher previews the figure that will
    // post rather than one four decimal places finer.
    sql`select c.decimal_places from company co
          join currency c on c.code = co.base_currency where co.id = ${co}`,
    // Commercial tax codes with every dated rate they carry, so a form can
    // show what a code charges on the date the document is dated rather than
    // on the date the page was opened.
    sql`select t.id, t.code, t.name,
               coalesce((
                 select json_agg(json_build_object(
                          'rate', r.rate, 'validFrom', to_char(r.valid_from, 'YYYY-MM-DD'))
                        order by r.valid_from)
                   from tax_rate r where r.tax_code_id = t.id
               ), '[]'::json) as rates
          from tax_code t
         where t.company_id = ${co} and t.is_active
         order by t.code`,
    // What each customer may owe and what they already do, so a voucher can
    // say so before the posting engine refuses.
    sql`select partner_id, credit_limit, outstanding, unbilled_deliveries, exposure, available
          from v_customer_credit
         where company_id = ${co} and credit_limit is not null`,
  ]);
  // One brand tells a clerk nothing; the line shows it only once there are two.
  if ((await getBrandsInUse(co)).length <= 1) for (const it of items) it.brand = null;

  // next_cost is what the next unit leaving stock cost: the default on a
  // purchase, a receipt or an adjustment. Every form gets this data, the
  // till included, so it goes only to those who buy stock or may see cost.
  const seesCost = can(user, "cost.view") || can(user, "purchase.view");
  const itemsShown = seesCost ? items : items.map((i) => ({ ...i, next_cost: 0 }));

  // Quarantine locations (0218) hold stock nobody may sell, so no form offers
  // them as where it works. The few that act on that stock — a return to the
  // supplier, a release, a write-off — ask for them by name.
  // Out for delivery bins (0233) neither: only a COD handover or return moves stock out of one.
  const working = locations.filter((l) => !l.is_quarantine && !l.is_transit);
  const held = locations.filter((l) => l.is_quarantine);

  return {
    customers, suppliers, items: itemsShown,
    // Where this person may work: their own branch's locations only. A form
    // with one location left shows it fixed. All of them, for the far end of
    // a transfer, which may be another branch.
    locations: await onlyMyLocations(working as unknown as { id: string }[]),
    allLocations: working,
    quarantineLocations: await onlyMyLocations(held as unknown as { id: string }[]),
    volumeDiscounts, groups, uoms,
    salesmen, promotions, cashAccounts, focReasons, itemPrices, priceLevels, openInvoices,
    // Null until the first invoice of the year exists, since the format
    // depends on a series that has not been created yet.
    nextInvoiceNo: (nextNo[0]?.no as string | null) ?? null,
    stockByLocation,
    taxCodes,
    customerCredit,
    currencyScale: Number(moneyScale[0]?.decimal_places ?? 2),
    fx: await fxOptions(co),
  };
}

/** The currencies a purchase can be in, each with its latest market rate. */
export async function fxOptions(forCompany?: string) {
  await requireUser();
  const co = forCompany ?? await companyId();
  const [c] = await sql`select base_currency from company where id = ${co}`;
  const options = await sql`
    select cu.code, cu.symbol,
           fn_exchange_rate(${co}, cu.code, ${c.base_currency}, 'MARKET', fn_shop_today())::float as rate
      from currency cu order by cu.code = ${c.base_currency} desc, cu.code`;
  return { base: c.base_currency as string,
           options: options as unknown as { code: string; symbol: string | null; rate: number | null }[] };
}

// ---------------------------------------------------------- warehouses --

/** True (23503) when a delete failed because something still references the row. */
function isForeignKeyViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "23503";
}

/**
 * True (23505) when a create raced another request for the same code. Every
 * master-data create already pre-checks for a duplicate before inserting, so
 * this only ever fires on an actual race — but without it, that rare case
 * would surface Postgres's raw constraint-violation text instead of a
 * message someone entering data can actually act on.
 */
function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "23505";
}

/**
 * Refuses a branch or warehouse the company's package does not include
 * (lib/plans.ts: Starter is one branch and three warehouses). Asked only
 * when a location starts counting — created, reactivated, moved to the top
 * level or made to hold stock — so a company already over its limit keeps
 * what it has and is refused only when it adds more.
 *
 * ponytail: two people adding the last allowed warehouse in the same second
 * could both pass. Lock the company row here if that ever matters.
 */
async function assertLocationAllowed(
  co: string, adds: { branch: boolean; warehouse: boolean }, excludeId: string | null,
) {
  if (!adds.branch && !adds.warehouse) return;
  const [c] = await sql`select plan from company where id = ${co}`;
  const plan = c.plan as Plan;
  const [n] = await sql`
    select count(*) filter (where parent_id is null)::int as branches,
           count(*) filter (where is_stock_location and not is_quarantine and not is_transit)::int as warehouses
      from location
     where company_id = ${co} and is_active and id is distinct from ${excludeId}`;
  const name = plan.charAt(0) + plan.slice(1).toLowerCase();
  const branches = limitFor(plan, "branches");
  if (adds.branch && branches != null && n.branches >= branches) {
    throw new Error(`The ${name} package includes ${branches} branch${branches === 1 ? "" : "es"}. `
      + "Upgrade the package to open another branch.");
  }
  const warehouses = limitFor(plan, "warehouses");
  if (adds.warehouse && warehouses != null && n.warehouses >= warehouses) {
    throw new Error(`The ${name} package includes ${warehouses} warehouse${warehouses === 1 ? "" : "s"}. `
      + "Deactivate one, or upgrade the package to add more.");
  }
}

export async function createLocation(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = await m("warehouseAdded");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();

    const name = str(fd, "name");
    const parentId = str(fd, "parent_id") || null;

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    // A branch is always at the top: only warehouses (and their shelves) sit inside something.
    if (parentId && fd.get("is_stock_location") !== "on") return { error: await m("branchTopLevel") };

    const dup = await sql`select 1 from location where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await assertLocationAllowed(co,
      { branch: !parentId, warehouse: fd.get("is_stock_location") === "on" }, null);

    const [made] = await sql`
      insert into location (company_id, parent_id, code, name, name_my, is_stock_location)
      values (${co}, ${parentId}, ${code}, ${name}, ${str(fd, "name_my") || null},
              ${fd.get("is_stock_location") === "on"})
      returning id, is_stock_location`;
    if (!parentId) await giveOpeningToItsBranch(sql, co);
    // A warehouse gets its quarantine bin (0218) with it, so "move to
    // quarantine" and "release" have somewhere to point. A stock location
    // inside another one is that one's shelf and counts in it: no bin of its own.
    if (made.is_stock_location) {
      const [p] = parentId ? await sql`select is_stock_location from location where id = ${parentId}` : [];
      if (!p?.is_stock_location) await sql`select fn_quarantine_location(${made.id})`;
    } else if (!parentId) {
      // A new branch gets its warehouse (and that warehouse's quarantine bin)
      // with it, as a new shop does in setup: stock lives only in a warehouse,
      // and a branch without one cannot receive or sell until someone notices.
      // An office that holds no stock simply leaves it empty or deactivates it.
      const whCode = `${code}-WH`;
      const [taken] = await sql`select 1 from location where company_id = ${co} and code = ${whCode}`;
      if (!taken) {
        const myName = str(fd, "name_my");
        const [wh] = await sql`
          insert into location (company_id, parent_id, code, name, name_my, is_stock_location)
          values (${co}, ${made.id}, ${whCode}, ${`${name} Warehouse`}, ${myName ? `${myName} ဂိုဒေါင်` : null}, true)
          returning id`;
        await sql`select fn_quarantine_location(${wh.id})`;
      }
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/warehouses");
  redirectWithToast("/warehouses", toastMsg);
}

export async function updateLocation(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = await m("warehouseUpdated");

  try {
    const co = await companyId();

    const id = str(fd, "id");
    const code = str(fd, "code").toUpperCase();
    const name = str(fd, "name");
    const parentId = str(fd, "parent_id") || null;

    if (!id) return { error: await m("chooseWarehouse") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (parentId === id) return { error: await m("warehouseSelfParent") };
    if (parentId && fd.get("is_stock_location") !== "on") return { error: await m("branchTopLevel") };

    // A warehouse's quarantine bin (0218) can be renamed, but stays a stock
    // location inside its own warehouse: moving it would put rejected stock in
    // another building's count, and making it an office would leave it nowhere.
    const [q] = await sql`select parent_id from location where id = ${id} and company_id = ${co} and is_quarantine`;
    if (q && (parentId !== q.parent_id || fd.get("is_stock_location") !== "on")) {
      return { error: await m("quarantineStaysPut") };
    }

    if (parentId) {
      const cycle = await sql`
        with recursive descendants as (
          select id from location where id = ${id} and company_id = ${co}
          union all
          select l.id from location l join descendants d on l.parent_id = d.id
        )
        select 1 from descendants where id = ${parentId}`;
      if (cycle.length) return { error: await m("ownBranch") };
    }

    const dup = await sql`
      select 1 from location where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    const [was] = await sql`
      select parent_id, is_stock_location, is_active from location where id = ${id} and company_id = ${co}`;
    if (fd.get("is_active") === "on") {
      const counted = (b: boolean) => was?.is_active && b;
      await assertLocationAllowed(co, {
        branch: !parentId && !counted(was?.parent_id == null),
        warehouse: fd.get("is_stock_location") === "on" && !counted(was?.is_stock_location),
      }, id);
    }

    await sql`
      update location set
        code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
        parent_id = ${parentId}, is_stock_location = ${fd.get("is_stock_location") === "on"},
        is_active = ${fd.get("is_active") === "on"},
        -- A branch's address and phone, for its receipts; a warehouse has none.
        address = ${parentId ? null : str(fd, "address").slice(0, 300) || null},
        phone = ${parentId ? null : str(fd, "phone").slice(0, 60) || null}
      where id = ${id} and company_id = ${co}`;
    await sql`select fn_name_branch_price_levels(${co})`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/warehouses");
  redirectWithToast("/warehouses", toastMsg);
}

/** Deactivates a warehouse without touching any history that points at it. */
export async function deactivateLocation(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseWarehouse") };

    await sql`update location set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/warehouses");
  redirectWithToast("/warehouses", await m("warehouseDeactivated"));
}

/** Puts back what deactivateLocation retired, within what the package allows. */
export async function activateLocation(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseWarehouse") };

    const [l] = await sql`
      select parent_id, is_stock_location, is_active from location where id = ${id} and company_id = ${co}`;
    if (l && !l.is_active) {
      await assertLocationAllowed(co, { branch: l.parent_id == null, warehouse: l.is_stock_location }, id);
    }

    await sql`update location set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/warehouses");
  redirectWithToast("/warehouses", await m("warehouseReactivated"));
}

/**
 * Hard delete only succeeds for a warehouse nothing has ever touched —
 * transactions are append-only, so a warehouse with history stays as a
 * foreign key everywhere it was used. Deactivating is the way to retire one.
 */
/** Plain names for the tables that point at a location; anything else reads as its table name. */
const HOLDERS: Record<string, string> = {
  app_user: "user", location: "warehouse", receipt_template: "receipt template", document: "document",
  stock_movement: "stock movement", stock_balance: "stock balance", stock_serial: "phone",
  journal_line: "ledger line", price_level: "price list", payment_channel_branch_account: "payment method account",
};

/**
 * What still points at a row, counted from the database's own foreign keys —
 * so the answer to "why can't I delete this" stays true as tables are added.
 * Only run after a delete has already been refused.
 */
async function whatUses(table: string, id: string): Promise<string> {
  const fks = await sql`
    select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = ${table}::regclass and cardinality(c.conkey) = 1`;
  // Capped: the answer only has to say what is in the way, not count a
  // warehouse's whole history. Every table counted in one round trip.
  const CAP = 1000;
  if (fks.length === 0) return "";
  const parts = fks.map((f) => sql`
    select ${f.tbl as string} as tbl, (select count(*) from (select 1 from ${sql(f.tbl as string)}
      where ${sql(f.col as string)} = ${id} limit ${CAP}) x)::int as n`);
  const counts = await sql`${parts.reduce((q, p) => sql`${q} union all ${p}`)}`;
  const by = new Map<string, number>();
  for (const c of counts) {
    const what = HOLDERS[c.tbl as string] ?? (c.tbl as string).replace(/_/g, " ");
    if (c.n) by.set(what, (by.get(what) ?? 0) + (c.n as number));
  }
  return [...by].map(([what, n]) => `${n >= CAP ? `${CAP.toLocaleString("en-US")}+` : n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`).join(", ");
}

export async function deleteLocation(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const id = str(fd, "id");
  try {
    const co = await companyId();
    if (!id) return { error: await m("chooseWarehouse") };

    await sql`delete from location where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      const list = await whatUses("location", id!).catch(() => "");
      return { error: list ? await m("locationUsedBy", { list }) : await m("warehouseInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/warehouses");
  redirectWithToast("/warehouses", await m("warehouseDeleted"));
}

// ------------------------------------------------------- salespersons --

// ---------------------------------------------------------------- package --

/**
 * Which package this company is sold on.
 *
 * Switchable rather than set once, because the tiers have to be testable:
 * the whole point of gating is that Starter looks different from
 * Enterprise, and that cannot be checked from a column somebody set at
 * install time and never touched again.
 *
 * Changing it is a commercial fact, not an accounting one — it moves no
 * money and posts nothing. There is no sign-in yet, so nothing restricts who
 * may change it; when roles arrive this is one of the first actions that
 * should be behind one.
 */
export async function setCompanyPlan(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  if (!planSwitchable) return { error: "The package is set by your provider. Contact them to upgrade." };
  try {
    const co = await companyId();
    const plan = str(fd, "plan");
    if (!["STARTER", "BUSINESS", "ENTERPRISE"].includes(plan)) {
      return { error: "Not a package" };
    }
    await sql`update company set plan = ${plan} where id = ${co}`;
    revalidatePath("/settings/plan");
    revalidatePath("/", "layout");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/** Add or remove one add-on module (0194). Test sites only, like the package. The core comes with the package. */
export async function setCompanyModules(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  if (!planSwitchable) return { error: "Modules are set by your provider." };
  try {
    const co = await companyId();
    const m = str(fd, "module");
    const on = str(fd, "on") === "1";
    if (!MODULES.some((x) => x.key === m)) return { error: "Not a module" };
    if (isCore(m as never)) return { error: "That module comes with every package." };
    if (isPackageModule(m as never)) return { error: "That comes with the Standard and Advanced packages, not as an add-on." };
    if (on) {
      const [c] = await sql`select plan from company where id = ${co}`;
      if (!addonAllowed(c.plan, m as never)) return { error: "Management Reports start on the Standard package. Change the package first." };
    }
    await sql`update company set modules = case
                when ${on} then (select array_agg(distinct x) from unnest(array_append(modules, ${m})) x)
                else array_remove(modules, ${m}) end
              where id = ${co}`;
    revalidatePath("/settings/plan");
    revalidatePath("/", "layout");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/** Extra user seats (0196). Test sites only, like the package. */
export async function setExtraUsers(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  if (!planSwitchable) return { error: "User seats are set by your provider." };
  try {
    const co = await companyId();
    const [c] = await sql`select plan from company where id = ${co}`;
    const levels = Object.fromEntries((["STARTER", "BUSINESS", "ENTERPRISE"] as const)
      .map((k) => [k, Math.round(num(fd, `pkg_${k}`))]));
    const mods = Object.fromEntries((["sales", "purchases", "inventory", "accounting"] as const)
      .map((k) => [k, Math.round(num(fd, `seats_${k}`))]));
    if ([...Object.values(levels), ...Object.values(mods)].some((v) => v < 0 || v > 500)) return { error: "Seats must be 0 to 500." };
    // Seats above the company's package cannot be bought: upgrade first.
    const rank = ["STARTER", "BUSINESS", "ENTERPRISE"].indexOf(c.plan);
    if (Object.entries(levels).some(([k, v]) => v > 0 && ["STARTER", "BUSINESS", "ENTERPRISE"].indexOf(k) > rank)) {
      return { error: "Seats above the company's package need the company upgraded first." };
    }
    await sql`update company set package_seats = ${sql.json(levels)}, module_seats = ${sql.json(mods)} where id = ${co}`;
    revalidatePath("/settings/plan");
    revalidatePath("/settings/users");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

// -------------------------------------------------------------- variants --

/**
 * The ways products vary, and the values each way can take.
 *
 * Master data rather than text typed on each product, so that Red is one
 * colour instead of four spellings of one, and so that "which colours sold"
 * is a question with an answer.
 */
export async function createVariantAttribute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const name = str(fd, "name");
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    await sql`
      insert into variant_attribute (company_id, code, name, name_my, sort_order)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null},
              coalesce((select max(sort_order) + 1 from variant_attribute
                         where company_id = ${co}), 0))`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  redirectWithToast("/items/attributes", await m("codeAdded", { code }));
}

export async function updateVariantAttribute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    if (!id) return { error: await m("whichAttribute") };
    if (!name) return { error: await m("nameRequired") };
    await sql`
      update variant_attribute
         set name = ${name}, name_my = ${str(fd, "name_my") || null},
             is_active = ${fd.get("is_active") !== null}
       where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

/**
 * Removing one, which is only allowed while nothing is built on it.
 *
 * A product already varying by Size cannot have Size taken away underneath
 * it — its variants would stop meaning anything. Deactivating is the answer
 * there: it disappears from the pickers and leaves what exists alone.
 */
export async function deleteVariantAttribute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const users = await sql`
      select i.code, i.name from item_variant_attribute iva
        join item i on i.id = iva.item_id
       where iva.attribute_id = ${id}
       order by i.code`;
    if (users.length > 0) {
      const named = users.slice(0, 3).map((u: any) => `${u.code} ${u.name}`).join(", ");
      const rest = users.length > 3 ? ` and ${users.length - 3} more` : "";
      return {
        error: `${users.length} product${users.length === 1 ? " uses" : "s use"} this — `
             + `${named}${rest}. Switch it off instead — that hides it from new products `
             + `and leaves the existing ones as they are.`,
      };
    }
    await sql`delete from variant_attribute where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

export async function createVariantOption(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code");
  try {
    const co = await companyId();
    const attributeId = str(fd, "attribute_id");
    if (!attributeId) return { error: await m("whichAttribute") };
    if (!code) return { error: await m("valueRequired") };

    // Appended rather than sorted in: S, M, L, XL is the order somebody
    // means, and it is not the order a computer would choose.
    await sql`
      insert into variant_option (company_id, attribute_id, code, name, name_my, sort_order)
      values (${co}, ${attributeId}, ${code}, ${str(fd, "name") || code},
              ${str(fd, "name_my") || null},
              coalesce((select max(sort_order) + 1 from variant_option
                         where attribute_id = ${attributeId}), 0))`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("alreadyOnList", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

/**
 * One item's own editor: a variant or a plain product, the same fields.
 * Name, code, barcode, status and the price at each level; what an item is
 * (category, unit, tracking, its values) is changed where it is made.
 */
export async function saveItemEdit(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  /* A product page also carries its unit, packs and photo, which are
     updateItem's. They go first, without its redirect: a unit that may not
     change, or a pack named twice, is refused before the name and code are
     saved, so a refusal leaves the item as it was. */
  const product = fd.has("base_uom_id");
  if (product) {
    if (fd.has("identity")) await setItemPhoneSettings(fd);
    fd.set("is_active", fd.get("is_active") === "1" ? "on" : "");
    if (fd.get("is_active") !== "on") fd.delete("is_active");
    fd.set("no_redirect", "1");
    const units = await updateItem(_prev, fd);
    if (units && "error" in units) return units;
    // updateItem read is_active as "on"; this action reads it as "1".
    fd.set("is_active", fd.get("is_active") === "on" ? "1" : "0");
  }
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const [item] = await sql`select id, code, parent_item_id from item where id = ${id} and company_id = ${co}`;
    if (!item) return { error: await m("chooseItem") };

    const name = str(fd, "name").slice(0, 200);
    if (!name) return { error: "Every item needs a name." };
    const code = str(fd, "code").toUpperCase();
    if (!code) return { error: await m("variantCodesMissing") };
    const barcode = str(fd, "barcode") || null;
    // The other barcodes (0272), only when the form carried them: replaced whole.
    let extras: { barcode: string; note: string | null }[] | null = null;
    if (fd.has("barcodes")) {
      const seen = new Set(barcode ? [barcode] : []);
      extras = (JSON.parse(str(fd, "barcodes") || "[]") as { barcode?: string; note?: string }[])
        .map((x) => ({ barcode: String(x.barcode ?? "").trim().slice(0, 64), note: String(x.note ?? "").trim().slice(0, 60) || null }))
        .filter((x) => x.barcode && !seen.has(x.barcode) && Boolean(seen.add(x.barcode)));
    }
    for (const b of [barcode, ...(extras ?? []).map((x) => x.barcode)].filter((x): x is string => Boolean(x))) {
      const [clash] = await sql`
        select i.code from item i where i.company_id = ${co} and i.barcode = ${b} and i.id <> ${id}
        union all
        select i.code from item_barcode xb join item i on i.id = xb.item_id
         where xb.company_id = ${co} and xb.barcode = ${b} and xb.item_id <> ${id}
        union all
        select i.code from item_uom u join item i on i.id = u.item_id where u.company_id = ${co} and u.barcode = ${b}
        limit 1`;
      if (clash) return { error: `Barcode ${b} is already on ${clash.code}. Scanning it would find two different things.` };
    }
    if (code !== item.code) {
      const problem = await manualCodeProblem(co, [code], 1, [], [id]);
      if (problem) return { error: problem };
    }
    // A variant's own weight (a product's goes through updateItem): only when the form carries it.
    const weight = item.parent_item_id && fd.has("weight_kg") ? weightKg(fd) : undefined;
    if (weight === "bad") return { error: "Weight must be a number of kg above zero." };
    // A variant's own picture (a product's goes through updateItem).
    const photo = item.parent_item_id ? await photoFrom(fd) : null;
    let replaced: string | null = null;
    await sql.begin(async (tx) => {
      // Cleared first, so a barcode moving between main and the others is not refused as taken.
      if (extras) await tx`delete from item_barcode where item_id = ${id} and company_id = ${co}`;
      await tx`
        update item set name = ${name}, name_is_custom = ${fd.get("name_custom") === "1"}, barcode = ${barcode},
               is_active = ${fd.get("is_active") === "1"}
         where id = ${id} and company_id = ${co}`;
      if (weight !== undefined) await tx`update item set weight_kg = ${weight} where id = ${id} and company_id = ${co}`;
      if (photo) {
        const [old] = await tx`select photo_key from item where id = ${id} and company_id = ${co}`;
        if (old?.photo_key) replaced = old.photo_key as string;
        if ("set" in photo) {
          await tx`update item set photo_key = ${photo.set.key}, photo_mime = 'image/webp', photo_updated_at = now()
                    where id = ${id} and company_id = ${co}`;
        } else {
          await tx`update item set photo_key = null, photo = null, photo_mime = null, photo_updated_at = null
                    where id = ${id} and company_id = ${co}`;
        }
        /* The photo belongs to a colour (photo_scope_option, 2026-11-25): set
           here, the other variants of that colour give theirs up so this one
           stands for all of them; removed, the whole colour goes back to the
           model's photo. */
        const scope = str(fd, "photo_scope_option");
        if (scope && item.parent_item_id) {
          await tx`
            update item set photo_key = null, photo = null, photo_mime = null, photo_updated_at = null
             where company_id = ${co} and parent_item_id = ${item.parent_item_id}
               and (id <> ${id} or ${"clear" in photo})
               and exists (select 1 from item_variant_option o where o.item_id = item.id and o.option_id = ${scope}::uuid)`;
        }
      }
      if (code !== item.code) await tx`update item set serial = ${code}, code_is_manual = true where id = ${id} and company_id = ${co}`;
      for (const x of extras ?? []) {
        await tx`insert into item_barcode (company_id, item_id, barcode, note) values (${co}, ${id}, ${x.barcode}, ${x.note})`;
      }
      // Part numbers (0213), only when the form carried them: replaced whole.
      if (fd.has("part_numbers")) {
        const KINDS = ["OEM", "EQUIVALENT", "SUPPLIER"];
        const seen = new Set<string>();
        const rows = (JSON.parse(str(fd, "part_numbers") || "[]") as { kind?: string; no?: string; maker?: string }[])
          .map((p) => ({ kind: KINDS.includes(String(p.kind)) ? String(p.kind) : "OEM",
                         no: String(p.no ?? "").trim().slice(0, 60), maker: String(p.maker ?? "").trim().slice(0, 60) || null }))
          .filter((p) => {
            const k = p.kind + p.no.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
            if (!p.no.replace(/[^A-Za-z0-9]/g, "") || seen.has(k)) return false;
            seen.add(k); return true;
          });
        await tx`delete from item_part_number where item_id = ${id} and company_id = ${co}`;
        for (const p of rows) {
          await tx`insert into item_part_number (company_id, item_id, part_no, kind, maker)
                   values (${co}, ${id}, ${p.no}, ${p.kind}, ${p.maker})`;
        }
      }
      // Prices are not set here: the product page shows them, the price list
      // (Products → Price levels) sets them, dated (2026-11-25).
    });
    if (replaced) await deleteObject("public", replaced);
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("barcodeShared") };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items");
  revalidatePath("/items/stock");
  // A product page goes back to itself with a note, as updateItem always did.
  if (product) {
    const back = str(fd, "return_to");
    redirectWithToast(/^\/items\/[0-9a-f-]{36}\/edit$/.test(back) ? back : "/products", await m("itemUpdated"));
  }
  return { ok: true };
}

/**
 * Inventory Aging settings: the company's age cut-offs and names, its pace
 * cut-offs, and any category that keeps cut-offs of its own. A category set
 * back to the default loses its row.
 */
export async function saveAgingSettings(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  try {
    const co = await companyId();
    const v = JSON.parse(str(fd, "settings") || "{}") as {
      thresholds: number[]; labels: string[]; fastDays: number; slowDays: number;
      overrides: { groupId: string; thresholds: number[] }[];
    };
    const rising = (t: number[]) => t.length === 3 && t.every((n) => Number.isInteger(n) && n > 0 && n <= 3650)
      && t[0] < t[1] && t[1] < t[2];
    if (!rising(v.thresholds)) return { error: "Each age limit must be a whole number of days, larger than the one before." };
    const labels = (v.labels ?? []).map((l) => String(l ?? "").trim().slice(0, 30));
    if (labels.length !== 4 || labels.some((l) => !l)) return { error: "Every age group needs a name." };
    if (!(Number.isInteger(v.fastDays) && Number.isInteger(v.slowDays) && v.fastDays > 0 && v.fastDays < v.slowDays)) {
      return { error: "Fast must be fewer days of stock than Slow." };
    }
    const bad = (v.overrides ?? []).find((o) => !rising(o.thresholds));
    if (bad) return { error: "A category's age limits must each be larger than the one before." };
    const groups = (v.overrides ?? []).map((o) => o.groupId);
    const mine = groups.length
      ? await sql`select id from item_group where company_id = ${co} and parent_id is null and id = any(${groups}::uuid[])` : [];
    if (mine.length !== groups.length) return { error: "That category is not in this company." };

    await sql.begin(async (tx) => {
      await tx`
        insert into inventory_aging_setting (company_id, thresholds, labels, pace_fast_days, pace_slow_days)
        values (${co}, ${v.thresholds}, ${labels}, ${v.fastDays}, ${v.slowDays})
        on conflict (company_id) where item_group_id is null
        do update set thresholds = excluded.thresholds, labels = excluded.labels,
                      pace_fast_days = excluded.pace_fast_days, pace_slow_days = excluded.pace_slow_days, updated_at = now()`;
      await tx`delete from inventory_aging_setting where company_id = ${co} and item_group_id is not null
                 and item_group_id <> all(${groups}::uuid[])`;
      for (const o of v.overrides ?? []) {
        await tx`
          insert into inventory_aging_setting (company_id, item_group_id, thresholds)
          values (${co}, ${o.groupId}, ${o.thresholds})
          on conflict (company_id, item_group_id) where item_group_id is not null
          do update set thresholds = excluded.thresholds, updated_at = now()`;
      }
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/reports/phone-stock");
  return { ok: true };
}

export async function saveSupplierItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    const supplierId = str(fd, "supplier_id");
    const itemId = str(fd, "item_id");
    if (!supplierId) return { error: await m("chooseSupplier") };
    if (!itemId) return { error: await m("chooseItem") };

    // Blank means "no exception" and falls back to the supplier's own
    // figure. Nought would be a claim that this arrives the day it is
    // ordered, which is a different thing entirely.
    const raw = str(fd, "lead_time_days");
    const lead = raw === "" ? null : Number(raw);
    if (lead !== null && (!Number.isFinite(lead) || lead < 0 || lead > 365)) {
      return { error: await m("leadTimeRange") };
    }

    await sql`
      insert into supplier_item
        (company_id, supplier_id, item_id, lead_time_days, supplier_sku, note)
      values (${co}, ${supplierId}, ${itemId}, ${lead},
              ${str(fd, "supplier_sku") || null}, ${str(fd, "note") || null})
      on conflict (company_id, supplier_id, item_id) do update
         set lead_time_days = excluded.lead_time_days,
             supplier_sku = excluded.supplier_sku,
             note = excluded.note,
             updated_at = now()`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/purchasing");
  revalidatePath("/inventory/replenishment");
  return { ok: true };
}

export async function deleteSupplierItem(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    await sql`delete from supplier_item
               where id = ${str(fd, "id")} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/purchasing");
  revalidatePath("/inventory/replenishment");
  return { ok: true };
}

type SuggestedLine = {
  itemId: string; qty: number; unitPrice?: number;
  leadDays?: number; leadSource?: string;
};

export async function draftOrderFromReplenishment(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let target = "";
  try {
    const co = await companyId();
    const supplierId = str(fd, "supplier_id") || null;
    const raw = JSON.parse(str(fd, "suggestions") || "[]") as SuggestedLine[];
    const lines = raw.filter((l) => l.itemId && Number(l.qty) > 0);
    if (lines.length === 0) return { error: "Nothing on this list to order" };
    target = `/purchases/orders/new?draft=${await draftFromSuggestions(co, supplierId, lines)}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/purchases/orders");
  redirect(target);
}

/**
 * The planning workbench's "Create purchase orders": the ticked lines, one
 * draft order per supplier (each reusing that supplier's replenishment
 * draft, as the single-supplier button does). One supplier opens its draft;
 * several land on the order list where the drafts wait.
 */
export async function draftOrdersFromPlan(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let target = "";
  try {
    const co = await companyId();
    if (!(await planHas("replenishment"))) return { error: "Replenishment is part of the Enterprise package" };
    const groups = JSON.parse(str(fd, "orders") || "[]") as { supplierId: string | null; lines: SuggestedLine[] }[];
    const ids: string[] = [];
    for (const g of groups) {
      const lines = (g.lines ?? []).filter((l) => l.itemId && Number(l.qty) > 0);
      if (lines.length) ids.push(await draftFromSuggestions(co, g.supplierId || null, lines));
    }
    if (ids.length === 0) return { error: "Tick at least one line with a quantity to order" };
    target = ids.length === 1 ? `/purchases/orders/new?draft=${ids[0]}` : "/purchases/orders";
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/purchases/orders");
  redirect(target);
}

/**
 * How one item is planned: method, min/max, a fixed safety stock (blank =
 * worked out), and from its supplier the lead time, minimum order and pack.
 */
export async function savePlanning(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    if (!(await planHas("replenishment"))) return { error: "Replenishment is part of the Enterprise package" };
    const itemId = str(fd, "item_id");
    const locationId = str(fd, "location_id");
    const supplierId = str(fd, "supplier_id") || null;
    if (!itemId || !locationId) return { error: await m("chooseItem") };
    await assertMyBranch(locationId);
    const opt = (k: string) => {
      const v = str(fd, k).trim();
      if (v === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error("Quantities and days must be zero or more");
      return n;
    };
    const method = ["AUTO", "MINMAX", "MANUAL"].includes(str(fd, "method")) ? str(fd, "method") : "AUTO";
    const min = opt("min_qty"), max = opt("max_qty"), safety = opt("safety_qty");
    if (method === "MINMAX" && (min === null || max === null)) return { error: "Min–max needs both a minimum and a maximum" };
    if (min !== null && max !== null && max < min) return { error: "The maximum cannot be below the minimum" };
    const lead = opt("lead_time_days"), moq = opt("moq"), multiple = opt("order_multiple");
    if (moq === 0 || multiple === 0) return { error: "Minimum order and pack size must be more than zero" };

    await sql.begin(async (tx) => {
      await tx`
        insert into item_reorder (company_id, item_id, location_id, min_qty, max_qty, method, safety_qty)
        values (${co}, ${itemId}, ${locationId}, ${min}, ${max}, ${method}, ${safety})
        on conflict (company_id, item_id, location_id) do update
           set min_qty = excluded.min_qty, max_qty = excluded.max_qty,
               method = excluded.method, safety_qty = excluded.safety_qty`;
      if (supplierId) {
        await tx`
          insert into supplier_item (company_id, supplier_id, item_id, lead_time_days, moq, order_multiple)
          values (${co}, ${supplierId}, ${itemId}, ${lead}, ${moq}, ${multiple})
          on conflict (company_id, supplier_id, item_id) do update
             set lead_time_days = excluded.lead_time_days, moq = excluded.moq,
                 order_multiple = excluded.order_multiple, updated_at = now()`;
      }
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/inventory/replenishment");
  revalidatePath("/items/stock");
  return { ok: true };
}

/** One supplier's lines onto their replenishment draft order; returns the draft id. */
async function draftFromSuggestions(co: string, supplierId: string | null, lines: SuggestedLine[]) {
  {
    const today = todayLocal();
    const plus = (days: number) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

    /*
     * The assumptions, frozen onto the lines.
     *
     * A lead time is a setting, and settings change. Without a snapshot,
     * editing a supplier's lead time next month would silently restate
     * what this order was expecting when it was drafted — and nobody could
     * say why it had been placed for that quantity on that date.
     *
     * Per line, not per header, because three items on one order can each
     * have come from a different level of the hierarchy: this one from an
     * item exception, that one from the supplier, the third from the
     * company default. A single header field would lose which was which.
     *
     * These ride in the draft's editor state. The order form keeps keys it
     * does not recognise, and what it posts is built explicitly from item,
     * quantity and price — so the snapshot survives editing and never
     * reaches the posting engine.
     */
    const snapped = lines.map((l, i) => ({
      key: i + 1,
      itemId: l.itemId,
      qty: String(l.qty),
      unitPrice: l.unitPrice ? String(l.unitPrice) : "",
      leadDays: l.leadDays ?? null,
      leadSource: l.leadSource ?? null,
      expectedArrival: l.leadDays === undefined ? null : plus(Number(l.leadDays)),
    }));

    // The header date is the last of them: the order is not fully answered
    // until its slowest line has landed.
    const arrivals = snapped.map((l) => l.expectedArrival).filter(Boolean) as string[];
    const dueDate = arrivals.length > 0 ? arrivals.sort().at(-1)! : "";

    const draftState = JSON.stringify({
      lines: snapped,
      partnerId: supplierId ?? "",
      docDate: today,
      dueDate,
    });

    const [existing] = await sql`
      select id from document_draft
       where company_id = ${co} and doc_type = 'PURCHASE_ORDER'
         and partner_id is not distinct from ${supplierId}
         and payload->>'from_replenishment' = '1'
       order by updated_at desc limit 1`;

    const total = lines.reduce((t, l) => t + Number(l.qty) * Number(l.unitPrice ?? 0), 0);
    const { id } = await saveDocumentDraft({
      companyId: co,
      draftId: (existing?.id as string) ?? null,
      docType: "PURCHASE_ORDER",
      partnerId: supplierId,
      docDate: today,
      payload: {
        draft_state: draftState,
        draft_doc_type: "PURCHASE_ORDER",
        from_replenishment: "1",
        // What the page believed when it handed this over, so the order can
        // still explain itself after the settings move on.
        replenishment_generated_at: new Date().toISOString(),
        replenishment_expected_arrival: dueDate,
      },
      total,
      lineCount: lines.length,
    });
    return id as string;
  }
}

export async function setVariantPhoto(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("whichVariant") };

    const [target] = await sql`
      select parent_item_id from item where id = ${id} and company_id = ${co}`;
    if (!target) return { error: await m("itemGone") };

    const photo = await photoFrom(fd);
    if (!photo) return { error: await m("noPicture") };

    let replaced: string | null = null;
    await sql.begin(async (tx) => {
      // Read before overwriting, removed after the commit — a bucket is not
      // part of this transaction. Same trade updateItem makes.
      const [old] = await tx`
        select photo_key from item where id = ${id} and company_id = ${co}`;
      if (old?.photo_key) replaced = old.photo_key as string;

      if ("set" in photo) {
        await tx`
          update item set photo_key = ${photo.set.key}, photo_mime = 'image/webp',
                          photo_updated_at = now()
           where id = ${id} and company_id = ${co}`;
      } else {
        await tx`
          update item set photo_key = null, photo = null, photo_mime = null,
                          photo_updated_at = null
           where id = ${id} and company_id = ${co}`;
      }
    });
    if (replaced) await deleteObject("public", replaced);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items");
  revalidatePath("/items/stock");
  return { ok: true };
}

/**
 * Renaming a value.
 *
 * The name is free to change: "Blk" becoming "Black" is a correction, and
 * every screen reads the name live.
 *
 * The code is not, once anything is using it. It was pasted into the
 * variant's own code when the item was made — APPAREL001-BLK is a stored
 * string, not a view — so editing it here would not rename those and the
 * next variant created would be APPAREL001-BLACK beside them. Two spellings
 * of one colour is the exact thing this table exists to prevent, so the
 * code is fixed from the moment the first variant carries it.
 */
export async function updateVariantOption(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    if (!id) return { error: await m("whichValue") };
    if (!name) return { error: await m("aNameRequired") };

    const [current] = await sql`
      select code from variant_option where id = ${id} and company_id = ${co}`;
    if (!current) return { error: await m("valueGone") };

    if (code && code !== current.code) {
      const [used] = await sql`
        select count(*)::int as n from item_variant_option where option_id = ${id}`;
      if (Number(used.n) > 0) {
        return {
          error: `The code cannot change once variants carry it — ${used.n} `
               + `already ${Number(used.n) === 1 ? "does" : "do"}, and their own codes `
               + `were built from ${current.code}. The name can be changed freely.`,
        };
      }
    }

    // What it physically is: typed sets it by hand, blank goes back to automatic.
    const physical = str(fd, "physical_value");
    await sql`
      update variant_option
         set name = ${name}, name_my = ${str(fd, "name_my") || null},
             code = ${code || current.code},
             physical_value = ${physical || null}, physical_is_manual = ${physical !== ""}
       where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("alreadyOnList", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

export async function deleteVariantOption(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    /**
     * What is standing in the way, by name.
     *
     * "3 variants are this value" tells somebody there is a problem and
     * nothing about what to do next. The codes are what they need: which
     * three, and whether any of them is real stock rather than a row made
     * by mistake ten minutes ago and safe to delete.
     */
    const blockers = await sql`
      select i.code, i.name,
             coalesce(s.qty, 0) as on_hand,
             (select count(*)::int from document_line dl where dl.item_id = i.id) as lines
        from item_variant_option ivo
        join item i on i.id = ivo.item_id
        left join (select item_id, sum(qty_on_hand) as qty
                     from v_stock_on_hand group by item_id) s on s.item_id = i.id
       where ivo.option_id = ${id}
       order by coalesce(s.qty, 0) desc, i.code`;

    if (blockers.length > 0) {
      const named = blockers.slice(0, 3).map((b: any) => b.code).join(", ");
      const rest = blockers.length > 3 ? ` and ${blockers.length - 3} more` : "";
      const held = blockers.filter((b: any) => Number(b.on_hand) !== 0);
      const onDocs = blockers.filter((b: any) => Number(b.lines) > 0);

      const why = held.length > 0
        ? ` ${held.length === 1 ? "One of them holds" : `${held.length} of them hold`} stock`
          + ` (${held.slice(0, 2).map((b: any) =>
                `${b.code}: ${Number(b.on_hand).toLocaleString("en-US",
                   { maximumFractionDigits: 2 })}`).join(", ")}).`
        : onDocs.length > 0
          ? ` ${onDocs.length === 1 ? "One of them appears" : `${onDocs.length} of them appear`}`
            + ` on posted documents.`
          : " None of them holds stock or appears on a document, so deleting those"
            + " variants first would free this value.";

      return {
        error: `${blockers.length} variant${blockers.length === 1 ? " is" : "s are"} this `
             + `value — ${named}${rest}.${why}`,
      };
    }
    await sql`delete from variant_option where id = ${id}
               and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

/** Moves one value up or down its list, since the order is meaningful. */
export async function moveVariantOption(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const dir = str(fd, "direction") === "up" ? -1 : 1;

    await sql.begin(async (tx) => {
      const [me] = await tx`
        select id, attribute_id, sort_order from variant_option
         where id = ${id} and company_id = ${co}`;
      if (!me) throw new Error(await m("valueGone"));
      const [swap] = dir < 0
        ? await tx`select id, sort_order from variant_option
                    where attribute_id = ${me.attribute_id} and sort_order < ${me.sort_order}
                    order by sort_order desc limit 1`
        : await tx`select id, sort_order from variant_option
                    where attribute_id = ${me.attribute_id} and sort_order > ${me.sort_order}
                    order by sort_order asc limit 1`;
      if (!swap) return;
      await tx`update variant_option set sort_order = ${swap.sort_order} where id = ${me.id}`;
      await tx`update variant_option set sort_order = ${me.sort_order} where id = ${swap.id}`;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/attributes");
  return { ok: true };
}

// ----------------------------------------------------------- attachments --

/**
 * What may be kept beside a document.
 *
 * A deliberately short list. Everything here is either a scan or a
 * photograph of one — the paper that arrived from outside — and an
 * attachment feature that accepts anything is a file share with an ERP
 * bolted to it. Checked against the browser's claim and then again against
 * the extension, because both are the uploader's word and agreeing with each
 * other is the least they can do.
 */
const ATTACHMENT_TYPES: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "image/heic": [".heic"],
};

/** Matches next.config's bodySizeLimit with room for the rest of the form. */
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** A document's files follow the document: its type's permission and the reader's branches, as on its page. */
async function mayTouchDocument(doc: Record<string, unknown>) {
  const user = await requireUser();
  if (!can(user, permissionForDocument(String(doc.doc_type)))) return false;
  if (typeof doc.id === "string" && await hidesPay(user, doc.id)) return false;
  const seen = await seenLocations();
  return !seen || (typeof doc.location_id === "string" && seen.includes(doc.location_id));
}

export async function uploadAttachment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requireUser();
  await assertShopWritable();
  try {
    const co = await companyId();
    const documentId = str(fd, "document_id");
    if (!documentId) return { error: "Which document?" };

    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose a file" };

    if (file.size > ATTACHMENT_MAX_BYTES) {
      return {
        error: `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)}MB — the limit is `
             + `${ATTACHMENT_MAX_BYTES / 1024 / 1024}MB. Scan it at a lower resolution, or `
             + `photograph the page instead.`,
      };
    }

    const allowedExts = ATTACHMENT_TYPES[file.type];
    const ext = file.name.includes(".")
      ? "." + file.name.split(".").pop()!.toLowerCase() : "";
    if (!allowedExts || !allowedExts.includes(ext)) {
      return {
        error: `${file.name} is not a kind of file that can be attached. `
             + `A PDF or a photograph — JPG, PNG, WebP or HEIC.`,
      };
    }

    // The document has to exist and belong to this company before anything
    // reaches the bucket: an upload against a bad id would otherwise leave an
    // object with no row to find it by.
    const [doc] = await sql`
      select id, doc_type, location_id from document where id = ${documentId} and company_id = ${co}`;
    if (!doc || !(await mayTouchDocument(doc))) return { error: "That document does not exist" };

    const body = Buffer.from(await file.arrayBuffer());
    // The type and the extension are the sender's claim; the first bytes are the file.
    if (sniff(body) !== ATTACHMENT_SNIFF[file.type]) {
      return { error: `${file.name} is not really a ${ext.slice(1).toUpperCase()} file. Attach the original PDF or photograph.` };
    }
    const key = newKey("attach", file.name);

    await putObject({
      bucket: "private", key, body, contentType: file.type, downloadName: file.name,
    });

    try {
      await sql`
        insert into document_attachment
          (company_id, document_id, r2_key, filename, mime, size_bytes, note)
        values
          (${co}, ${documentId}, ${key}, ${file.name}, ${file.type}, ${file.size},
           ${str(fd, "note") || null})`;
    } catch (e) {
      // The row is what makes the object findable. Without it the upload is
      // just litter, so it goes rather than being left behind.
      await deleteObject("private", key);
      throw e;
    }

    revalidatePath(`/documents/${documentId}`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Removes the row, then the object. Nothing here is posted, so nothing is reversed. */
export async function deleteAttachment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requireUser();
  await assertShopWritable();
  try {
    const co = await companyId();
    const id = str(fd, "attachment_id");
    if (!id) return { error: "Which file?" };

    // Only on a document this person may open, at a branch they may see.
    const [doc] = await sql`
      select d.id, d.doc_type, d.location_id from document_attachment a join document d on d.id = a.document_id
       where a.id = ${id} and a.company_id = ${co}`;
    if (!doc || !(await mayTouchDocument(doc))) return { error: "That file is already gone" };
    const [row] = await sql`
      delete from document_attachment
       where id = ${id} and company_id = ${co}
       returning r2_key, document_id`;
    if (!row) return { error: "That file is already gone" };

    await deleteObject("private", row.r2_key as string);
    revalidatePath(`/documents/${row.document_id}`);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

// --------------------------------------------------------------- drafts --

/**
 * Keep an unfinished voucher.
 *
 * Stores the form exactly as submitted rather than a parsed subset, so a
 * field added to the voucher next month is kept without this function
 * learning about it. Nothing is validated: the whole point is to hold work
 * that is not yet good enough to post.
 */
export async function saveInvoiceDraft(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("sales.post");
  try {
    const co = await companyId();
    // Whatever the form says it is, checked against the four the draft table
    // accepts rather than trusted — a hidden field is a suggestion.
    const KINDS = ["SALES_INVOICE", "PURCHASE_INVOICE",
                   "SALES_ORDER", "PURCHASE_ORDER"] as const;
    const asked = str(fd, "draft_doc_type") as (typeof KINDS)[number];
    const docType = KINDS.includes(asked) ? asked : "SALES_INVOICE";

    const payload: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      // Files have no place in a draft, and draft_id is the row's identity
      // rather than part of the form it holds.
      if (typeof v === "string" && k !== "draft_id") payload[k] = v;
    }

    // Indicative only, for the list. Tax is not applied — working it out
    // needs rate lookups the draft has no reason to do, and the real totals
    // are computed by the posting engine when it eventually posts.
    let total = num(fd, "delivery_fee");
    let lineCount = 0;
    try {
      const parsed = JSON.parse(String(fd.get("lines") ?? "[]"));
      if (Array.isArray(parsed)) {
        for (const l of parsed as Array<Record<string, unknown>>) {
          const qty = Number(l.qty) || 0;
          if (qty <= 0) continue;
          lineCount += 1;
          const price = Number(l.unitPrice) || 0;
          const disc = Number(l.discountPct) || 0;
          total += qty * price * (1 - disc / 100);
        }
      }
    } catch {
      // A payload we cannot read is still worth keeping; it just lists as nil.
    }

    if (!str(fd, "partner_id") && lineCount === 0) {
      return { error: "Nothing to save yet — choose a partner or enter a line" };
    }

    const { id } = await saveDocumentDraft({
      companyId: co,
      draftId: str(fd, "draft_id") || null,
      docType,
      partnerId: str(fd, "partner_id") || null,
      docDate: str(fd, "doc_date") || null,
      payload,
      total,
      lineCount,
    });

    revalidatePath({
      SALES_INVOICE: "/sales/invoices", PURCHASE_INVOICE: "/purchases/invoices",
      SALES_ORDER: "/sales/orders",     PURCHASE_ORDER: "/purchases/orders",
    }[docType]);
    return { ok: true, draftId: id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Throw a saved draft away, of any kind (2026-12-13). A draft lives only in
 * document_draft: nothing was posted, so nothing is reversed. The permission
 * is the one that posts that kind of document; the page goes back to its list.
 */
const DRAFT_HOME: Record<string, { perm: Permission; list: string }> = {
  SALES_INVOICE: { perm: "sales.post", list: "/sales/invoices" },
  SALES_ORDER: { perm: "sales.post", list: "/sales/orders" },
  PURCHASE_INVOICE: { perm: "purchase.post", list: "/purchases/invoices" },
  PURCHASE_ORDER: { perm: "purchase.post", list: "/purchases/orders" },
  GOODS_RECEIPT: { perm: "inventory.manage", list: "/purchases/receive" },
};
export async function deleteDraft(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requireUser();
  const co = await companyId();
  const id = str(fd, "draft_id");
  if (!isUuid(id)) return { error: "Which draft?" };
  const [d] = await sql`select doc_type from document_draft where id = ${id} and company_id = ${co}`;
  if (!d) return { error: "That draft is already gone." };
  const home = DRAFT_HOME[d.doc_type as string];
  if (!home) return { error: "That kind of draft cannot be deleted here." };
  await requirePermission(home.perm);
  await deleteDocumentDraft(co, id);
  revalidatePath(home.list);
  redirect(home.list);
}

/**
 * Keep a goods receipt half-scanned. A box of fifty phones is not always
 * scanned in one sitting, and the receipt cannot post until every unit has
 * its IMEI — so the work in hand is kept, as the form holds it, and nothing
 * moves until it posts.
 */
export async function saveReceiptDraft(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  try {
    const co = await companyId();
    const payload: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string" && k !== "draft_id" && k !== "idempotency_key") payload[k] = v;
    }
    let total = 0;
    let lineCount = 0;
    try {
      for (const l of JSON.parse(String(fd.get("lines") ?? "[]")) as Array<Record<string, unknown>>) {
        if (!(Number(l.qty) > 0)) continue;
        lineCount += 1;
        total += Number(l.qty) * (Number(l.unitCost) || 0);
      }
    } catch {
      // Kept regardless; it just lists as nil.
    }
    if (!str(fd, "partner_id") && lineCount === 0) {
      return { error: "Nothing to save yet — choose a supplier or enter a line" };
    }
    const { id } = await saveDocumentDraft({
      companyId: co,
      draftId: str(fd, "draft_id") || null,
      docType: "GOODS_RECEIPT",
      partnerId: str(fd, "partner_id") || null,
      docDate: str(fd, "doc_date") || null,
      payload, total, lineCount,
    });
    revalidatePath("/purchases/receive");
    return { ok: true, draftId: id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function discardReceiptDraft(fd: FormData): Promise<void> {
  await requirePermission("inventory.manage");
  const id = str(fd, "draft_id");
  if (id) await deleteDocumentDraft(await companyId(), id);
  revalidatePath("/purchases/receive");
}

// -------------------------------------------------------------- year end --

export async function closeFiscalYear(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  let docId: string;
  let moved: string;
  try {
    const co = await companyId();
    const fiscalYearId = str(fd, "fiscal_year_id");
    if (!fiscalYearId) return { error: "Choose a year" };

    const result = await postOnce(co, attemptKey(fd), (tx) =>
      postYearEndClose({ companyId: co, fiscalYearId, memo: str(fd, "memo") || null }, tx));
    const closed = result as { id: string; profit: number };
    docId = closed.id;
    // What the close did, not that it happened. "Year closed" left the reader
    // to go and find where the profit went.
    moved = `${closed.profit < 0 ? "Loss" : "Profit"} transferred to Retained `
          + `Earnings: ${money(Math.abs(closed.profit))}`;
    revalidatePath("/finance/year-end");
    revalidatePath("/documents");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  redirectWithToast(`/documents/${docId}`, moved);
}

export async function reopenYear(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const fiscalYearId = str(fd, "fiscal_year_id");
    const reason = str(fd, "reason").trim();
    if (!fiscalYearId) return { error: "Choose a year" };
    // A reopened year is a fact somebody has to justify later. The void
    // carries the sentence, so it is on the document rather than in a memory.
    if (!reason) {
      return { error: "Say why the year is being reopened — it goes on the reversal for good" };
    }
    await reopenFiscalYear({ companyId: co, fiscalYearId, reason });
    revalidatePath("/finance/year-end");
    revalidatePath("/documents");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * Opens the fiscal year just before the earliest, or just after the latest,
 * with its twelve monthly periods. Setup makes only the year it starts in, so
 * history from before it (an import of last year's invoices) had nowhere to
 * post: "No fiscal year covers 2026-01-01". Administrators only.
 */
export async function openFiscalYear(fd: FormData) {
  await requirePermission("settings.manage");
  const co = await companyId();
  const before = str(fd, "side") === "before";
  const code = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`fiscal-year:${co}`}, 0))`;
    const [edge] = await tx`
      select to_char(${before ? tx`min(start_date) - interval '12 months'` : tx`max(end_date) + 1`}, 'YYYY-MM-DD') as start
        from fiscal_year where company_id = ${co}`;
    if (!edge?.start) throw new Error("Set up the company first");
    const [y] = await tx`
      insert into fiscal_year (company_id, code, start_date, end_date)
      values (${co}, case when to_char(${edge.start}::date, 'MM-DD') = '01-01' then to_char(${edge.start}::date, 'YYYY')
                          else to_char(${edge.start}::date, 'YYYY') || '-' || to_char(${edge.start}::date + interval '1 year', 'YY') end,
              ${edge.start}::date, (${edge.start}::date + interval '1 year' - interval '1 day')::date)
      returning id, code`;
    await tx`
      insert into fiscal_period (company_id, fiscal_year_id, period_no, start_date, end_date, status)
      select ${co}, ${y.id}, g, (${edge.start}::date + make_interval(months => g - 1))::date,
             (${edge.start}::date + make_interval(months => g) - interval '1 day')::date, 'OPEN'
        from generate_series(1, 12) g`;
    return y.code as string;
  });
  revalidatePath("/finance/year-end");
  redirectWithToast("/finance/year-end", `Fiscal year ${code} opened`);
}

// ------------------------------------------------------ bank reconciliation --
//
// None of this posts, and none of it writes to journal_line. A match is its
// own row joining a statement line to a ledger line; unreconciling deletes
// that row. A charge on the statement that is missing from the books is not
// fixed here — it wants a bank payment voucher, which posts, and the match
// then points at that voucher's own line.

export async function previewBankStatement(
  content: string, filename: string, format: UploadFormat,
) {
  await requirePermission("accounting.post");
  await companyId();
  const { planBankStatement } = await import("./read-bank-statement");
  const rows = format === "xlsx" ? await xlsxToRows(content) : parseCsv(content);
  return { plan: planBankStatement(rows), filename };
}

export async function importBankStatement(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const u = await requirePermission("accounting.post");
  let run = 0;
  let statementId: string;
  try {
    run = await beginHeavy("import.bank", { companyId: u.companyId, who: u.id });
    const co = await companyId();
    const accountId = str(fd, "account_id");
    const content = str(fd, "file");
    const filename = str(fd, "filename") || "statement.csv";
    const format = (str(fd, "format") === "xlsx" ? "xlsx" : "csv") as UploadFormat;
    if (!accountId) return { error: "Choose which bank account this statement is for" };
    if (!content) return { error: "No file was uploaded" };

    const [acc] = await sql`
      select id from account
       where id = ${accountId} and company_id = ${co} and is_bank_account`;
    if (!acc) return { error: "That is not a bank account" };

    const { planBankStatement } = await import("./read-bank-statement");
    const rows = format === "xlsx" ? await xlsxToRows(content) : parseCsv(content);
    const plan = planBankStatement(rows);

    if (plan.rows.length === 0) {
      return {
        error: plan.skipped[0]?.why
          ?? "No transaction rows could be read from that file",
      };
    }

    const from = plan.from!;
    const to = plan.to!;
    // Not typed: the file's own running balance before its first row and
    // after its last (files run oldest or newest first).
    const bal = plan.rows.filter((r) => r.balance != null);
    const ends = bal.length ? (bal[0].txnDate <= bal.at(-1)!.txnDate ? [bal[0], bal.at(-1)!] : [bal.at(-1)!, bal[0]]) : null;
    const opening = fd.get("opening_balance") ? num(fd, "opening_balance") : ends ? ends[0].balance! - ends[0].amount : null;
    const closing = fd.get("closing_balance") ? num(fd, "closing_balance") : ends ? ends[1].balance! : null;

    // The same days imported twice list the same bank lines twice, and the
    // second copy can never match. Said, with the way through if meant.
    if (str(fd, "allow_overlap") !== "1") {
      const [over] = await sql`
        select statement_no, to_char(from_date, 'DD Mon YYYY') as f, to_char(to_date, 'DD Mon YYYY') as t from bank_statement
         where company_id = ${co} and account_id = ${accountId}
           and from_date <= ${to}::date and to_date >= ${from}::date
         order by from_date limit 1`;
      if (over) {
        return { error: `${over.statement_no} already covers ${over.f} to ${over.t} on this account, `
          + `so these days would be listed twice. Tick "Import anyway" only if this file holds different lines.` };
      }
    }

    statementId = await sql.begin(async (tx) => {
      const [{ n }] = await tx`
        select fn_next_document_no(${co}, 'BANK_STATEMENT', ${to}::date) as n`;
      const [st] = await tx`
        insert into bank_statement
          (company_id, account_id, statement_no, from_date, to_date,
           opening_balance, closing_balance, filename)
        values (${co}, ${accountId}, ${n}, ${from}::date, ${to}::date,
                ${opening}, ${closing}, ${filename})
        returning id`;
      for (const r of plan.rows) {
        await tx`
          insert into bank_statement_line
            (statement_id, line_no, txn_date, description, reference, amount, balance)
          values (${st.id}, ${r.lineNo}, ${r.txnDate}::date, ${r.description},
                  ${r.reference}, ${r.amount}, ${r.balance})`;
      }
      return st.id as string;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (run) await endHeavy(run);
  }
  revalidatePath("/finance/bank-reconciliation");
  redirectWithToast(`/finance/bank-reconciliation/${statementId}`, "Statement imported");
}

export async function matchBankLine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementLineId = str(fd, "statement_line_id");
    const journalLineId = str(fd, "journal_line_id");
    if (!statementLineId || !journalLineId) return { error: "Choose both sides of the match" };

    const [line] = await sql`
      select l.id, l.statement_id, l.status, s.account_id
        from bank_statement_line l
        join bank_statement s on s.id = l.statement_id
       where l.id = ${statementLineId} and s.company_id = ${co}`;
    if (!line) return { error: "That statement line no longer exists" };
    if (line.status === "MATCHED") return { error: "That line is already matched" };

    // The ledger line has to belong to the same bank account. Matching a
    // statement against a movement on a different account would reconcile
    // one account using another's money.
    const [ledger] = await sql`
      select journal_line_id, account_id, match_id from v_bank_ledger_line
       where journal_line_id = ${journalLineId} and company_id = ${co}`;
    if (!ledger) return { error: "That ledger line no longer exists" };
    if (ledger.account_id !== line.account_id) {
      return { error: "That entry is on a different bank account" };
    }
    if (ledger.match_id) return { error: "That entry is already reconciled" };

    await sql.begin(async (tx) => {
      await tx`
        insert into bank_reconciliation_match
          (company_id, statement_line_id, journal_line_id, note)
        values (${co}, ${statementLineId}, ${journalLineId}, ${str(fd, "note") || null})`;
      await tx`
        update bank_statement_line set status = 'MATCHED', ignore_reason = null
         where id = ${statementLineId}`;
    });
    revalidatePath(`/finance/bank-reconciliation/${line.statement_id}`);
  } catch (e) {
    if (isUniqueViolation(e)) return { error: "One of those lines is already matched" };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function unmatchBankLine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementLineId = str(fd, "statement_line_id");
    if (!statementLineId) return { error: "Choose a line" };

    const [line] = await sql`
      select l.id, l.statement_id from bank_statement_line l
        join bank_statement s on s.id = l.statement_id
       where l.id = ${statementLineId} and s.company_id = ${co}`;
    if (!line) return { error: "That statement line no longer exists" };

    await sql.begin(async (tx) => {
      // Waits for a "mark reconciled" on the same statement, which counts its
      // unmatched lines under the same lock.
      await tx`select id from bank_statement where id = ${line.statement_id} for update`;
      await tx`delete from bank_reconciliation_match
                where statement_line_id = ${statementLineId} and company_id = ${co}`;
      await tx`update bank_statement_line set status = 'UNMATCHED'
                where id = ${statementLineId}`;
    });
    revalidatePath(`/finance/bank-reconciliation/${line.statement_id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/** Set aside a line that is not ours to match — and say why. */
export async function ignoreBankLine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementLineId = str(fd, "statement_line_id");
    const unignore = str(fd, "unignore") === "1";
    if (!statementLineId) return { error: "Choose a line" };
    const reason = str(fd, "reason").trim();
    if (!unignore && !reason) {
      return { error: "Say why this line is being set aside — otherwise it just disappears" };
    }

    const [line] = await sql`
      select l.id, l.statement_id, l.status from bank_statement_line l
        join bank_statement s on s.id = l.statement_id
       where l.id = ${statementLineId} and s.company_id = ${co}`;
    if (!line) return { error: "That statement line no longer exists" };
    if (line.status === "MATCHED") {
      return { error: "That line is matched — unmatch it first" };
    }

    await sql`
      update bank_statement_line
         set status = ${unignore ? "UNMATCHED" : "IGNORED"},
             ignore_reason = ${unignore ? null : reason}
       where id = ${statementLineId}`;
    revalidatePath(`/finance/bank-reconciliation/${line.statement_id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * Match everything that can only mean one thing.
 *
 * Deliberately conservative: same amount to the kyat, within seven days, and
 * exactly one candidate on each side. Two ledger lines of 500,000 in the
 * same week are left alone — a wrong automatic match is worse than no
 * automatic match, because nobody re-checks the ones the machine did.
 */
export async function autoMatchBankStatement(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementId = str(fd, "statement_id");
    if (!statementId) return { error: "Choose a statement" };

    const [st] = await sql`
      select id, account_id, from_date, to_date from bank_statement
       where id = ${statementId} and company_id = ${co}`;
    if (!st) return { error: "That statement no longer exists" };

    const lines = await sql`
      select id, txn_date, amount from bank_statement_line
       where statement_id = ${statementId} and status = 'UNMATCHED'
       order by line_no`;

    const candidates = await sql`
      select journal_line_id, entry_date, amount from v_bank_ledger_line
       where company_id = ${co} and account_id = ${st.account_id}
         and match_id is null
         and entry_date >= (${st.from_date}::date - interval '45 days')
         and entry_date <= (${st.to_date}::date + interval '15 days')`;

    const used = new Set<string>();
    let matched = 0;

    for (const l of lines) {
      const near = candidates.filter((c: Record<string, unknown>) => {
        if (used.has(String(c.journal_line_id))) return false;
        if (Math.abs(Number(c.amount) - Number(l.amount)) > 0.0001) return false;
        const days = Math.abs(
          (new Date(String(c.entry_date)).getTime()
            - new Date(String(l.txn_date)).getTime()) / 86_400_000);
        return days <= 7;
      });
      if (near.length !== 1) continue;

      const jl = String(near[0].journal_line_id);
      await sql.begin(async (tx) => {
        await tx`
          insert into bank_reconciliation_match
            (company_id, statement_line_id, journal_line_id, note)
          values (${co}, ${l.id}, ${jl}, 'Matched automatically: same amount, within 7 days')`;
        await tx`update bank_statement_line set status = 'MATCHED' where id = ${l.id}`;
      });
      used.add(jl);
      matched += 1;
    }

    revalidatePath(`/finance/bank-reconciliation/${statementId}`);
    return matched === 0
      ? { error: "Nothing could be matched without a judgement call — match by hand below." }
      : { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function setBankStatementStatus(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementId = str(fd, "statement_id");
    const status = str(fd, "status");
    if (!statementId) return { error: "Choose a statement" };
    if (!["OPEN", "RECONCILED"].includes(status)) return { error: "Not a statement status" };

    // Decided and written in one transaction with the statement locked, so a
    // line unmatched at the same moment cannot slip under a "reconciled".
    const refused = await sql.begin(async (tx) => {
      const [st] = await tx`
        select s.id from bank_statement s
         where s.id = ${statementId} and s.company_id = ${co} for update`;
      if (!st) return "That statement no longer exists";
      const [{ unmatched }] = await tx`
        select count(*)::int as unmatched from bank_statement_line l
         where l.statement_id = ${statementId} and l.status = 'UNMATCHED'`;
      if (status === "RECONCILED" && unmatched > 0) {
        return `${unmatched} line${unmatched === 1 ? " is" : "s are"} still `
             + `unexplained. Match each one, or set it aside with a reason, before `
             + `calling the statement reconciled.`;
      }
      if (status === "RECONCILED") {
        const { bankRecPosition, recRefusal } = await import("./bank-rec");
        const p = await bankRecPosition(co, statementId, tx as unknown as typeof sql);
        const why = p && recRefusal(p);
        if (why) return why;
      }
      await tx`update bank_statement set status = ${status}
                 where id = ${statementId} and company_id = ${co}`;
      return null;
    });
    if (refused) return { error: refused };
    revalidatePath(`/finance/bank-reconciliation/${statementId}`);
    revalidatePath("/finance/bank-reconciliation");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/** The bank's own opening and closing balance for the statement, as printed on it. */
export async function setBankStatementBalances(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementId = str(fd, "statement_id");
    const read = (k: string) => {
      const t = str(fd, k).replace(/,/g, "").trim();
      return t === "" ? null : Number(t);
    };
    const opening = read("opening_balance"); const closing = read("closing_balance");
    if ([opening, closing].some((x) => x != null && !Number.isFinite(x))) return { error: "A balance is not a number" };
    const [st] = await sql`
      update bank_statement set opening_balance = ${opening}, closing_balance = ${closing}
       where id = ${statementId} and company_id = ${co} and status = 'OPEN'
       returning id`;
    if (!st) return { error: "Reopen the statement to change its balances" };
    revalidatePath(`/finance/bank-reconciliation/${statementId}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function deleteBankStatement(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const statementId = str(fd, "statement_id");
    if (!statementId) return { error: "Choose a statement" };
    // Cascades to its lines and their matches. Nothing in the ledger moves,
    // which is exactly why deleting an imported statement is safe: it was
    // never a financial record, only a comparison against one.
    await sql`delete from bank_statement where id = ${statementId} and company_id = ${co}`;
    revalidatePath("/finance/bank-reconciliation");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  redirectWithToast("/finance/bank-reconciliation", "Statement deleted");
}

// ------------------------------------------------------- partner categories --
//
// What kind of shop a customer is. Classification only: it sets no price, no
// credit limit and no terms, because those were agreed with the shop and
// live on the shop.

export async function createPartnerCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const name = str(fd, "name");
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    await sql`
      insert into partner_category (company_id, code, name, name_my, note, sort_order, kind)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null},
              ${str(fd, "note") || null}, ${num(fd, "sort_order")},
              ${str(fd, "kind") === "SUPPLIER" ? "SUPPLIER" : "CUSTOMER"})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/partners/categories");
  redirectWithToast("/partners/categories", await m("categoryAdded"));
}

export async function updatePartnerCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    if (!id) return { error: await m("chooseCategory") };
    if (!name) return { error: await m("nameRequired") };

    await sql`
      update partner_category
         set name = ${name}, name_my = ${str(fd, "name_my") || null},
             note = ${str(fd, "note") || null},
             sort_order = ${num(fd, "sort_order")}
       where id = ${id} and company_id = ${co}`;
    revalidatePath("/partners/categories");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function setPartnerCategoryActive(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseCategory") };
    await sql`update partner_category set is_active = ${str(fd, "active") === "1"}
               where id = ${id} and company_id = ${co}`;
    revalidatePath("/partners/categories");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * Hard delete, and only for a category nothing is filed under.
 *
 * Deleting one that customers sit in would blank their classification
 * silently — the foreign key is nullable, so nothing would complain. A
 * category in use is deactivated instead, which takes it off the pickers and
 * leaves the customers who are in it still saying what they are.
 */
export async function deletePartnerCategory(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseCategory") };

    const [inUse] = await sql`
      select count(*)::int as n from business_partner
       where category_id = ${id} and company_id = ${co}`;
    if (Number(inUse.n) > 0) {
      return {
        error: `${inUse.n} partner${Number(inUse.n) === 1 ? " is" : "s are"} filed under `
             + `this category — deactivate it instead of deleting it.`,
      };
    }
    await sql`delete from partner_category where id = ${id} and company_id = ${co}`;
    revalidatePath("/partners/categories");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

// -------------------------------------------------------------------- routes --
//
// A beat: the same shops, on the same days, normally with the same people.
// Nothing here posts and nothing here fires by itself — a route is a
// template somebody presses a button against on the morning of the run.

function weekdaysFrom(fd: FormData): number[] {
  return fd.getAll("weekday").map((d) => Number(d)).filter((d) => d >= 1 && d <= 7);
}

export async function createRoute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const code = str(fd, "code").toUpperCase();
  let routeId: string;
  try {
    const co = await companyId();
    const name = str(fd, "name");
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const [r] = await sql`
      insert into route (company_id, code, name, location_id, salesman_id,
                         driver_id, vehicle_id, weekdays, note)
      values (${co}, ${code}, ${name}, ${str(fd, "location_id") || null},
              ${str(fd, "salesman_id") || null}, ${str(fd, "driver_id") || null},
              ${str(fd, "vehicle_id") || null}, ${weekdaysFrom(fd)},
              ${str(fd, "note") || null})
      returning id`;
    routeId = r.id as string;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/routes");
  redirectWithToast(`/logistics/routes/${routeId}`, "Route created");
}

export async function updateRoute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");
    if (!id) return { error: "Choose a route" };
    if (!name) return { error: await m("nameRequired") };

    await sql`
      update route
         set name = ${name}, location_id = ${str(fd, "location_id") || null},
             salesman_id = ${str(fd, "salesman_id") || null},
             driver_id = ${str(fd, "driver_id") || null},
             vehicle_id = ${str(fd, "vehicle_id") || null},
             weekdays = ${weekdaysFrom(fd)},
             note = ${str(fd, "note") || null}
       where id = ${id} and company_id = ${co}`;
    revalidatePath(`/logistics/routes/${id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function setRouteActive(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a route" };
    await sql`update route set is_active = ${str(fd, "active") === "1"}
               where id = ${id} and company_id = ${co}`;
    revalidatePath("/logistics/routes");
    revalidatePath(`/logistics/routes/${id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function addRouteStops(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const routeId = str(fd, "route_id");
    const partnerIds = fd.getAll("partner_id").map(String).filter(Boolean);
    if (!routeId) return { error: "Choose a route" };
    if (partnerIds.length === 0) return { error: "Tick at least one customer" };

    const [route] = await sql`
      select id from route where id = ${routeId} and company_id = ${co}`;
    if (!route) return { error: "That route no longer exists" };

    await sql.begin(async (tx) => {
      const [{ n }] = await tx`
        select coalesce(max(seq), 0) as n from route_stop where route_id = ${routeId}`;
      let seq = Number(n);
      for (const partnerId of partnerIds) {
        seq += 1;
        await tx`
          insert into route_stop (route_id, seq, partner_id)
          values (${routeId}, ${seq}, ${partnerId})
          on conflict (route_id, partner_id) do nothing`;
      }
    });
    revalidatePath(`/logistics/routes/${routeId}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function removeRouteStop(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const stopId = str(fd, "stop_id");
    if (!stopId) return { error: "Choose a stop" };
    const [stop] = await sql`
      select rs.id, rs.route_id from route_stop rs
        join route r on r.id = rs.route_id
       where rs.id = ${stopId} and r.company_id = ${co}`;
    if (!stop) return { error: "That stop no longer exists" };

    // Taking a shop off the beat changes the plan, never a trip already
    // generated from it — those are records of journeys that happened.
    await sql`delete from route_stop where id = ${stopId}`;
    revalidatePath(`/logistics/routes/${stop.route_id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function reorderRouteStops(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const routeId = str(fd, "route_id");
    const order = fd.getAll("stop_id").map(String).filter(Boolean);
    if (!routeId || order.length === 0) return { error: "Nothing to reorder" };
    const [route] = await sql`
      select id from route where id = ${routeId} and company_id = ${co}`;
    if (!route) return { error: "That route no longer exists" };

    await sql.begin(async (tx) => {
      for (const [i, stopId] of order.entries()) {
        await tx`update route_stop set seq = ${i + 1}
                  where id = ${stopId} and route_id = ${routeId}`;
      }
    });
    revalidatePath(`/logistics/routes/${routeId}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * Today's trip, from the standing beat.
 *
 * Each shop on the route becomes a stop. Where goods are already waiting for
 * that shop — a posted delivery not on any running trip — each delivery
 * becomes its own stop at that shop's position, because the driver hands
 * over one document at a time and the shop signs for each. A shop with
 * nothing waiting still gets a stop: on a pre-sale round the whole point of
 * the call is to come back with an order.
 *
 * The route's people and truck are copied on to the trip rather than read
 * through it. The beat says who usually goes; the trip records who went, and
 * changing the beat next month must not rewrite last Tuesday.
 */
export async function generateTripFromRoute(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  let tripId: string;
  try {
    const co = await companyId();
    const routeId = str(fd, "route_id");
    const tripDate = str(fd, "trip_date");
    if (!routeId) return { error: "Choose a route" };
    if (!tripDate) return { error: "Choose the day it runs" };

    const [route] = await sql`
      select * from route where id = ${routeId} and company_id = ${co}`;
    if (!route) return { error: "That route no longer exists" };
    if (!route.is_active) return { error: "That route is retired" };

    const stops = await sql`
      select rs.partner_id from route_stop rs
       where rs.route_id = ${routeId} order by rs.seq`;
    if (stops.length === 0) {
      return { error: "That route has no shops on it yet" };
    }

    const [already] = await sql`
      select trip_no from delivery_trip
       where route_id = ${routeId} and trip_date = ${tripDate}::date
         and status <> 'CANCELLED'`;
    if (already) {
      return { error: `${already.trip_no} already runs this route on that day` };
    }

    tripId = await sql.begin(async (tx) => {
      const [{ n }] = await tx`
        select fn_next_document_no(${co}, 'DELIVERY_TRIP', ${tripDate}::date) as n`;
      const [t] = await tx`
        insert into delivery_trip
          (company_id, trip_no, trip_date, location_id, vehicle_id, driver_id,
           salesman_id, route_id, note)
        values (${co}, ${n}, ${tripDate}::date, ${route.location_id},
                ${route.vehicle_id}, ${route.driver_id}, ${route.salesman_id},
                ${routeId}, ${route.note})
        returning id`;

      let seq = 0;
      for (const rs of stops) {
        const waiting = await tx`
          select d.id from document d
           where d.company_id = ${co}
             and d.partner_id = ${rs.partner_id}
             and (d.driver_id is null or d.driver_id = ${route.driver_id})
             and ${uncarried()}
           order by d.doc_date, d.doc_no`;

        if (waiting.length === 0) {
          seq += 1;
          await tx`
            insert into delivery_trip_stop (trip_id, seq, partner_id)
            values (${t.id}, ${seq}, ${rs.partner_id})`;
        } else {
          for (const w of waiting) {
            seq += 1;
            await tx`
              insert into delivery_trip_stop (trip_id, seq, partner_id, document_id)
              values (${t.id}, ${seq}, ${rs.partner_id}, ${w.id})`;
          }
        }
      }
      await checkTripGoods(tx, t.id);
      return t.id as string;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/trips");
  redirectWithToast(`/logistics/trips/${tripId}`, "Trip generated from the route");
}

// ------------------------------------------------------------ delivery trips --
//
// None of this posts. A trip records who carried goods that already left the
// warehouse, so every action below writes to the trip tables and nothing
// else — no journal, no stock, no document status. That is the whole reason
// it lives here rather than in posting.ts.

export async function createVehicle(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const plate = str(fd, "plate_no");
    if (!code) return { error: await m("codeRequired") };
    if (!plate) return { error: "Plate number is required — it is what the yard calls it" };

    await sql`
      insert into vehicle (company_id, code, plate_no, name, capacity_note)
      values (${co}, ${code}, ${plate}, ${str(fd, "name") || null},
              ${str(fd, "capacity_note") || null})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/vehicles");
  redirectWithToast("/logistics/vehicles", "Vehicle added");
}

export async function updateVehicle(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a vehicle" };
    const plate = str(fd, "plate_no");
    if (!plate) return { error: "Plate number is required" };
    await sql`
      update vehicle
         set plate_no = ${plate}, name = ${str(fd, "name") || null},
             capacity_note = ${str(fd, "capacity_note") || null}
       where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/vehicles");
  return { ok: true };
}

export async function setVehicleActive(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a vehicle" };
    await sql`update vehicle set is_active = ${str(fd, "active") === "1"}
               where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/vehicles");
  return { ok: true };
}

export async function createDriver(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const name = str(fd, "name");
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    await sql`
      insert into driver (company_id, code, name, name_my, phone, licence_no)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null},
              ${str(fd, "phone") || null}, ${str(fd, "licence_no") || null})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/drivers");
  revalidatePath("/sales/deliver/carriers");
  redirectWithToast(str(fd, "back") === "/logistics/drivers" ? "/logistics/drivers" : "/sales/deliver/carriers", "Driver added");
}

export async function updateDriver(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a driver" };
    const name = str(fd, "name");
    if (!name) return { error: await m("nameRequired") };
    await sql`
      update driver
         set name = ${name}, name_my = ${str(fd, "name_my") || null},
             phone = ${str(fd, "phone") || null},
             licence_no = ${str(fd, "licence_no") || null}
       where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/drivers");
  revalidatePath("/sales/deliver/carriers");
  return { ok: true };
}

export async function setDriverActive(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a driver" };
    await sql`update driver set is_active = ${str(fd, "active") === "1"}
               where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/drivers");
  revalidatePath("/sales/deliver/carriers");
  return { ok: true };
}

// ------------------------------------------------ couriers (Delivery menu) --
// A courier is a partner with a tick. These three set only what a courier
// needs, so adding one never opens the full partner form.

const couriersChanged = () => { for (const p of ["/sales/deliver/carriers", "/receivables/couriers", "/partners"]) revalidatePath(p); };

export async function createCourier(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  const code = str(fd, "code").toUpperCase(), name = str(fd, "name"), known = str(fd, "partner_id"), fee = feeMode(fd) ?? "DEDUCTED";
  try {
    const co = await companyId();
    if (known) {
      const [p] = await sql`update business_partner set is_courier = true, cod_fee_mode = ${fee}
                             where id = ${known} and company_id = ${co} and is_supplier and is_active returning id`;
      if (!p) return { error: "That supplier is no longer in use. Choose another, or add a new company." };
    } else {
      if (!code) return { error: await m("codeRequired") };
      if (!name) return { error: await m("nameRequired") };
      await sql`insert into business_partner (company_id, code, name, phone, is_customer, is_supplier, is_courier, cod_fee_mode)
                values (${co}, ${code}, ${name}, ${str(fd, "phone") || null}, false, false, true, ${fee})`;
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  couriersChanged();
  redirectWithToast("/sales/deliver/carriers", "Courier added");
}

export async function updateCourier(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  try {
    const name = str(fd, "name");
    if (!name) return { error: await m("nameRequired") };
    await sql`update business_partner set name = ${name}, phone = ${str(fd, "phone") || null}, cod_fee_mode = coalesce(${feeMode(fd)}, cod_fee_mode)
               where id = ${str(fd, "id")} and company_id = ${await companyId()} and is_courier`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  couriersChanged();
  return { ok: true };
}

/** Retired: a company that is only a courier goes out of use; one we also buy from or sell to just stops being a courier. */
export async function setCourierActive(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("partners.manage");
  const on = str(fd, "active") === "1";
  try {
    await sql`update business_partner
                 set is_active = case when is_customer or is_supplier or is_hundi then is_active or ${on} else ${on} end,
                     is_courier = ${on} or not (is_customer or is_supplier or is_hundi)
               where id = ${str(fd, "id")} and company_id = ${await companyId()} and is_courier`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  couriersChanged();
  return { ok: true };
}

/** A trip, with the deliveries ticked on the form as its first stops. */
export async function createTrip(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  let tripId: string;
  try {
    const co = await companyId();
    const tripDate = str(fd, "trip_date");
    if (!tripDate) return { error: "A trip needs a date" };

    const documentIds = fd.getAll("document_id").map(String).filter(Boolean);

    tripId = await sql.begin(async (tx) => {
      const [{ n }] = await tx`
        select fn_next_document_no(${co}, 'DELIVERY_TRIP', ${tripDate}::date) as n`;
      const [t] = await tx`
        insert into delivery_trip
          (company_id, trip_no, trip_date, location_id, vehicle_id, driver_id,
           salesman_id, note)
        values (${co}, ${n}, ${tripDate}::date, ${str(fd, "location_id") || null},
                ${str(fd, "vehicle_id") || null}, ${str(fd, "driver_id") || null},
                ${str(fd, "salesman_id") || null}, ${str(fd, "note") || null})
        returning id`;
      for (const [i, docId] of documentIds.entries()) {
        await tx`
          insert into delivery_trip_stop (trip_id, seq, document_id)
          values (${t.id}, ${i + 1}, ${docId})`;
      }
      await checkTripGoods(tx, t.id);
      return t.id as string;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/logistics/trips");
  redirectWithToast(`/logistics/trips/${tripId}`, "Trip created");
}

export async function addTripStops(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const tripId = str(fd, "trip_id");
    const documentIds = fd.getAll("document_id").map(String).filter(Boolean);
    if (!tripId) return { error: "Choose a trip" };
    if (documentIds.length === 0) return { error: "Tick at least one delivery" };

    const [trip] = await sql`
      select status from delivery_trip where id = ${tripId} and company_id = ${co}`;
    if (!trip) return { error: "That trip no longer exists" };
    if (trip.status === "CLOSED" || trip.status === "CANCELLED") {
      return { error: `A ${String(trip.status).toLowerCase()} trip cannot take new stops` };
    }

    await sql.begin(async (tx) => {
      const [{ n }] = await tx`
        select coalesce(max(seq), 0) as n from delivery_trip_stop where trip_id = ${tripId}`;
      let seq = Number(n);
      for (const docId of documentIds) {
        seq += 1;
        await tx`
          insert into delivery_trip_stop (trip_id, seq, document_id)
          values (${tripId}, ${seq}, ${docId})
          on conflict (trip_id, document_id) do nothing`;
      }
      await checkTripGoods(tx, tripId);
    });
    revalidatePath(`/logistics/trips/${tripId}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function removeTripStop(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const stopId = str(fd, "stop_id");
    if (!stopId) return { error: "Choose a stop" };

    const [stop] = await sql`
      select s.id, s.trip_id, s.status, t.status as trip_status
        from delivery_trip_stop s
        join delivery_trip t on t.id = s.trip_id
       where s.id = ${stopId} and t.company_id = ${co}`;
    if (!stop) return { error: "That stop no longer exists" };
    // A stop that has an answer is a record of what happened, not a plan.
    if (stop.status !== "PENDING") {
      return { error: "That stop has already been answered — it is a record of the journey now" };
    }

    await sql`delete from delivery_trip_stop where id = ${stopId}`;
    revalidatePath(`/logistics/trips/${stop.trip_id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * The running order, rewritten from a list of stop ids.
 *
 * Every seq is set inside one transaction, which the deferred unique on
 * (trip_id, seq) exists for: an immediate check fails halfway through a swap
 * because two stops briefly share a number.
 */
export async function reorderTripStops(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const tripId = str(fd, "trip_id");
    const order = fd.getAll("stop_id").map(String).filter(Boolean);
    if (!tripId || order.length === 0) return { error: "Nothing to reorder" };

    const [trip] = await sql`
      select id from delivery_trip where id = ${tripId} and company_id = ${co}`;
    if (!trip) return { error: "That trip no longer exists" };

    await sql.begin(async (tx) => {
      for (const [i, stopId] of order.entries()) {
        await tx`
          update delivery_trip_stop set seq = ${i + 1}
           where id = ${stopId} and trip_id = ${tripId}`;
      }
    });
    revalidatePath(`/logistics/trips/${tripId}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/** What happened at one stop. Proof of delivery, not a posting. */
export async function answerTripStop(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const stopId = str(fd, "stop_id");
    const status = str(fd, "status");
    if (!stopId) return { error: "Choose a stop" };
    if (!["PENDING", "DELIVERED", "FAILED"].includes(status)) {
      return { error: "A stop is pending, delivered, or failed" };
    }
    const reason = str(fd, "failure_reason");
    if (status === "FAILED" && !reason.trim()) {
      return { error: "Say why it failed — shop shut, money not ready, nobody there" };
    }

    const [stop] = await sql`
      select s.trip_id, s.document_id, d.doc_type, d.source_document_id,
             exists (select 1 from location b where b.id = d.to_location_id and b.transit_for = 'CUSTOMER') as parcel,
             coalesce((select i.ar_on_handover from document i where i.id = d.source_document_id), false) as cod
        from delivery_trip_stop s
        join delivery_trip t on t.id = s.trip_id
        left join document d on d.id = s.document_id
       where s.id = ${stopId} and t.company_id = ${co}`;
    if (!stop) return { error: "That stop no longer exists" };

    /* A cash-on-delivery parcel is released only against payment (0233), so
       the stop answers through the same rule as the invoice: delivered means
       Confirm payment & hand over; failed is a not-home attempt kept for retry.
       Any other parcel is received by the customer, and its sale posts now (0300). */
    if (stop.parcel) {
      if (status === "DELIVERED" && !stop.cod) {
        await sql.begin((tx) => confirmReceived(tx, { companyId: co, parcelId: stop.document_id as string, docDate: todayLocal() }));
        revalidatePath(`/logistics/trips/${stop.trip_id}`);
        revalidatePath(`/documents/${stop.source_document_id}`);
        return { ok: true };
      }
      if (status === "DELIVERED") {
        return { error: "Cash on delivery: open the invoice and use Paid and delivered, so the phone is released only when it is paid." };
      }
      if (status === "FAILED") {
        await sql.begin((tx) => codNotHome(tx, { companyId: co, parcelId: stop.document_id as string, reason: reason.trim() }));
        revalidatePath(`/logistics/trips/${stop.trip_id}`);
        revalidatePath(`/documents/${stop.source_document_id}`);
        return { ok: true };
      }
    }
    if (status === "DELIVERED" && stop.doc_type === "DELIVERY") {
      await sql`
        insert into dispatch_event (company_id, parcel_id, invoice_id, kind)
        select ${co}, ${stop.document_id}, ${stop.source_document_id}, 'DELIVERED'
         where not exists (select 1 from dispatch_event where parcel_id = ${stop.document_id} and kind = 'DELIVERED')`;
    }

    await sql`
      update delivery_trip_stop
         set status = ${status},
             delivered_at = ${status === "DELIVERED" ? sql`now()` : null},
             failure_reason = ${status === "FAILED" ? reason.trim() : null}
       where id = ${stopId}`;
    revalidatePath(`/logistics/trips/${stop.trip_id}`);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

/**
 * Where the trip is in its journey.
 *
 * Closing is refused while a stop is still pending, because the evening
 * question is exactly the one a half-answered trip cannot answer. Cancelling
 * is for a trip that never left; one that went out and went badly is closed
 * with failed stops, which is a truer record.
 */
export async function setTripStatus(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const tripId = str(fd, "trip_id");
    const status = str(fd, "status");
    if (!tripId) return { error: "Choose a trip" };
    if (!["PLANNED", "DISPATCHED", "CLOSED", "CANCELLED"].includes(status)) {
      return { error: "Not a trip status" };
    }

    const [trip] = await sql`
      select t.status,
             (select count(*) from delivery_trip_stop s
               where s.trip_id = t.id and s.status = 'PENDING') as pending,
             (select count(*) from delivery_trip_stop s where s.trip_id = t.id) as stops
        from delivery_trip t
       where t.id = ${tripId} and t.company_id = ${co}`;
    if (!trip) return { error: "That trip no longer exists" };

    if (status === "DISPATCHED" && Number(trip.stops) === 0) {
      return { error: "A trip with no stops has nowhere to go" };
    }
    if (status === "CLOSED" && Number(trip.pending) > 0) {
      return {
        error: `${trip.pending} stop${Number(trip.pending) === 1 ? " is" : "s are"} still `
             + `unanswered. Mark each one delivered or failed before closing the trip.`,
      };
    }
    if (status === "CANCELLED" && trip.status === "CLOSED") {
      return { error: "A closed trip is a record of a journey that happened" };
    }

    await sql`
      update delivery_trip
         set status = ${status},
             departed_at = ${status === "DISPATCHED" ? sql`now()` : sql`departed_at`},
             closed_at = ${status === "CLOSED" ? sql`now()` : sql`closed_at`}
       where id = ${tripId} and company_id = ${co}`;
    revalidatePath(`/logistics/trips/${tripId}`);
    revalidatePath("/logistics/trips");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

export async function createSalesman(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = await m("salespersonAdded");
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();

    const name = str(fd, "name");

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`select 1 from salesman where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      insert into salesman (company_id, code, name, name_my, phone, location_id, commission_pct)
      values (${co}, ${code}, ${name}, ${str(fd, "name_my") || null}, ${str(fd, "phone") || null},
              ${str(fd, "location_id") || null}, ${num(fd, "commission_pct")})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/salespersons");
  redirectWithToast("/salespersons", toastMsg);
}

export async function updateSalesman(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = await m("salespersonUpdated");

  try {
    const co = await companyId();

    const id = str(fd, "id");
    const code = str(fd, "code").toUpperCase();
    const name = str(fd, "name");

    if (!id) return { error: await m("chooseSalesperson") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const dup = await sql`
      select 1 from salesman where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    await sql`
      update salesman set
        code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
        phone = ${str(fd, "phone") || null}, location_id = ${str(fd, "location_id") || null},
        commission_pct = ${num(fd, "commission_pct")}, is_active = ${fd.get("is_active") === "on"}
      where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/salespersons");
  redirectWithToast("/salespersons", toastMsg);
}

export async function deactivateSalesman(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseSalesperson") };

    await sql`update salesman set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/salespersons");
  redirectWithToast("/salespersons", await m("salespersonDeactivated"));
}

/** Puts back what deactivateSalesman retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateSalesman(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseSalesperson") };

    await sql`update salesman set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/salespersons");
  redirectWithToast("/salespersons", await m("salespersonReactivated"));
}

export async function deleteSalesman(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("chooseSalesperson") };

    await sql`delete from salesman where id = ${id} and company_id = ${co}`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: await m("salespersonInUse") };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/salespersons");
  redirectWithToast("/salespersons", await m("salespersonDeleted"));
}

// ------------------------------------------------------ stock adjustments --

function parseAdjustmentLines(fd: FormData): AdjustmentLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the lines");

  return parsed
    .map((l: any) => ({
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      unitCost: l.unitCost !== "" && l.unitCost != null ? Number(l.unitCost) : undefined,
      // The lot found stock belongs to. Dropped for a loss, which consumes
      // layers FIFO already chose, and dropped here rather than trusted from
      // the form — the engine refuses a tracked increase without one.
      batchNo: l.batchNo ? String(l.batchNo) : null,
      expiryDate: l.expiryDate ? String(l.expiryDate) : null,
      serials: serialFields(l).serials,
      // Checked against the company's receipts before posting (createStockAdjustment).
      sourceLineId: typeof l.sourceLineId === "string" && /^[0-9a-f-]{36}$/i.test(l.sourceLineId) ? l.sourceLineId : null,
    }))
    .filter((l) => l.itemId && l.qty !== 0);
}

export async function createStockAdjustment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  let docId: string;
  let toastMsg = "Stock adjustment posted";

  try {
    const co = await companyId();
    const lines = parseAdjustmentLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));
    const writeOff = str(fd, "reason") === "DAMAGE";
    const openingCount = str(fd, "reason") === "OPENING";
    // It moves equity, so it is the books' call as well as the stockroom's.
    if (openingCount) await requirePermission("accounting.post");
    // A line may name the receipt line its stock arrived on; only a goods
    // receipt line of this company, for the same item, is kept.
    const linked = lines.filter((l) => l.sourceLineId);
    if (linked.length > 0) {
      const ok = await sql`
        select dl.id, dl.item_id from document_line dl join document d on d.id = dl.document_id
         where dl.id = any(${linked.map((l) => l.sourceLineId!)}::uuid[])
           and d.company_id = ${co} and d.doc_type = 'GOODS_RECEIPT'`;
      for (const l of linked) {
        if (!ok.some((r) => r.id === l.sourceLineId && r.item_id === l.itemId)) l.sourceLineId = null;
      }
    }

    // Opened from a stock count (0261): the differences it covers are settled by it.
    const countId = /^[0-9a-f-]{36}$/i.test(str(fd, "count_id")) ? str(fd, "count_id") : null;
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const r = await postStockAdjustment({
        writeOff,
        openingCount,
        companyId: co,
        locationId: str(fd, "location_id"),
        docDate: str(fd, "doc_date"),
        receivedAt: dateTime(fd, "doc_date", "received_time"),
        memo: str(fd, "memo") || (openingCount ? "Opening count was wrong" : null),
        reference: str(fd, "reference") || null,
        lines,
      }, tx);
      if (countId) await settleCountLines(tx, co, countId, writeOff, r.id, lines);
      return r;
    });

    docId = result.id;
    toastMsg = `Adjustment ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  revalidatePath("/inventory/movements");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// -------------------------------------------------------- stock transfers --

function parseTransferLines(fd: FormData): TransferLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the lines");

  return parsed
    .map((l: any) => ({ itemId: String(l.itemId ?? ""), qty: Number(l.qty), uomId: l.uomId ? String(l.uomId) : null, serials: serialFields(l).serials }))
    .filter((l) => l.itemId && l.qty > 0);
}

export async function createStockTransfer(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  let docId: string;
  let toastMsg = "Transfer posted";

  try {
    const co = await companyId();
    const lines = parseTransferLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    const fromLocationId = str(fd, "from_location_id");
    const toLocationId = str(fd, "to_location_id");
    if (!fromLocationId) return { error: "Choose a source warehouse" };
    if (!toLocationId) return { error: "Choose a destination warehouse" };
    if (fromLocationId === toLocationId) return { error: "Choose two different warehouses" };
    // Stock may be sent to another branch, never taken out of one.
    await assertMyBranch(fromLocationId);
    const mine = await myLocations();

    let waitsFor = "";
    const result = await postOnce(co, attemptKey(fd), async (tx) => {
      const sent = await sendTransfer(tx, {
      mine,
      companyId: co,
      fromLocationId,
      toLocationId,
      docDate: str(fd, "doc_date"),
      receivedAt: dateTime(fd, "doc_date", "received_time"),
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      lines,
      });
      if (sent.waits) waitsFor = sent.to;
      return sent;
    });

    docId = result.id;
    toastMsg = waitsFor ? `${result.docNo} sent. ${waitsFor} confirms it when it arrives.` : `Transfer ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/items");
  revalidatePath("/items/stock");
  revalidatePath("/inventory/movements");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// ------------------------------------------------------------ reorder points --

export async function createReorderPoint(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    if (!(await planHas("low_stock_alerts"))) return { error: "Low-stock alerts and reorder points are part of the Standard and Advanced packages" };
    const itemId = str(fd, "item_id");
    const locationId = str(fd, "location_id");
    const minQty = num(fd, "min_qty");
    // A maximum as well makes it Min–max: below the minimum, order up to the
    // maximum. A minimum alone is a floor under the calculated reorder point.
    const maxRaw = str(fd, "max_qty");
    const maxQty = maxRaw === "" ? null : Number(maxRaw);

    if (!itemId) return { error: await m("chooseItem") };
    if (!locationId) return { error: "Choose a location" };
    await assertMyBranch(locationId);
    if (minQty <= 0) return { error: "Reorder point must be greater than zero" };
    if (maxQty !== null && (!Number.isFinite(maxQty) || maxQty < minQty)) {
      return { error: "The maximum must be at least the reorder point" };
    }
    const method = maxQty !== null ? "MINMAX" : "AUTO";

    // One save for a new point and for changing one: the same item and
    // warehouse always lands on the same row. Safety stock set elsewhere is kept.
    await sql`
      insert into item_reorder (company_id, item_id, location_id, min_qty, max_qty, method)
      values (${co}, ${itemId}, ${locationId}, ${minQty}, ${maxQty}, ${method})
      on conflict (company_id, item_id, location_id) do update
         set min_qty = excluded.min_qty, max_qty = excluded.max_qty,
             method = case when item_reorder.method = 'MANUAL' and excluded.method = 'AUTO'
                           then 'MANUAL' else excluded.method end`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/stock");
  revalidatePath("/inventory/replenishment");
  redirectWithToast("/items/stock", "Reorder point saved");
}

export async function updateReorderPoint(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    if (!(await planHas("low_stock_alerts"))) return { error: "Low-stock alerts and reorder points are part of the Standard and Advanced packages" };
    const id = str(fd, "id");
    const minQty = num(fd, "min_qty");

    if (!id) return { error: "Choose a reorder point" };
    if (minQty <= 0) return { error: "Reorder point must be greater than zero" };

    await sql`update item_reorder set min_qty = ${minQty} where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/stock");
  redirectWithToast("/items/stock", "Reorder point updated");
}

export async function deleteReorderPoint(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a reorder point" };

    await sql`delete from item_reorder where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/stock");
  redirectWithToast("/items/stock", "Reorder point removed");
}

// --------------------------------------------------- chart of accounts --

const ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "COGS", "EXPENSE"];

/**
 * Why an account must not be retired. The posting engine resolves some
 * accounts by role and the ledger refuses postings to an inactive account,
 * so deactivating one of these turns a routine sale into a runtime error.
 * Better to refuse here, naming the role, than to break posting later.
 */
async function accountLock(co: string, id: string): Promise<string | null> {
  const sys = await sql`
    select role from system_account where company_id = ${co} and account_id = ${id} order by role`;
  if (sys.length) {
    const roles = sys.map((r: any) => r.role.replace(/_/g, " ").toLowerCase()).join(", ");
    return `The posting engine uses this account for ${roles}. Point that role at another account before retiring this one.`;
  }

  const rules = await sql`
    select distinct role from account_determination
     where company_id = ${co} and account_id = ${id} order by role`;
  if (rules.length) {
    const roles = rules.map((r: any) => r.role.replace(/_/g, " ").toLowerCase()).join(", ");
    return `Posting rules send ${roles} to this account. Change those rules before retiring it.`;
  }

  return null;
}

/** Bank accounts are a subset of cash accounts — see migration 0014. */
function moneyFlags(kind: string): { cash: boolean; bank: boolean } {
  if (kind === "bank") return { cash: true, bank: true };
  if (kind === "cash") return { cash: true, bank: false };
  return { cash: false, bank: false };
}

export async function createAccount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = "Account added";
  const code = str(fd, "code");

  try {
    const co = await companyId();

    const name = str(fd, "name");
    const type = str(fd, "account_type");
    const parentId = str(fd, "parent_id") || null;

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (!ACCOUNT_TYPES.includes(type)) return { error: "Choose an account type" };

    const dup = await sql`select 1 from account where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    if (parentId) {
      const [p] = await sql`
        select code, name, account_type from account where id = ${parentId} and company_id = ${co}`;
      if (!p) return { error: "That parent account no longer exists" };
      if (p.account_type !== type) {
        return {
          error: `${p.code} ${p.name} is ${String(p.account_type).toLowerCase()}, so anything filed under it has to be too`,
        };
      }

      // An account that has been posted to cannot become a heading: the
      // ledger refuses postings to headings, so its own history would sit on
      // an account nothing is allowed to post to any more.
      const [posted] = await sql`
        select count(*)::int as n from journal_line
         where company_id = ${co} and account_id = ${parentId}`;
      if (posted.n > 0) {
        return {
          error: `${p.code} ${p.name} already has ${posted.n} posting${posted.n === 1 ? "" : "s"} against it and cannot become a heading. File this account alongside it instead.`,
        };
      }
    }

    const money = moneyFlags(str(fd, "money_kind"));

    await sql.begin(async (tx) => {
      await tx`
        insert into account
          (company_id, parent_id, code, name, name_my, account_type,
           currency, is_cash_account, is_bank_account)
        values
          (${co}, ${parentId}, ${code}, ${name}, ${str(fd, "name_my") || null}, ${type},
           ${await foreignOnly(co, str(fd, "currency"))}, ${money.cash}, ${money.bank})`;

      // Gaining a child makes the parent a heading, and headings are not postable.
      if (parentId) {
        await tx`
          update account set is_postable = false
           where id = ${parentId} and company_id = ${co}`;
      }
    });

  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/accounts");
  redirectWithToast("/settings/accounts", toastMsg);
}

/** An account's currency tag, or null when it names the shop's own currency (MMK is no foreign cash). */
async function foreignOnly(co: string, code: string): Promise<string | null> {
  const c = code.trim().toUpperCase();
  if (!c) return null;
  const [r] = await sql`select base_currency from company where id = ${co}`;
  return c === r?.base_currency ? null : c;
}

export async function updateAccount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  const toastMsg = "Account updated";

  try {
    const co = await companyId();

    const id = str(fd, "id");
    const code = str(fd, "code");
    const name = str(fd, "name");
    const type = str(fd, "account_type");
    const parentId = str(fd, "parent_id") || null;
    const isActive = fd.get("is_active") !== null;

    if (!id) return { error: "Choose an account" };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (!ACCOUNT_TYPES.includes(type)) return { error: "Choose an account type" };
    if (parentId === id) return { error: "An account cannot sit under itself" };

    const [current] = await sql`
      select account_type, is_active, parent_id from account
       where id = ${id} and company_id = ${co}`;
    if (!current) return { error: "That account no longer exists" };

    const dup = await sql`
      select 1 from account where company_id = ${co} and code = ${code} and id <> ${id}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    const [posted] = await sql`
      select count(*)::int as n from journal_line
       where company_id = ${co} and account_id = ${id}`;

    // Retyping a posted account silently moves its history between the
    // balance sheet and the income statement.
    if (type !== current.account_type && posted.n > 0) {
      return {
        error: `This account has ${posted.n} posting${posted.n === 1 ? "" : "s"} against it, so its type can no longer change — that would move settled history between the balance sheet and the income statement.`,
      };
    }

    // Carriage inward is part of what the goods cost: it is always presented
    // under cost of goods sold, never among operating expenses, whether or not
    // anything has posted to it yet.
    if (type !== "COGS") {
      const [ci] = await sql`select 1 from system_account
                              where company_id = ${co} and account_id = ${id} and role = 'CARRIAGE_INWARD'`;
      if (ci) return { error: "Carriage Inward is part of the cost of the goods, so it stays a Cost of Goods Sold account." };
    }

    if (!isActive && current.is_active) {
      const lock = await accountLock(co, id);
      if (lock) return { error: lock };
    }

    if (parentId) {
      const cycle = await sql`
        with recursive descendants as (
          select id from account where id = ${id} and company_id = ${co}
          union all
          select a.id from account a join descendants d on a.parent_id = d.id
        )
        select 1 from descendants where id = ${parentId}`;
      if (cycle.length) return { error: "That would put the account inside its own branch" };

      const [p] = await sql`
        select code, name, account_type from account where id = ${parentId} and company_id = ${co}`;
      if (!p) return { error: "That parent account no longer exists" };
      if (p.account_type !== type) {
        return {
          error: `${p.code} ${p.name} is ${String(p.account_type).toLowerCase()}, so anything filed under it has to be too`,
        };
      }
    }

    const money = moneyFlags(str(fd, "money_kind"));
    // Cash flow classification, when the form carried it (postable accounts):
    // saving it is the person confirming the suggestion.
    // One choice, "CLASS|ROLE", only from those that fit the account's type
    // (components/account-row.tsx). A fixed asset subcategory's account keeps
    // what the subcategory set (0270).
    const [cfClass = "", cfRoleRaw = ""] = str(fd, "cash_flow") ? str(fd, "cash_flow").split("|") : [];
    const cfRole = cfRoleRaw || null;
    if (cfClass) {
      const { CASH_FLOW_CHOICES } = await import("./cash-flow-choices");
      const group = ["REVENUE", "COGS", "EXPENSE"].includes(type) ? "PL" : type;
      if (!(CASH_FLOW_CHOICES[group] ?? []).some(([v]) => v === `${cfClass}|${cfRole ?? ""}`)) {
        return { error: "That cash flow choice does not fit this type of account. Choose one from the list." };
      }
      const [fa] = await sql`select 1 from fa_category where company_id = ${co} and ${id} in (asset_account_id, accum_account_id, expense_account_id) limit 1`;
      if (fa) return { error: "This account belongs to a fixed asset subcategory, which sets its cash flow." };
    }

    await sql.begin(async (tx) => {
      if (cfClass) {
        await tx`update account set cash_flow_class = ${cfClass}, indirect_role = ${cfRole}, cash_flow_confirmed = true
                  where id = ${id} and company_id = ${co}`;
      }
      await tx`
        update account set
          code = ${code}, name = ${name}, name_my = ${str(fd, "name_my") || null},
          account_type = ${type}, parent_id = ${parentId},
          currency = ${await foreignOnly(co, str(fd, "currency"))},
          is_cash_account = ${money.cash}, is_bank_account = ${money.bank},
          is_active = ${isActive}
        where id = ${id} and company_id = ${co}`;

      if (parentId) {
        await tx`update account set is_postable = false where id = ${parentId} and company_id = ${co}`;
      }

      // Moving out of a branch can leave the old parent childless. A heading
      // with nothing under it and nothing allowed to post to it is dead, so
      // hand it back its postability.
      if (current.parent_id && current.parent_id !== parentId) {
        const [left] = await tx`
          select 1 from account where parent_id = ${current.parent_id} limit 1`;
        if (!left) {
          await tx`update account set is_postable = true where id = ${current.parent_id}`;
        }
      }
    });

  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/accounts");
  redirectWithToast("/settings/accounts", toastMsg);
}

export async function deactivateAccount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose an account" };

    const lock = await accountLock(co, id);
    if (lock) return { error: lock };

    await sql`update account set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/accounts");
  redirectWithToast("/settings/accounts", "Account deactivated");
}

/** Puts back what deactivateAccount retired. Reactivating is always safe, so
 *  unlike deactivation it carries no guard. */
export async function activateAccount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("accounting.post");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose an account" };

    await sql`update account set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/accounts");
  redirectWithToast("/settings/accounts", "Account reactivated");
}

/**
 * Only ever succeeds for an account nothing has touched. Anything with
 * postings, rules, or a partner override behind it is held by a foreign key,
 * which is the answer we want — history stays intact and the account gets
 * deactivated instead.
 */
export async function deleteAccount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("settings.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose an account" };

    const lock = await accountLock(co, id);
    if (lock) return { error: lock };

    const [kid] = await sql`
      select 1 from account where parent_id = ${id} and company_id = ${co} limit 1`;
    if (kid) return { error: "This account has accounts filed under it. Move or remove those first." };

    const [target] = await sql`
      select parent_id from account where id = ${id} and company_id = ${co}`;

    await sql.begin(async (tx) => {
      await tx`delete from account where id = ${id} and company_id = ${co}`;

      // A heading that just lost its last child is postable again — otherwise
      // it is left as an account nothing can post to and nothing sits under.
      if (target?.parent_id) {
        const [left] = await tx`
          select 1 from account where parent_id = ${target.parent_id} limit 1`;
        if (!left) {
          await tx`update account set is_postable = true where id = ${target.parent_id}`;
        }
      }
    });
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      return { error: "This account has postings or rules against it — deactivate it instead of deleting" };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/settings/accounts");
  redirectWithToast("/settings/accounts", "Account deleted");
}

// ---------------------------------------------------------- consignment --

export async function createConsignmentAgreement(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    const partnerId = str(fd, "partner_id");
    if (!partnerId) return { error: "Choose a consignor" };

    const [existing] = await sql`
      select id from consignment_agreement where company_id = ${co} and partner_id = ${partnerId}`;
    if (existing) return { error: "This supplier already has a consignment agreement" };

    await sql`insert into consignment_agreement (company_id, partner_id, memo)
      values (${co}, ${partnerId}, ${str(fd, "memo") || null})`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/inventory/consignment");
  redirectWithToast("/inventory/consignment", "Consignment agreement created");
}

export async function addConsignmentAgreementLine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("purchase.post");
  try {
    const co = await companyId();
    const agreementId = str(fd, "agreement_id");
    const itemId = str(fd, "item_id");
    const method = str(fd, "pricing_method");
    const value = Number(fd.get("pricing_value"));

    if (!agreementId || !itemId) return { error: await m("chooseItem") };
    if (method !== "PERCENTAGE" && method !== "FIXED") return { error: "Choose a settlement method" };
    if (!Number.isFinite(value) || value <= 0) return { error: "Enter a settlement value" };
    if (method === "PERCENTAGE" && value > 100) return { error: "A percentage cannot exceed 100" };

    await sql`
      insert into consignment_agreement_line (company_id, agreement_id, item_id, pricing_method, pricing_value)
      values (${co}, ${agreementId}, ${itemId}, ${method}, ${value})`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/inventory/consignment");
  redirectWithToast("/inventory/consignment", "Item added to the agreement");
}

function parseConsignmentReceiptLines(fd: FormData): ConsignmentReceiptLine[] {
  const raw = String(fd.get("lines") ?? "[]");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Could not read the receipt lines");
  }
  if (!Array.isArray(parsed)) throw new Error("Could not read the receipt lines");

  return parsed
    .map((l: any) => ({
      itemId: String(l.itemId ?? ""),
      qty: Number(l.qty),
      // Blank for an item this consignor has not sent before, which arrives
      // with its terms instead and is added to the agreement as it is
      // received. The filter used to require one, so such a line vanished.
      agreementLineId: l.agreementLineId ? String(l.agreementLineId) : null,
      pricingMethod: l.pricingMethod === "FIXED" ? "FIXED" as const
                   : l.pricingMethod === "PERCENTAGE" ? "PERCENTAGE" as const : null,
      pricingValue: l.pricingValue != null ? Number(l.pricingValue) : null,
    }))
    .filter((l) => l.itemId && l.qty > 0);
}

export async function createConsignmentReceipt(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  let docId: string;
  let toastMsg = "Consignment receipt posted";

  try {
    const co = await companyId();
    const lines = parseConsignmentReceiptLines(fd);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: "Choose a consignor" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const result = await postOnce(co, attemptKey(fd), (tx) => postConsignmentReceipt({
      companyId: co,
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate: str(fd, "doc_date"),
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      lines,
    }, tx));

    docId = result.id;
    toastMsg = `Consignment receipt ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/inventory/consignment");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

/**
 * A consignment sale is a normal sale whose lines are all forced to draw
 * consigned stock — a dedicated form rather than a checkbox buried in the
 * general sales voucher, because the settlement math (consignor, rate,
 * amount owed, margin) is the entire point of this screen and deserves to
 * be shown plainly rather than tucked away.
 */
export async function createConsignmentSale(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("sales.post");
  let docId: string;
  let toastMsg = "Consignment sale posted";

  try {
    const co = await companyId();
    const raw = String(fd.get("lines") ?? "[]");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { error: "Could not read the sale lines" };
    }
    if (!Array.isArray(parsed)) return { error: "Could not read the sale lines" };

    const lines: InvoiceLine[] = parsed
      .map((l: any) => ({
        itemId: String(l.itemId ?? ""),
        qty: Number(l.qty),
        unitPrice: Number(l.unitPrice),
        source: "CONSIGNMENT" as const,
      }))
      .filter((l) => l.itemId && l.qty > 0);

    if (lines.length === 0) return { error: "Add at least one line with a quantity" };
    if (!str(fd, "partner_id")) return { error: "Choose a customer" };
    if (!str(fd, "location_id")) return { error: await m("chooseWarehouse") };
    await assertMyBranch(str(fd, "location_id"));

    const dueDays = Number(fd.get("due_days") ?? 0);
    const docDate = str(fd, "doc_date");
    const dueDate = dueDays > 0
      ? new Date(new Date(docDate).getTime() + dueDays * 86400000).toISOString().slice(0, 10)
      : null;

    const result = await postOnce(co, attemptKey(fd), (tx) => postSaleWithDelivery({
      companyId: co,
      partnerId: str(fd, "partner_id"),
      locationId: str(fd, "location_id"),
      docDate,
      dueDate,
      memo: str(fd, "memo") || null,
      reference: str(fd, "reference") || null,
      lines,
    }, tx));

    docId = result.id;
    toastMsg = `Consignment sale ${result.docNo} posted`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath("/inventory/consignment");
  revalidatePath("/purchases/invoices");
  redirectWithToast(`/documents/${docId}`, toastMsg);
}

// -------------------------------------------------------- volume discount --

/**
 * A discount band: a quantity range, or an invoice-total range, and the
 * percentage it earns.
 *
 * Bands are not validated against each other for overlap. Two that both cover
 * 100 units is a legitimate configuration — a general rule and an exception
 * for one product — and the pricing resolves it by taking the narrowest
 * scope, then the larger discount. Refusing overlaps here would forbid the
 * ordinary case in order to prevent a confusion that does not arise.
 */
export async function createVolumeDiscount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  const code = str(fd, "code").toUpperCase();
  try {
    const co = await companyId();
    const basis = str(fd, "basis") === "INVOICE_TOTAL" ? "INVOICE_TOTAL" : "QUANTITY";
    const name = str(fd, "name");
    const minValue = num(fd, "min_value");
    const maxRaw = str(fd, "max_value");
    const maxValue = maxRaw === "" ? null : Number(maxRaw);
    const pct = num(fd, "discount_pct");

    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };
    if (pct <= 0 || pct > 100) return { error: "Discount must be between 0 and 100 percent" };
    if (maxValue !== null && maxValue < minValue) {
      return { error: "The upper bound cannot be below the lower one" };
    }

    // An invoice-total band applies to the whole bill, so scoping it to an
    // item would describe a rule that could never be evaluated. The database
    // refuses it too; this says so in words first.
    const itemId = basis === "QUANTITY" ? str(fd, "item_id") || null : null;
    const groupId = basis === "QUANTITY" ? str(fd, "item_group_id") || null : null;
    if (itemId && groupId) {
      return { error: "Scope a band to an item or a category, not both" };
    }

    // Typed in cartons, kept in pieces, which is what a line is read against.
    // "To 19 cartons" runs up to the piece before the twentieth.
    const uomId = itemId ? str(fd, "band_uom") : "";
    let per = 1;
    if (uomId) {
      const [pack] = await sql`select x.factor::float as factor from item_uom x join item i on i.id = x.item_id
         where i.company_id = ${co} and x.item_id = ${itemId} and x.uom_id = ${uomId}`;
      if (!pack) return { error: "That product is not sold in that unit" };
      per = pack.factor;
    }

    await sql`
      insert into volume_discount
        (company_id, code, name, basis, item_id, item_group_id,
         min_value, max_value, discount_pct, valid_from, valid_to)
      values (${co}, ${code}, ${name}, ${basis}, ${itemId}, ${groupId},
              ${minValue * per}, ${maxValue === null ? null : maxValue * per + per - 1}, ${pct},
              ${str(fd, "valid_from") || todayLocal()},
              ${str(fd, "valid_to") || null})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/sales/discounts");
  redirectWithToast("/sales/discounts", "Discount band added");
}

export async function deactivateVolumeDiscount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a band" };
    // Retired rather than deleted: invoices point at the band that priced
    // them, and an invoice unable to say which rule gave its discount is the
    // thing this feature exists to prevent.
    await sql`update volume_discount set is_active = false where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/sales/discounts");
  redirectWithToast("/sales/discounts", "Band retired");
}

export async function activateVolumeDiscount(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Choose a band" };
    await sql`update volume_discount set is_active = true where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/sales/discounts");
  redirectWithToast("/sales/discounts", "Band reinstated");
}

// ------------------------------------------------ negative stock --

/**
 * Brings recorded stock back up to what is physically on the shelf.
 *
 * Takes only which shortfalls to clear — no price. The figure was decided
 * when the goods left and is stored with the shortfall; asking for it again
 * here would let the correction and the cost of sale disagree.
 */
export async function reconcileNegativeStockAction(
  _prev: unknown, fd: FormData
): Promise<ActionResult> {
  await requirePermission("inventory.manage");
  let msg: string;
  try {
    const co = await companyId();
    const ids = fd.getAll("negative_stock_id").map(String).filter(Boolean);
    if (ids.length === 0) return { error: "Choose at least one line to reconcile" };

    const done = await reconcileNegativeStock({
      companyId: co,
      negativeStockIds: ids,
      docDate: str(fd, "doc_date") || todayLocal(),
      memo: str(fd, "memo") || null,
    });
    msg = `${done.units} unit${done.units === 1 ? "" : "s"} reconciled — ${done.documents.join(", ")}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/inventory/negative-stock");
  revalidatePath("/items/stock");
  revalidatePath("/documents");
  financeRevalidate();
  redirectWithToast("/inventory/negative-stock", msg);
}

// ------------------------------------------------------------------ void --

/**
 * Voids a posted document.
 *
 * The confirmation screen has already shown what this would do, but the
 * engine re-checks against the database as it is now: something can be built
 * on top of a document between looking at it and pressing the button, and a
 * half-undone chain is worse than a refusal.
 */
async function voidDocumentActionInner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  await requirePermission("documents.void");
  let msg: string;
  let docId: string;
  try {
    const co = await companyId();
    docId = str(fd, "id");
    if (!docId) return { error: "Choose a document" };

    const [owned] = await sql`
      select id from document where id = ${docId} and company_id = ${co}`;
    if (!owned) return { error: "That document no longer exists" };
    // Reversing a payroll is a payroll permission, not only a void one.
    const [payroll] = await sql`select 1 from hr_payroll_run where document_id = ${docId}`;
    if (payroll) await requirePermission("hr.payroll.post");

    // A void is a posting: it writes a reversal document, a journal entry and,
    // for a receipt, the stock coming back off the shelf. A resent
    // confirmation must not do all of that twice.
    const done = await postOnce(co, attemptKey(fd), async (tx) => {
      const out = await voidDocument({
        documentId: docId,
        reason: str(fd, "reason") || null,
        // Answered on the screen, where somebody who can see the shelf is
        // standing. The engine refuses without it wherever stock would come
        // back, so a form that never asked cannot restore goods by omission —
        // the same shape as the negative-stock confirmation.
        goodsBack: fd.get("goods_back") !== null,
      }, tx);
      return { ...out, id: out.id, docNo: out.docNo };
    });
    msg = done.reversalNo
      ? `${done.docNo} voided — reversed by ${done.reversalNo}`
      : `${done.docNo} is already voided`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/documents");
  revalidatePath(`/documents/${docId}`);
  revalidatePath("/documents/history");
  revalidatePath("/");
  financeRevalidate();
  // Sent here by "Void … first" on another document: go back to it, its void
  // dialog open, now that this is out of the way. Only a document id is taken.
  const back = str(fd, "back");
  redirectWithToast(isUuid(back) ? `/documents/${back}?void=1` : `/documents/${docId}`, msg);
}

// --------------------------------------------------- item/stock import --

/**
 * Reads a spreadsheet and reports what it would do, changing nothing.
 *
 * Deliberately a separate call from the import itself, and deliberately the
 * same validator: the preview a person approves has to be produced by the
 * code that later acts, or they are approving one thing and getting another.
 */
type ItemSheetFormat = UploadFormat | "tsv";

/** Rows from whichever kind of file was uploaded, or cells pasted from Excel (tsv), read as an old report if it is one. */
async function readUpload(content: string, format: ItemSheetFormat, master: MasterData, pastedLooks?: unknown, lastHeader?: unknown) {
  let rows: string[][];
  // A paste brings its headings' looks from the browser; a workbook's are read here.
  let looks: [string, string][] = Array.isArray(pastedLooks)
    ? pastedLooks.slice(0, 20_000).filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string")
        .map(([a, b]) => [a.slice(0, 200), b.slice(0, 200)])
    : [];
  if (format === "tsv") {
    checkSpreadsheet(content, "csv");   // the size check; pasted text is plain text like a CSV
    rows = splitTsv(content).filter((r) => r.some((c) => c.trim()));
    checkRowCount(rows);
  } else if (format === "xlsx") {
    looks = [];
    rows = await xlsxToRows(content, false, true, looks);
  } else rows = parseCsv(content);
  const header = Array.isArray(lastHeader) && lastHeader.length <= 200 && lastHeader.every((h) => typeof h === "string")
    ? (lastHeader as string[]).map((h) => h.slice(0, 100)) : undefined;
  const read = readItemReport(rows, master, looks, header);
  const coded = codesUnderBarcode(read.rows, master.items);
  read.rows = coded.rows;
  if (coded.note) read.notes.push({ row: 1, column: "Barcode", message: coded.note });
  const products = read.rows.length - 1;
  if (products > PASTE_MAX) {
    throw new Error(`This paste has ${products.toLocaleString("en-US")} products. Paste up to ${PASTE_MAX.toLocaleString("en-US")} at a time: one category, or a few small ones together.`);
  }
  return read;
}


export async function previewItemImport(
  content: string, filename: string, format: ItemSheetFormat = "csv", chosen?: string[], headingLooks?: [string, string][],
  lastHeader?: string[], tracking?: Record<string, string>
) {
  const u = await requirePermission("items.manage");
  await beginHeavy("preview.items", { companyId: u.companyId, who: u.id });
  const co = await companyId();
  const master = (await getImportMasterData(co)) as unknown as MasterData;
  const read = await readUpload(content, format, master, headingLooks, lastHeader);
  let rows = read.rows;
  // Headings our names and aliases leave open go to the column matcher once,
  // here; the import is handed the result, so it runs what was previewed.
  const notes: Issue[] = [...read.notes];
  let headings: string[] | undefined = chosen;
  if (chosen) rows = withHeadings(rows, chosen);
  else {
    const open = rows.length ? openHeadings(rows[0], master.attributes) : null;
    // No key: matchColumns would guess by position, which here would rename the wrong column.
    if (open && process.env.DEEPSEEK_API_KEY) {
      try {
        const m = await matchColumns(open.wanted.map((c) => COLUMN_MEANING[c] ?? c), rows);
        const h = [...rows[0]];
        m.pick.forEach((i, k) => {
          if (i === null || !open.spare.includes(i)) return;
          notes.push({ row: 1, column: rows[0][i], message: `"${rows[0][i]}" is being read as ${open.wanted[k]} (matched by its contents).`, readAs: open.wanted[k] });
          h[i] = open.wanted[k];
        });
        if (notes.length) { headings = h; rows = [h, ...rows.slice(1)]; }
      } catch (e) {
        notes.push({ row: 1, message: `The columns could not be matched automatically: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  }
  const { plan, newGroups, used } = await planWithNewGroups(co, rows, master, readTracking(tracking));
  plan.warnings.unshift(...notes);
  // The sheet as read (headings settled, report headings moved into columns):
  // the screen sends this back, as tab-separated text, for every later check
  // and for the import itself.
  const roots = master.categories.filter((c) => !c.parent_id);
  return {
    plan, newGroups, used, filename, headings, sheet: rows, pastedHeader: read.pastedHeader,
    ai: process.env.DEEPSEEK_API_KEY ? aiFillTargets(rows) : [],
    choices: {
      "Category": roots.map((c) => c.name).sort(),
      "Sub Category": [...new Set(master.categories.filter((c) => c.parent_id).map((c) => c.name))].sort(),
      "Brand": master.brands.map((b) => b.name).sort(),
    } as Record<(typeof AI_FIELDS)[number], string[]>,
  };
}

/**
 * The AI's category, sub category and brand for up to 40 product names whose
 * sheet left them blank. The screen sends a long list in batches, so no one
 * request waits long. Writes nothing: the guesses go into the sheet on the
 * screen, marked, and are checked like anything typed.
 */
export async function guessItemFieldsForImport(items: { name: string; known: Record<string, string> }[]) {
  const u = await requirePermission("items.manage");
  if (!Array.isArray(items) || items.length === 0 || items.length > 40) throw new Error("Send between 1 and 40 names at a time.");
  // Each call is paid for: at most 60 a minute per person, and 600 a day per company
  // (24,000 names, more than the largest sheet the import takes).
  const [{ n }] = await sql`select count(*)::int as n from heavy_run
    where kind = 'ai.guess-items' and company_id = ${u.companyId} and started_at > now() - interval '1 day'`;
  if (n >= 600) throw new Error("The AI has filled as many product names as it may today. Fill the rest in the sheet, or try again tomorrow.");
  await beginHeavy("ai.guess-items", { companyId: u.companyId, who: u.id });
  const clean = items.map((it) => ({
    name: String(it?.name ?? "").slice(0, 200),
    // Only what the sheet says: a blank sent as "" reads to the model as a value to keep.
    known: Object.fromEntries(AI_FIELDS.flatMap((f) => { const v = String(it?.known?.[f] ?? "").trim().slice(0, 80); return v ? [[f, v]] : []; })),
  }));
  const co = await companyId();
  const [groups, brands] = await Promise.all([
    sql`select id, name, parent_id from item_group where company_id = ${co} and is_active order by name`,
    sql`select name from brand where company_id = ${co} and is_active order by name`,
  ]);
  const categories = groups.filter((g) => !g.parent_id).map((g) => ({
    name: g.name as string, subs: groups.filter((s) => s.parent_id === g.id).map((s) => s.name as string),
  }));
  return guessItemFields(clean, { categories, brands: brands.map((b) => b.name as string) });
}

export async function runItemImport(
  _prev: unknown, fd: FormData
): Promise<ActionResult> {
  const u = await requirePermission("items.manage");
  let run = 0;
  let done: { ref: string; itemsCreated: number; itemsMatched: number };
  try {
    run = await beginHeavy("import.items", { companyId: u.companyId, who: u.id });
    const co = await companyId();
    const content = str(fd, "csv");
    const filename = str(fd, "filename") || "import.csv";
    const f = str(fd, "format");
    const format: ItemSheetFormat = f === "xlsx" || f === "tsv" ? f : "csv";
    if (!content) return { error: "No file was uploaded" };

    // Re-validated here, against the database as it is now rather than as it
    // was when the preview was drawn. Master data can be edited, or another
    // import run, between the two — and the check that matters most (stock
    // already present) is exactly the kind that changes underneath you.
    const master = (await getImportMasterData(co)) as unknown as MasterData;
    const chosen = str(fd, "headings");
    const { rows: read } = await readUpload(content, format, master);
    const rows = chosen ? withHeadings(read, JSON.parse(chosen)) : read;
    let tracking: Record<string, Track> = {};
    try { tracking = readTracking(JSON.parse(str(fd, "tracking") || "{}")); } catch { /* none chosen */ }
    const first = await planWithNewGroups(co, rows, master, tracking);
    const entries = first.entries;
    let plan = first.plan;
    const retracked = first.used.filter((c) => c.identity !== c.was);
    if (plan.errors.length === 0 && (entries.length || retracked.length)) {
      // shortcut: names go in their own transaction, so a failed item import leaves them (empty); fine for master data.
      await addMasterData(co, entries);
      for (const c of retracked) await sql.begin((tx) => setCategoryTracking(tx, co, c.id, c.identity));
      plan = planImport(rows, (await getImportMasterData(co)) as unknown as MasterData);
    }

    if (plan.errors.length > 0) {
      return {
        error:
          `${plan.errors.length} problem${plan.errors.length === 1 ? "" : "s"} found on re-checking the ` +
          `file — the first is row ${plan.errors[0].row}: ${plan.errors[0].message}`,
      };
    }
    if (plan.rows.length === 0) return { error: "There is nothing to import" };

    // A hidden product brought back takes the sheet's price only from someone who may change that price list.
    const [level] = await sql`
      select id from price_level where company_id = ${co}
       order by (code = 'RETAIL' and (select retail_mode from company where id = ${co})) desc, sort_order, code limit 1`;
    const mayReprice = !level || !(await notMyPriceLists(u, [level.id as string]));

    done = await importItems({
      companyId: co,
      filename,
      rowCount: plan.summary.rows,
      rows: mayReprice ? plan.rows : plan.rows.map((r) => (r.hidden ? { ...r, salePrice: null } : r)),
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (run) await endHeavy(run);
  }

  revalidatePath("/items");
  revalidatePath("/items/categories");
  // Said in a popup in the middle of the import page (components/import-result.tsx ImportDone), not a toast.
  redirect(`/items/import?imported=${encodeURIComponent(done.ref)}&created=${done.itemsCreated}&existed=${done.itemsMatched}`);
}

/**
 * The blank workbook to fill in.
 *
 * Built server-side and handed back as bytes, so the Barcode column can be
 * formatted as Text before anyone types in it. That is the whole point: the
 * barcode damage happens in Excel, before any file reaches us, and a template
 * that arrives already formatted is the only fix that works by default rather
 * than by the user remembering.
 */
export async function itemImportTemplate(industry?: string, format: "xlsx" | "csv" = "xlsx"):
  Promise<{ base64?: string; csv?: string; industry: string }> {
  await requirePermission("items.manage");
  const { buildImportTemplate, importTemplateRows, IMPORT_INDUSTRIES } = await import("./read-spreadsheet");
  const co = await companyId();
  // Which shop this is decides the examples, unless someone picked another:
  // phones where IMEIs are on, else general; spare parts when picked.
  const [c] = await sql`select features from company where id = ${co}`;
  const chosen = (Object.keys(IMPORT_INDUSTRIES) as (keyof typeof IMPORT_INDUSTRIES)[]).find((k) => k === industry);
  const picked = chosen ?? (serialTrackingOn(c) ? "phone" : "general");
  // This company's own variant options become columns, so the sheet is the one it can import.
  const options = (await sql`select name, code from variant_attribute where company_id = ${co} and is_active
                              order by sort_order, name`) as unknown as { name: string; code: string }[];
  if (format === "csv") {
    const { header, examples } = importTemplateRows(picked, options, Boolean(chosen));
    const q = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const NL = String.fromCharCode(10);
    return { csv: [header, ...examples].map((r) => r.map(q).join(",")).join(NL) + NL, industry: picked };
  }
  return { base64: await buildImportTemplate(picked, options, Boolean(chosen)), industry: picked };
}

// ------------------------------------------ cash / bank receipt import --

export async function previewVoucherImport(
  content: string, filename: string, format: UploadFormat, kind: VoucherKind
) {
  const u = await requirePermission("accounting.post");
  await beginHeavy("preview.vouchers", { companyId: u.companyId, who: u.id });
  const co = await companyId();
  const master = (await getVoucherImportMasterData(co)) as unknown as VoucherMasterData;
  const rows = format === "xlsx" ? await xlsxToRows(content) : parseCsv(content);
  return { plan: planVoucherImport(rows, master, kind), filename };
}

/** The blank workbook for a receipt import, columns matching the screen. */
export async function voucherImportTemplate(kind: VoucherKind): Promise<{ base64: string }> {
  await requirePermission("accounting.post");
  const { buildVoucherTemplate } = await import("./read-spreadsheet");
  return { base64: await buildVoucherTemplate(voucherColumns(kind), kind) };
}

export async function runVoucherImport(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const u = await requirePermission("accounting.post");
  let run = 0;
  let done: { ref: string; posted: number; total: number };
  let kind: VoucherKind = "cash";
  try {
    run = await beginHeavy("import.vouchers", { companyId: u.companyId, who: u.id });
    const co = await companyId();
    const content = str(fd, "csv");
    const filename = str(fd, "filename") || "receipts.xlsx";
    const format = (str(fd, "format") === "xlsx" ? "xlsx" : "csv") as UploadFormat;
    kind = str(fd, "kind") === "bank" ? "bank" : "cash";
    if (!content) return { error: "No file was uploaded" };

    // Re-checked against the database as it is now, not as it was when the
    // preview was drawn — a period can be closed, or an account deactivated,
    // between looking and confirming.
    const master = (await getVoucherImportMasterData(co)) as unknown as VoucherMasterData;
    const rows = format === "xlsx" ? await xlsxToRows(content) : parseCsv(content);
    const plan = planVoucherImport(rows, master, kind);

    if (plan.errors.length > 0) {
      return {
        error:
          `${plan.errors.length} problem${plan.errors.length === 1 ? "" : "s"} found on re-checking the ` +
          `file — the first is row ${plan.errors[0].row}: ${plan.errors[0].message}`,
      };
    }
    if (plan.rows.length === 0) return { error: "There is nothing to import" };

    done = await importVouchers({
      companyId: co, kind, filename, rowCount: plan.summary.rows,
      rows: plan.rows.map((r) => ({
        docDate: r.docDate,
        moneyAccountId: r.moneyAccountId,
        otherAccountId: r.otherAccountId,
        amount: r.amount,
        locationId: r.locationId,
        reference: r.reference,
        memo: r.memo,
      })),
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (run) await endHeavy(run);
  }

  financeRevalidate();
  redirectWithToast(
    kind === "cash" ? "/finance/cash-receipt/import" : "/finance/bank-receipt/import",
    `${done.ref}: ${done.posted} receipt${done.posted === 1 ? "" : "s"} posted, ${done.total.toLocaleString()} total`
  );
}

/**
 * Registers brands an import file named that the brand master does not have.
 *
 * Deliberately its own action with its own button rather than something the
 * import does on its way past. Auto-creating master data from a spreadsheet
 * is how a chart ends up holding Coca-Cola, Coca Cola and COKE as three
 * brands, each with a share of the sales — a typo becomes a permanent record
 * and nobody sees it happen. Asking first costs one click and makes the
 * decision visible, which is the whole difference.
 *
 * The code is derived from the name, since a brand code is an internal handle
 * rather than something the trade recognises, and a person invited to invent
 * one for each of forty brands will not enjoy it.
 */

/**
 * Registers names an import sheet used that this database does not have.
 *
 * Categories first, then sub categories, then brands — a sub category cannot
 * be created before the category it hangs off, and the same call may be
 * asked to create both. Within one transaction, so a partial registration
 * cannot leave a sub category orphaned by a category that failed.
 *
 * Nothing here decides that two names mean the same thing. "Coca Cola" and
 * "Coca-Cola" are registered as two brands if that is what is asked for; the
 * preview is where the resemblance is pointed out, and choosing is the
 * user's. Guessing would silently merge two real products, which is worse
 * than the duplicate it avoids.
 */

export async function createMissingMasterData(
  entries: MissingEntry[]
): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  const me = await requirePermission("items.manage");
  try {
    const co = await companyId();
    // Brands are the owner's: the shop sells Apple (see createBrand).
    if (entries.some((e) => e.kind === "brand" && e.name?.trim()) && !can(me, "brands.manage")) {
      return { ok: false, error: "Only the owner can add a brand. Remove the new brands from the sheet or ask the owner." };
    }
    const created = await addMasterData(co, entries);

    // Already committed. Revalidation is a hint, and letting it throw here
    // would report failure for master data that now exists — the caller would
    // show an error and the user would go and find it there.
    try {
      revalidatePath("/items/brands");
      revalidatePath("/items/categories");
      revalidatePath("/items/subcategories");
      revalidatePath("/items/attributes");
      revalidatePath("/items");
    } catch {
      // Outside a request context (scripts, tests). Nothing to revalidate.
    }
    return { ok: true, created };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}


export async function createMissingBrands(
  names: string[]
): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  const me = await requirePermission("items.manage");
  try {
    const co = await companyId();
    const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
    if (wanted.length === 0) return { ok: true, created: 0 };
    if (!can(me, "brands.manage")) return { ok: false, error: await m("ownerOnlyBrand") };
    const taken = new Set((await sql`select code from brand where company_id = ${co}`).map((r) => r.code as string));

    let created = 0;
    await sql.begin(async (tx) => {
      for (const name of wanted) {
        const [existing] = await tx`
          select id from brand where company_id = ${co} and lower(name) = ${name.toLowerCase()}`;
        if (existing) continue;   // added by someone else since the preview

        // Letters and digits only, so the code stays typeable; a numeric
        // suffix settles the rare collision between two similar names.
        const base = (name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "BRAND");
        let code = base;
        for (let i = 2; taken.has(code); i++) code = `${base.slice(0, 12 - String(i).length)}${i}`;
        taken.add(code);

        await tx`insert into brand (company_id, code, name) values (${co}, ${code}, ${name})`;
        created++;
      }
    });

    // The brands are already committed. Cache revalidation is a hint, and
    // letting it throw here would report failure for brands that now exist —
    // the caller would show an error, the user would look in Master data and
    // find them there. Same guard as createItemInline, for the same reason.
    try {
      revalidatePath("/items/brands");
      revalidatePath("/items");
    } catch {
      // Outside a request context (scripts, tests). Nothing to revalidate.
    }
    return { ok: true, created };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}


/**
 * The cutover, from the opening setup screen.
 *
 * The whole position arrives as one JSON payload rather than as flat form
 * fields: it is four differently-shaped tables, and flattening them into
 * `stock[0][qty]` names would only mean parsing the same structure back out
 * again on this side.
 */
/**
 * IMEIs on the opening form that are already recorded, so the form can say so
 * while they are typed. The same rule the opening posts with (posting.ts):
 * a number on another unit, or on a unit still on the shelf, is taken; a
 * phone an undone opening took off again comes back as itself.
 */
export async function openingImeisTaken(list: string[]): Promise<string[]> {
  const user = await requirePermission("accounting.post");
  const vals = [...new Set((Array.isArray(list) ? list : []).map((v) => String(v).trim()).filter((v) => /^[A-Za-z0-9-]{1,40}$/.test(v)))].slice(0, 5000);
  if (!vals.length) return [];
  const rows = await sql`
    select v from unnest(${vals}::text[]) as v
     where exists (
       select 1 from stock_serial s
        where s.company_id = ${user.companyId} and (s.serial_no = v or s.imei2 = v)
          and (s.serial_no <> v
               or exists (select 1 from v_stock_serial_available a where a.serial_id = s.id)
               or not exists (select 1 from stock_movement m join document o on o.id = m.document_id
                               where m.id = s.stock_movement_id and o.opening_batch_id is not null and o.status = 'REVERSED')))`;
  return rows.map((r) => r.v as string);
}

export async function createOpeningBatch(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const me = await requirePermission("accounting.post");
  // A branch admin prepares their branch's opening; the owner or a company-wide admin posts it (owner 2026-12-19).
  if (me.branchId) return { error: "The owner posts a branch's opening. Save your draft; they review and post it." };
  let id: string;
  let part: "STOCK" | "BALANCES" | null = null, back = "", priced = 0;
  try {
    const co = await companyId();
    const raw = str(fd, "payload");
    if (!raw) return { error: "Nothing to post" };

    let parsed: {
      cutoverDate?: string;
      stock?: OpeningStockLine[];
      receivables?: { partnerId: string; reference: string; amount: number; dueDate: string | null; invoiceDate?: string | null; advance?: boolean; locationId?: string | null }[];
      payables?: { partnerId: string; reference: string; amount: number; dueDate: string | null; invoiceDate?: string | null; advance?: boolean; locationId?: string | null }[];
      accounts?: { accountId: string; amount: number; fcAmount?: number | null; locationId?: string | null }[];
      hundi?: { agentId: string; amount: number; locationId: string }[];
      nonTrade?: { partnerId: string; amount: number; locationId: string }[];
      profitToDate?: { amount: number; locationId: string } | null;
      fixedAssets?: boolean;
      draft?: unknown;
      branchId?: string | null;
      part?: string;
      prices?: { to: PriceTo; list: SheetPrice[] } | null;
    };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { error: "The opening figures could not be read" };
    }

    if (!parsed.cutoverDate) return { error: "Choose the date you start using the system" };

    // A debt belongs to the branch that made the sale or bought the goods.
    // The screen asks per row once there is more than one branch; this fills
    // in the only answer when there is one, and refuses rather than posting
    // to nowhere when a row still has none.
    const partnerRows = [
      ...(parsed.receivables ?? []).map((r) => [r, "opening receivable"] as const),
      ...(parsed.payables ?? []).map((r) => [r, "opening payable"] as const),
    ];
    if (partnerRows.some(([r]) => !r.locationId)) {
      const branches = await sql`
        select id from location
         where company_id = ${co} and parent_id is null and is_active
         order by code`;
      if (branches.length === 0) {
        return { error: "Set up a branch before posting opening balances" };
      }
      if (branches.length > 1) {
        const [, what] = partnerRows.find(([r]) => !r.locationId)!;
        return { error: `Choose the branch each ${what} belongs to` };
      }
      for (const [r] of partnerRows) r.locationId ??= branches[0].id as string;
    }

    // The sheet's selling prices go in with the stock or not at all; only a company-wide administrator sets them.
    const prices = parsed.prices && managesPriceLists(me) && ["OWN", "SALE"].includes(parsed.prices.to) ? parsed.prices : null;
    const cutoverDate = parsed.cutoverDate, branchId = parsed.branchId || null;
    const r = await sql.begin(async (tx) => {
     const posted = await postOpeningBatch({
      companyId: co,
      cutoverDate,
      memo: "Opening balances",
      stock: parsed.stock ?? [],
      receivables: (parsed.receivables ?? []) as never,
      payables: (parsed.payables ?? []) as never,
      accounts: parsed.accounts ?? [],
      hundi: parsed.hundi ?? [],
      nonTrade: parsed.nonTrade ?? [],
      profitToDate: parsed.profitToDate ?? null,
      fixedAssets: parsed.fixedAssets === true,
      draft: parsed.draft ?? null,
      branchId,
      part: openingPart(parsed.part) ?? "ALL",
     }, tx);
     if (prices) priced = await saveOpeningPrices(tx, co, branchId, prices.to, Array.isArray(prices.list) ? prices.list : [], cutoverDate);
     return posted;
    });
    id = r.documents[0]?.id ?? "";
    part = openingPart(parsed.part);
    back = parsed.branchId || "";
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath("/", "layout");
  // One part posted: back to the branch's opening, where the other part waits (0287).
  if (part) redirectWithToast(`/finance/opening${back ? `?branch=${back}` : ""}`, part === "STOCK" ? `Stock opening posted${priced ? `. ${priced.toLocaleString("en-US")} selling price${priced === 1 ? "" : "s"} saved` : ""}` : "Balances opening posted");
  redirectWithToast(id ? `/documents/${id}` : "/finance/opening", "Opening balances posted");
}

/** Before posting: which of the sheet's selling prices differ from what the branch charges, and where they may be saved. */
export async function checkOpeningPrices(branchId: string | null, list: SheetPrice[]) {
  const me = await requirePermission("accounting.post");
  const co = await companyId();
  const branch = await openingPriceTargets(sql, co, me.branchId ?? (branchId && isUuid(branchId) ? branchId : null));
  if (!branch) return null;
  const rows = (Array.isArray(list) ? list.slice(0, 20_000) : []).filter((x) => isUuid(String(x?.itemId))).map((x) => ({ itemId: x.itemId, price: Number(x.price), ...(x.levelId && isUuid(String(x.levelId)) ? { levelId: x.levelId } : {}) }));
  return { branch: branch.name, to: managesPriceLists(me) ? branch.to : (["NONE"] as PriceTo[]), ...(await openingPriceChanges(sql, co, branch.id, rows)) };
}

/** STOCK or BALANCES, as the screen sends it (0287); anything else is an opening of both. */
const openingPart = (v: unknown): "STOCK" | "BALANCES" | null => (v === "STOCK" || v === "BALANCES" ? v : null);

/**
 * Customer and supplier balances added to a branch's posted balances opening
 * (owner, 2026-12-20): debts left out when it was posted, brought in later
 * on the opening's own date. Posted by the owner or a company-wide admin, as
 * the opening is.
 */
export async function addOpeningBalances(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const me = await requirePermission("accounting.post");
  if (me.branchId) return { error: "The owner adds to a branch's opening." };
  let back = "";
  try {
    const co = await companyId();
    let parsed: { receivables?: OpeningPartnerLine[]; payables?: OpeningPartnerLine[]; branchId?: string | null;
      draft?: { receivables?: unknown[]; payables?: unknown[] } };
    try { parsed = JSON.parse(str(fd, "payload") || "null") ?? {}; } catch { return { error: "The balances could not be read" }; }
    const branchId = parsed.branchId && isUuid(parsed.branchId) ? parsed.branchId : null;
    const rows = [...(parsed.receivables ?? []), ...(parsed.payables ?? [])];
    // One branch only: a row with none belongs to it, as on the opening.
    if (rows.some((r) => !r.locationId)) {
      const branches = await sql`select id from location where company_id = ${co} and parent_id is null and is_active order by code`;
      const only = branchId ?? (branches.length === 1 ? branches[0].id as string : null);
      if (!only) return { error: "Choose the branch each balance belongs to" };
      for (const r of rows) r.locationId ??= only;
    }
    await addToOpeningBatch({ companyId: co, branchId, receivables: parsed.receivables ?? [], payables: parsed.payables ?? [],
      draftRows: parsed.draft ? { receivables: parsed.draft.receivables, payables: parsed.draft.payables } : undefined });
    back = branchId ?? "";
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath("/", "layout");
  redirectWithToast(`/finance/opening?${back ? `branch=${back}&` : ""}part=balances`, "Balances added to the opening");
}

/**
 * A branch's opening draft, shared (0285): its admin prepares it on one
 * computer, the owner reviews and posts it on another. A branch admin saves
 * only their own branch's.
 */
/**
 * Wi-Fi tablets filed under an IMEI category (Artharwaddy's pads, 2026-12-19):
 * their sheet gives a serial number, which can never post as an IMEI. Switched
 * to serial numbers from the opening's popup. Only products with no unit
 * recorded yet: one already holding IMEIs stays as it is.
 * to NONE (desk phones whose sheet has no number, 2026-12-26): counted by
 * quantity, and only while none is in stock anywhere.
 */
export async function trackProductsBy(ids: unknown, to: "IMEI" | "SERIAL" | "NONE"): Promise<{ error: string } | { ok: true; ids: string[] }> {
  try {
    await requirePermission("items.manage");
    const co = await companyId();
    const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && isUuid(x)).slice(0, 500) : [];
    if (!list.length) return { error: "No products were named." };
    if (!["IMEI", "SERIAL", "NONE"].includes(to)) return { error: "Choose IMEI, serial number or no number." };
    const from = ["IMEI", "SERIAL"].filter((x) => x !== to);
    const done = await sql`
      update item i set identity = ${to}
       where i.company_id = ${co} and i.id = any(${list}::uuid[]) and i.identity = any(${from})
         and not exists (select 1 from stock_serial s where s.item_id = i.id)
         and (${to} <> 'NONE' or not exists (select 1 from stock_movement m where m.item_id = i.id group by m.location_id having sum(m.qty) <> 0))
      returning i.id`;
    const ids2 = done.map((r) => r.id as string);
    if (ids2.length < list.length) {
      const kept = await sql`select code from item where company_id = ${co} and id = any(${list}::uuid[]) and identity = any(${from})`;
      if (kept.length) return { error: `${kept.map((k) => k.code).join(", ")} already ${kept.length === 1 ? "has" : "have"} numbers or stock recorded, so how ${kept.length === 1 ? "it is" : "they are"} tracked cannot change here. Leave ${kept.length === 1 ? "it" : "them"} as before and press Continue.` };
    }
    revalidatePath("/finance/opening");
    return { ok: true, ids: ids2 };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function saveOpeningDraft(branchId: string, draft: unknown, part: "STOCK" | "BALANCES"): Promise<{ ok: true; savedAt: string } | { ok: false; error: string }> {
  const me = await requirePermission("accounting.post");
  try {
    const co = await companyId();
    if (me.branchId && me.branchId !== branchId) return { ok: false, error: "You can prepare only your own branch's opening." };
    const [b] = await sql`select 1 from location where id = ${branchId} and company_id = ${co} and parent_id is null`;
    if (!b) return { ok: false, error: "Choose a branch" };
    if (!openingPart(part)) return { ok: false, error: "Say which part of the opening this draft is" };
    const json = JSON.stringify(draft ?? null);
    if (json.length > 8_000_000) return { ok: false, error: "This draft is too large to save" };
    const [r] = await sql`
      insert into opening_draft (company_id, location_id, part, draft, saved_by)
      values (${co}, ${branchId}, ${part}, ${sql.json(draft as never)}, ${me.id})
      on conflict (company_id, location_id, part) do update set draft = excluded.draft, saved_by = excluded.saved_by, saved_at = now()
      returning to_char(saved_at, 'DD Mon HH24:MI') as at`;
    // One start date per branch (owner, 2026-12-20): the other part's draft moves with this one.
    const cutover = (draft as { cutover?: unknown } | null)?.cutover;
    if (typeof cutover === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cutover)) {
      await sql`update opening_draft set draft = jsonb_set(draft, '{cutover}', to_jsonb(${cutover}::text))
                 where company_id = ${co} and location_id = ${branchId} and part <> ${part} and jsonb_typeof(draft) = 'object'`;
    }
    return { ok: true, savedAt: r.at as string };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Undo the posted opening while nothing is built on it; the screen comes back filled in. */
export async function undoOpening(prev: unknown, fd: FormData): Promise<ActionResult> {
  // Named on the reversals and the asset history, as a single void is.
  return asActor((await currentUser())?.id, () => undoOpeningInner(prev, fd));
}
async function undoOpeningInner(_prev: unknown, fd: FormData): Promise<ActionResult> {
  // It posts against the opening and voids documents: both permissions.
  const me = await requirePermission("accounting.post");
  await requirePermission("documents.void");
  if (me.branchId) return { error: "Only the owner can undo an opening." };
  try {
    await undoOpeningBatch({ companyId: await companyId(), reason: str(fd, "reason"), branchId: str(fd, "branch_id") || null,
      part: openingPart(str(fd, "part")) });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath("/", "layout");
  const branch = str(fd, "branch_id"), part = openingPart(str(fd, "part"));
  redirectWithToast(branch && isUuid(branch) ? `/finance/opening?branch=${branch}${part ? `&part=${part.toLowerCase()}` : ""}` : "/finance/opening",
    "Opening undone. Correct the entries and post again.");
}

/**
 * Raise a settlement again for a sale whose first one was voided.
 *
 * Deliberate rather than automatic. Voiding a settlement is a decision, and
 * the replacement is another one — a posting that quietly re-ran on its own
 * would make the void look like it had not worked.
 */
export async function replaceConsignmentSettlement(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("documents.void");
  const invoiceId = str(fd, "invoice_id");
  try {
    const co = await companyId();
    if (!invoiceId) return { error: "No invoice given" };
    const raised = await resettleConsignmentSale({ companyId: co, salesInvoiceId: invoiceId });
    if (raised.length === 0) return { error: "Nothing was left to settle" };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  financeRevalidate();
  revalidatePath(`/documents/${invoiceId}`);
  redirectWithToast(`/documents/${invoiceId}`, "Replacement settlement posted");
}

/**
 * Record what a supplier said about when an order line will arrive.
 *
 * Append-only: there is no edit and no delete, because the history is the
 * point. A supplier who confirms the 10th, rings to say the 17th, and
 * delivers on the 17th has missed a commitment, and that is only visible
 * while the first row still exists.
 *
 * `kind` is required from the caller rather than inferred. The obvious
 * inference — first row is INITIAL, the rest are revisions — would quietly
 * file every buyer-agreed change as a supplier failure, which is the one
 * mistake this whole design exists to avoid.
 */
export async function recordSupplierConfirmation(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("purchase.post");
  let orderId = "";
  try {
    const co = await companyId();
    const lineId = str(fd, "order_line_id");
    const date = str(fd, "confirmed_date");
    const kind = str(fd, "kind");
    orderId = str(fd, "document_id");

    if (!lineId) return { error: "Which line is being confirmed?" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Give a date" };
    if (!["INITIAL", "SUPPLIER_REVISION", "BUYER_AGREED"].includes(kind)) {
      return { error: "Say who moved the date" };
    }

    const qty = Number(str(fd, "qty"));
    if (!Number.isFinite(qty) || qty <= 0) {
      return { error: "Confirmed quantity must be more than nought" };
    }

    // The line has to belong to this company as well as to a purchase
    // order — the trigger checks the second, nothing else checks the first.
    const [line] = await sql`
      select dl.id, dl.base_qty
        from document_line dl
        join document d on d.id = dl.document_id
       where dl.id = ${lineId} and d.company_id = ${co}
         and d.doc_type = 'PURCHASE_ORDER' and d.status = 'POSTED'`;
    if (!line) return { error: "That purchase order line is not available" };

    if (qty > Number(line.base_qty)) {
      return {
        error: `The line is for ${Number(line.base_qty)}; a supplier cannot `
          + `confirm ${qty}`,
      };
    }

    await sql`
      insert into purchase_confirmation
        (company_id, order_line_id, qty, confirmed_date, kind, source, note)
      values (${co}, ${lineId}, ${qty}, ${date}::date, ${kind},
              ${str(fd, "source") || null}, ${str(fd, "note") || null})`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (orderId) revalidatePath(`/documents/${orderId}`);
  revalidatePath("/purchases/supplier-performance");
  return { ok: true };
}

/**
 * Save this company's normalization boundaries and business targets.
 *
 * Both go in one form because they belong to one conversation, and both
 * are stored as partial objects: a blank field means "no opinion, use the
 * default", which is not the same as a zero. Only fields actually filled
 * in are written, so a later change to a default still reaches a company
 * that never had a view on it.
 */
export async function saveSupplierPerformanceSettings(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requirePermission("purchase.view");
  try {
    const co = await companyId();

    const thresholds: Record<string, number> = {};
    for (const key of ["cvLimit", "premiumCeiling", "deviationCeiling",
                       "varianceCeiling"]) {
      const raw = str(fd, `t_${key}`);
      if (raw === "") continue;
      const v = Number(raw);
      // Zero would score every supplier zero on that axis, which is a
      // mistake worth refusing rather than quietly rounding up.
      if (!Number.isFinite(v) || v <= 0) {
        return { error: `${key} must be more than nought, or left blank` };
      }
      thresholds[key] = v;
    }

    const targets: Record<string, number | null> = {};
    for (const [k] of fd.entries()) {
      if (!k.startsWith("g_")) continue;
      const id = k.slice(2);
      const raw = str(fd, k);
      if (raw === "") { targets[id] = null; continue; }
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0) {
        return { error: `The target for ${id} must be nought or more` };
      }
      targets[id] = v;
    }

    await sql`
      insert into supplier_performance_setting (company_id, thresholds, targets)
      values (${co}, ${sql.json(thresholds)}, ${sql.json(targets)})
      on conflict (company_id) do update
         set thresholds = excluded.thresholds,
             targets = excluded.targets,
             updated_at = now()`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/purchases/supplier-performance");
  revalidatePath("/purchases/supplier-performance/settings");
  return { ok: true };
}

/**
 * Save the axes currently on screen under a name.
 *
 * Order is stored with the selection, because a radar's shape changes
 * entirely with the order of its spokes and two people comparing charts
 * need the same sequence.
 */
export async function saveRadarPreset(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requireUser();
  try {
    const co = await companyId();
    const name = str(fd, "name").trim();
    if (!name) return { error: "Give the preset a name" };

    const axes = sanitizeAxes(str(fd, "axes").split(",").filter(Boolean));
    if (!axes) {
      return { error: "A preset needs between three and six measurable metrics" };
    }

    const makeDefault = str(fd, "is_default") === "on";
    await sql.begin(async (tx) => {
      // One default per company, enforced by a partial unique index — so
      // the old one has to stand down in the same transaction rather than
      // the insert failing on a constraint the user never sees.
      if (makeDefault) {
        await tx`update supplier_radar_preset set is_default = false
                  where company_id = ${co} and is_default`;
      }
      await tx`
        insert into supplier_radar_preset (company_id, name, axes, is_default)
        values (${co}, ${name}, ${sql.json(axes)}, ${makeDefault})
        on conflict (company_id, name) do update
           set axes = excluded.axes,
               is_default = excluded.is_default,
               updated_at = now()`;
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/purchases/supplier-performance");
  return { ok: true };
}

export async function deleteRadarPreset(
  _prev: unknown, fd: FormData,
): Promise<ActionResult> {
  await requireUser();
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: "Which preset?" };
    await sql`delete from supplier_radar_preset
               where id = ${id} and company_id = ${co}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/purchases/supplier-performance");
  return { ok: true };
}

// --------------------------------------------------------- price levels --

/** The branches ticked on a price level's form: every branch of the company not ticked does not use it. */
const notAtFrom = (co: string, fd: FormData) => sql`
  coalesce((select array_agg(l.id) from location l where l.company_id = ${co} and l.parent_id is null
             and l.id = any(${fd.getAll("branch").map(String).filter(isUuid)}::uuid[])
             and not l.id = any(${fd.getAll("used_at").map(String).filter(isUuid)}::uuid[])), '{}')`;

/**
 * A price level is a column on the price list: Wholesale, Retail, and
 * whatever else a business sells at. Setup creates the first two and, until
 * now, that was the end of it — a shop with a third kind of customer had no
 * way to say so.
 *
 * Levels are ordered rather than ranked. sort_order decides which column
 * comes first on the price list and, more consequentially, which price a
 * customer on no level at all is quoted: the first one. So the order is a
 * real decision, not decoration.
 */
export async function createPriceLevel(_prev: unknown, fd: FormData): Promise<ActionResult> {
  if (!managesPriceLists(await requirePermission("items.manage"))) return { error: await m("priceListsCompanyAdmin") };
  let code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const name = str(fd, "name");

    if (!name) return { error: await m("nameRequired") };
    // Shops with branches are asked for the name only (0306); the code comes from it.
    if (!code) {
      const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 10) || "LEVEL";
      const used = new Set((await sql`select code from price_level where company_id = ${co}`).map((r) => r.code as string));
      code = base;
      for (let i = 2; used.has(code); i++) code = `${base}${i}`;
    }

    const dup = await sql`
      select 1 from price_level where company_id = ${co} and code = ${code}`;
    if (dup.length) return { error: await m("codeUsed", { code }) };

    // Last by default. A new level should not quietly become the one that
    // customers on no level get quoted.
    const [last] = await sql`
      select coalesce(max(sort_order), 0) + 1 as next
        from price_level where company_id = ${co} and branch_id is null`;

    await sql`
      insert into price_level (company_id, code, name, sort_order, not_at)
      values (${co}, ${code}, ${name}, ${Number(last.next)}, ${notAtFrom(co, fd)})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/prices");
  revalidatePath("/partners/new");
  redirectWithToast("/items/prices?levels=1", "Price level added");
}

export async function updatePriceLevel(_prev: unknown, fd: FormData): Promise<ActionResult> {
  if (!managesPriceLists(await requirePermission("items.manage"))) return { error: await m("priceListsCompanyAdmin") };
  const code = str(fd, "code").toUpperCase();

  try {
    const co = await companyId();
    const id = str(fd, "id");
    const name = str(fd, "name");

    if (!id) return { error: await m("choosePriceLevel") };
    if (!code) return { error: await m("codeRequired") };
    if (!name) return { error: await m("nameRequired") };

    const order = Number(str(fd, "sort_order"));
    if (!Number.isFinite(order) || order < 1) return { error: "Order must be 1 or more" };

    await sql`
      update price_level
         set code = ${code}, name = ${name}, sort_order = ${order}
       where id = ${id} and company_id = ${co} and branch_id is null`;
    await sql`select fn_name_branch_price_levels(${co})`;
  } catch (e) {
    if (isUniqueViolation(e)) return { error: await m("codeUsed", { code }) };
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/prices");
  revalidatePath("/partners");
  redirectWithToast("/items/prices?levels=1", "Price level saved");
}

/** Ticks or unticks a branch on a price level (0306). Its own prices there are kept, and come back with the tick. */
export async function setPriceLevelBranch(levelId: string, branchId: string, on: boolean): Promise<ActionResult> {
  if (!managesPriceLists(await requirePermission("items.manage"))) return { error: await m("priceListsCompanyAdmin") };
  try {
    const co = await companyId();
    if (!isUuid(levelId) || !isUuid(branchId)) return { error: await m("choosePriceLevel") };
    const r = await sql`
      update price_level p
         set not_at = case when ${on === true} then array_remove(p.not_at, l.id) else array_append(array_remove(p.not_at, l.id), l.id) end
        from location l
       where p.id = ${levelId} and p.company_id = ${co} and p.branch_id is null and p.id <> fn_sale_price_level(${co})
         and l.id = ${branchId} and l.company_id = ${co} and l.parent_id is null`;
    if (!r.count) return { error: await m("priceLevelAlways") };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  revalidatePath("/items/prices");
  revalidatePath("/sales/new");
  return { ok: true };
}

export async function deletePriceLevel(_prev: unknown, fd: FormData): Promise<ActionResult> {
  if (!managesPriceLists(await requirePermission("items.manage"))) return { error: await m("priceListsCompanyAdmin") };
  try {
    const co = await companyId();
    const id = str(fd, "id");
    if (!id) return { error: await m("choosePriceLevel") };

    const [last] = await sql`
      select count(*)::int as n from price_level where company_id = ${co} and branch_id is null`;
    if (Number(last.n) <= 1) {
      return { error: "This is the only price level — every item needs somewhere to be priced" };
    }

    await sql`delete from price_level where id = ${id} and company_id = ${co} and branch_id is null`;
  } catch (e) {
    if (isForeignKeyViolation(e)) {
      // There is no is_active on price_level to fall back on, so say what
      // actually has to happen rather than offering a retire that does not
      // exist.
      return {
        error: "This level is in use by a price, a branch's own prices, a customer or a posted document. " +
               "Clear those first — a document keeps the level it was priced at.",
      };
    }
    return { error: e instanceof Error ? e.message : String(e) };
  }

  revalidatePath("/items/prices");
  redirectWithToast("/items/prices?levels=1", "Price level deleted");
}

/**
 * Define a pack for one item, from the voucher being typed.
 *
 * The posting engine refuses a line in a unit the item has no pack for,
 * which is correct — guessing 1:1 is how stock quietly stops matching the
 * shelf. But refusing mid-document meant leaving the document to go and
 * edit the item, and an abandoned entry is its own kind of data loss.
 *
 * Returns the pack rather than redirecting: the caller is a voucher that
 * must stay exactly where it is, with everything already typed into it.
 */
export async function addItemPack(
  itemId: string, uomId: string, factor: number,
): Promise<ActionResult | { pack: true; uomId: string; code: string; factor: number }> {
  await requirePermission("items.manage");
  try {
    const co = await companyId();
    if (!itemId || !uomId) return { error: "Choose an item and a unit" };
    if (!(factor > 0)) return { error: "A pack has to hold more than nothing" };

    const [item] = await sql`
      select base_uom_id from item where id = ${itemId} and company_id = ${co}`;
    if (!item) return { error: "Item not found" };
    if (item.base_uom_id === uomId) {
      return { error: "That is the item's own unit — a pack has to be a different one" };
    }

    const [uom] = await sql`select code from uom where id = ${uomId} and company_id = ${co}`;
    if (!uom) return { error: "Unit not found" };

    await sql`
      insert into item_uom (company_id, item_id, uom_id, factor)
      values (${co}, ${itemId}, ${uomId}, ${factor})
      on conflict (item_id, uom_id) do update set factor = ${factor}`;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  // No redirect: the voucher stays open. These are the screens that read
  // packs, so they pick it up on their next load.
  revalidatePath("/items");
  revalidatePath("/items/prices");
  // Tagged `pack` rather than `ok`: ActionResult already has an ok-shape,
  // so a caller could not tell the two apart by narrowing.
  const [u] = await sql`select code from uom where id = ${uomId}`;
  return { pack: true as const, uomId, code: u.code as string, factor };
}

// ------------------------------------------------------- bulk delete ----

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Items among `ids` that something keeps — a document line, a movement, a
 * serial, a lot. Read from the catalogue's own foreign keys, so a table added
 * later that points at an item is honoured without anyone remembering this.
 */
async function itemsWithHistory(tx: typeof sql, ids: string[]): Promise<Set<string>> {
  const refs = await tx<{ tbl: string; col: string }[]>`
    select c.conrelid::regclass::text as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'item'::regclass
       and c.confdeltype in ('a', 'r') and array_length(c.conkey, 1) = 1
       and c.conrelid <> 'item'::regclass`;
  const kept = new Set<string>();
  for (const r of refs) {
    const rows = await tx`select distinct ${tx(r.col)}::text as id from ${tx(r.tbl)} where ${tx(r.col)} in ${tx(ids)}`;
    for (const x of rows) kept.add(x.id as string);
  }
  return kept;
}

/**
 * Removes the chosen items. One with history cannot be deleted without
 * rewriting the books, so it is deactivated instead — gone from every list,
 * still there for the documents that name it. A model left with no variants
 * goes with them.
 */
export async function bulkDeleteItems(ids: string[]): Promise<{ ok: string } | { error: string }> {
  const u = await requirePermission("items.manage");
  let run = 0;
  const co = await companyId();
  const wanted = [...new Set(ids)].filter((x) => UUID_RE.test(x));
  const bt = await serverT("bulkDelete");
  if (wanted.length === 0) return { error: bt("nothingChosen") };
  try {
    run = await beginHeavy("bulk.delete-items", { companyId: u.companyId, who: u.id });
    const result = await sql.begin(async (tx) => {
      const mine = (await tx`select id::text as id, parent_item_id::text as parent from item
                              where company_id = ${co} and id in ${tx(wanted)}`) as unknown as { id: string; parent: string | null }[];
      if (mine.length === 0) return { deleted: 0, hidden: 0, stocked: 0 };
      // On the shelf: neither deleted nor hidden. Hiding it would take stock
      // that is still there out of every list while its value stays on the
      // balance sheet.
      const stocked = new Set((await tx`
        select item_id::text as id from v_stock_on_hand
         where item_id in ${tx(mine.map((m) => m.id))} and qty_on_hand <> 0`).map((r) => r.id as string));
      const stockedCount = stocked.size;
      for (const m of mine) if (stocked.has(m.id) && m.parent) stocked.add(m.parent);
      const all = mine.map((m) => m.id).filter((x) => !stocked.has(x));
      if (all.length === 0) return { deleted: 0, hidden: 0, stocked: stockedCount };
      const kept = await itemsWithHistory(tx as unknown as typeof sql, all);
      // A model whose variants are not all going stays: its variants need it.
      const stillParent = await tx`select distinct parent_item_id::text as id from item
                                    where parent_item_id in ${tx(all)} and not (id in ${tx(all)})`;
      for (const x of stillParent) kept.add(x.id as string);
      // …and a variant that has to stay keeps its model.
      for (const m of mine) if (kept.has(m.id) && m.parent && all.includes(m.parent)) kept.add(m.parent);
      const del = all.filter((x) => !kept.has(x));
      const hide = all.filter((x) => kept.has(x));
      if (del.length) {
        await tx`delete from item where id in ${tx(del)} and parent_item_id is not null`;
        await tx`delete from item where id in ${tx(del)}`;
      }
      if (hide.length) await tx`update item set is_active = false where id in ${tx(hide)}`;
      // Models left with nothing under them.
      const parents = [...new Set(mine.map((m) => m.parent).filter((p): p is string => Boolean(p)))];
      let models = 0;
      if (parents.length) {
        const empty = (await tx`select p.id::text as id from item p where p.id in ${tx(parents)}
                                 and not exists (select 1 from item c where c.parent_item_id = p.id and c.is_active)`)
          .map((r) => r.id as string);
        if (empty.length) {
          const pk = await itemsWithHistory(tx as unknown as typeof sql, empty);
          const withKids = new Set((await tx`select distinct parent_item_id::text as id from item
                                              where parent_item_id in ${tx(empty)}`).map((r) => r.id as string));
          const goes = empty.filter((x) => !pk.has(x) && !withKids.has(x));
          const off = empty.filter((x) => !goes.includes(x));
          if (goes.length) await tx`delete from item where id in ${tx(goes)}`;
          if (off.length) await tx`update item set is_active = false where id in ${tx(off)}`;
          models = empty.length;
        }
      }
      return { deleted: del.length, hidden: hide.length, models, stocked: stockedCount };
    });
    revalidatePath("/products");
    revalidatePath("/items");
    revalidatePath("/inventory");
    revalidatePath("/items/stock");
    const parts = [bt("deleted", { n: result.deleted })];
    if (result.hidden) parts.push(bt("hidden", { n: result.hidden }));
    if (result.stocked) parts.push(bt("stocked", { n: result.stocked }));
    return { ok: parts.join(" · ") };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    if (run) await endHeavy(run);
  }
}

/** Accept every suggested cash flow classification as it stands. */
export async function confirmCashFlowSuggestions(): Promise<void> {
  await requirePermission("accounting.post");
  const co = await companyId();
  await sql`update account set cash_flow_confirmed = true
             where company_id = ${co} and is_postable and not cash_flow_confirmed`;
  revalidatePath("/settings/accounts");
  revalidatePath("/finance/cash-flow");
}

/**
 * Books health "Fix": an account under a fixed asset heading gets the cash
 * flow classification IAS 7 needs (investing / fixed asset, or operating /
 * non-cash for depreciation). The rule is lib/books-health.ts chartMisfits;
 * an account it does not flag is left alone.
 */
export async function fixAccountCashFlow(fd: FormData): Promise<void> {
  await requirePermission("accounting.post");
  const co = await companyId();
  const id = str(fd, "id");
  const { chartMisfits } = await import("./books-health");
  const [m] = id ? await chartMisfits(co, id) : [];
  if (m) await sql`update account set cash_flow_class = ${m.want_class}, indirect_role = ${m.want_role}, cash_flow_confirmed = true
                    where id = ${id} and company_id = ${co}`;
  revalidatePath("/finance/health");
  revalidatePath("/settings/accounts");
  revalidatePath("/finance/cash-flow");
}

/**
 * Which of these IMEIs or serials the company already has on file, and where
 * each stands — so a receipt can say "already in stock" as the number is
 * scanned rather than when Post is pressed. The engine refuses the same set
 * (any unit recorded before, in any state); this only says so sooner.
 */
export async function serialsOnFile(values: string[]): Promise<Record<string, string>> {
  await requireUser();
  const co = await companyId();
  const v = [...new Set(values.map((x) => x.trim()).filter((x) => x.length >= 5))].slice(0, 2000);
  if (v.length === 0) return {};
  const rows = await sql<{ serial_no: string; imei2: string | null; device_serial: string | null; status: string; location_name: string | null }[]>`
    select s.serial_no, s.imei2, s.device_serial, v.status, v.location_name
      from stock_serial s
      join v_stock_serial v on v.serial_id = s.id
     where s.company_id = ${co}
       and (s.serial_no = any(${v}) or s.imei2 = any(${v}) or s.device_serial = any(${v}))`;
  const label = (r: (typeof rows)[number]) =>
    r.status === "IN_STOCK" ? `In stock${r.location_name ? ` at ${r.location_name}` : ""}`
    : r.status === "SOLD" ? "Already sold"
    : `Already on file (${r.status.toLowerCase().replace(/_/g, " ")})`;
  const out: Record<string, string> = {};
  for (const r of rows) for (const x of [r.serial_no, r.imei2, r.device_serial]) if (x && v.includes(x)) out[x] = label(r);
  return out;
}

// ---- who acted (2026-11-29) ----------------------------------------------
// Each action that voids or corrects runs as the person signed in, so the
// history it writes says who did it (lib/actor.ts).

export async function correctOrder(...args: Parameters<typeof correctOrderInner>): ReturnType<typeof correctOrderInner> {
  return asActor((await currentUser())?.id, () => correctOrderInner(...args));
}
export async function correctVoucher(...args: Parameters<typeof correctVoucherInner>): ReturnType<typeof correctVoucherInner> {
  return asActor((await currentUser())?.id, () => correctVoucherInner(...args));
}
export async function correctSettlement(...args: Parameters<typeof correctSettlementInner>): ReturnType<typeof correctSettlementInner> {
  return asActor((await currentUser())?.id, () => correctSettlementInner(...args));
}
export async function correctInvoice(...args: Parameters<typeof correctInvoiceInner>): ReturnType<typeof correctInvoiceInner> {
  return asActor((await currentUser())?.id, () => correctInvoiceInner(...args));
}
export async function voidDocumentAction(...args: Parameters<typeof voidDocumentActionInner>): ReturnType<typeof voidDocumentActionInner> {
  return asActor((await currentUser())?.id, () => voidDocumentActionInner(...args));
}
