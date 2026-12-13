import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Factory, FileText, Package, Warehouse, ReceiptText, Store, Smartphone, MapPin, Tag } from "lucide-react";
import { requireUser, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { serialJourney } from "@/lib/phone";
import { shortDate, DISPLAY_TZ } from "@/lib/format";

/** 14:05:09, in the shop's own zone. */
const timeSec = (d: string | Date) => new Date(d).toLocaleTimeString("en-GB", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: DISPLAY_TZ });
import { SerialHoldForm } from "@/components/serial-hold-form";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";

export async function generateMetadata() {
  return { title: (await getTranslations("inventory"))("journey.title") };
}

type Ref = { id: string; no: string } | null;
// Which way each event moves the phone: into stock, out of it, or neither.
const SIGN: Record<string, number> = { RECEIVED: 1, CUSTOMER_RETURN: 1, RESTORED: 1, SOLD: -1, SUPPLIER_RETURN: -1, WRITTEN_OFF: -1 };

/**
 * One phone, from supplier to customer, for anyone who can open the document
 * it was on. Physical facts only: what it is, where it came from, where it
 * went. Its cost lives in the inventory module's panel, behind that module's
 * permission, and is not read here at all.
 */
export default async function ImeiJourney({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const t = await getTranslations("inventory");
  const { id } = await params;
  const d = await serialJourney(user.companyId, id);
  // A phone at another branch is not found by someone who sees only their own.
  const seen = await seenLocations();
  if (!d || (seen && !seen.includes(d.unit.location_id as string))) notFound();
  const { unit: u, events, holds } = d;
  const status = (s: string) => (t.has(`status.${s}`) ? t(`status.${s}`) : s);
  const bill = u.bill as Ref, invoice = u.invoice as Ref;
  // How it left, if it has: sold to a customer, sent back to the supplier,
  // written off, or issued some other way. Only a sale has an invoice and a
  // customer; a supplier return's partner is the supplier.
  const exit: "sold" | "returned" | "writtenOff" | "issued" | null =
    u.status === "SOLD" ? "sold" : u.status === "RETURNED_TO_SUPPLIER" ? "returned"
      : u.status === "WRITTEN_OFF" ? "writtenOff" : u.out_document_id ? "issued" : null;
  const gone = exit !== null;
  // Stock brought in by the opening balance: no supplier or bill in this app.
  const opening = u.received_doc_type === "OPENING_BALANCE";
  const options = (u.options as string[] | null) ?? [];
  const outDoc = exit === "sold" && invoice
    ? { no: invoice.no, href: `/documents/${invoice.id}` }
    : gone ? { no: u.out_doc_no as string, href: `/documents/${u.out_document_id}` } : null;

  /* Supplier → bill → receipt → where it was kept → the document it left on →
     who has it. A step not reached yet stays in the row, faded, so the path
     reads the same for every phone. */
  const steps: { icon: React.ReactNode; label: string; value: string | null; href: string | null; here?: boolean }[] = [
    { icon: <Factory size={18} />, label: t("journey.supplier"), value: u.supplier_name ?? (opening ? t("journey.beforeApp") : null), href: null },
    { icon: <FileText size={18} />, label: t("journey.purchaseInvoice"), value: bill?.no ?? (opening ? t("journey.beforeApp") : null), href: bill ? `/documents/${bill.id}` : null },
    { icon: <Package size={18} />, label: opening ? t("journey.openingStock") : t("journey.goodsReceipt"), value: u.received_on, href: u.received_document_id ? `/documents/${u.received_document_id}` : null },
    { icon: <Warehouse size={18} />, label: gone ? t("journey.keptAt") : t("journey.nowAt"), value: u.location_name, href: null, here: !gone },
    { icon: <ReceiptText size={18} />,
      label: exit === "returned" ? t("journey.supplierReturn") : exit === "writtenOff" ? t("journey.writeOff")
        : exit === "issued" ? t("journey.issuedOn") : t("journey.salesInvoice"),
      value: outDoc?.no ?? null, href: outDoc?.href ?? null },
    exit === "returned"
      ? { icon: <Factory size={18} />, label: t("journey.backWithSupplier"), value: u.customer_name ?? u.supplier_name, href: null, here: true }
      : exit === "writtenOff"
        ? { icon: <Store size={18} />, label: t("journey.ended"), value: t("journey.writtenOff"), href: null, here: true }
        : { icon: <Store size={18} />, label: exit === "issued" ? t("journey.issuedTo") : t("journey.customer"),
            value: gone ? u.customer_name : null, href: null, here: gone },
  ];

  // Every document the phone was on, once, oldest first.
  const docs = new Map<string, { id: string; no: string; type: string; date: string; party: string | null }>();
  for (const e of events as any[]) {
    if (e.document_id && !docs.has(e.document_id)) docs.set(e.document_id, { id: e.document_id, no: e.doc_no, type: e.doc_type, date: e.doc_date, party: e.partner_name });
  }
  if (bill && !docs.has(bill.id)) docs.set(bill.id, { id: bill.id, no: bill.no, type: "PURCHASE_INVOICE", date: u.received_date, party: u.supplier_name });
  if (exit === "sold" && invoice && !docs.has(invoice.id)) docs.set(invoice.id, { id: invoice.id, no: invoice.no, type: "SALES_INVOICE", date: u.out_date, party: u.customer_name });
  const docType = (k: string) => (t.has(`journey.doc.${k}`) ? t(`journey.doc.${k}`) : k.replace(/_/g, " ").toLowerCase());
  const warranty = (months: number | null, to: string | null) =>
    months && to ? t("dev.monthsTo", { months, date: shortDate(to) }) : "—";

  return (
    <>
      <Breadcrumbs trail={[{ label: t("journey.crumb") }, { label: u.imei as string }]} />
      <div className="page-head">
        <h1>{t("journey.title")}</h1>
        <p className="page-sub">{t("journey.sub")}</p>
      </div>

      <section className="card ij-hero">
        <div className="ij-photo">
          {u.photo ? <img src={u.photo as string} alt="" /> : <Smartphone size={44} aria-hidden="true" />}
        </div>
        <div className="ij-what">
          <h2>{[u.model_name ?? u.item_name, ...options].join(" · ")}</h2>
          <dl className="ij-ids">
            <div><dt>{t("journey.imei")}</dt><dd className="m">{u.imei}</dd></div>
            {u.imei2 && <div><dt>{t("dev.imei2")}</dt><dd className="m">{u.imei2}</dd></div>}
            {u.device_serial && <div><dt>{t("dev.makerSerial")}</dt><dd className="m">{u.device_serial}</dd></div>}
          </dl>
          <div className="ij-chips">
            <span className={`pill ${u.status === "IN_STOCK" ? "ok" : u.status === "SOLD" ? "posted" : "warn"}`}>{status(u.status)}</span>
            {u.was_returned && <span className="pill warn">{t("dev.returnedBefore")}</span>}
            {u.hold_kind && <span className="pill warn">{t.has(`dev.holdKind.${u.hold_kind}`) ? t(`dev.holdKind.${u.hold_kind}`) : u.hold_kind}</span>}
            <span className="ij-chip"><MapPin size={14} aria-hidden="true" />{u.location_name}</span>
            {u.brand_name && <span className="ij-chip"><Tag size={14} aria-hidden="true" />{u.brand_name}</span>}
          </div>
        </div>
        <dl className="ij-facts">
          <div><dt>{t("journey.received")}</dt><dd>{u.received_date ? shortDate(u.received_date) : "—"}</dd></div>
          <div><dt>{t("dev.supplierWarranty")}</dt><dd>{warranty(u.supplier_warranty_months, u.supplier_warranty_expiry)}</dd></div>
          <div><dt>{exit === "returned" ? t("journey.returned") : exit === "writtenOff" ? t("journey.writtenOff")
            : exit === "issued" ? t("journey.issuedOn") : t("journey.sold")}</dt><dd>{u.out_date ? shortDate(u.out_date) : "—"}</dd></div>
          {exit !== "returned" && exit !== "writtenOff" && (
            <div><dt>{t("dev.customerWarranty")}</dt><dd>{warranty(u.warranty_months, u.warranty_expiry)}</dd></div>
          )}
        </dl>
      </section>

      <section className="card ij-flow" aria-label={t("journey.flow")}>
        {steps.map((s, i) => (
          <div key={i} className="ij-step-wrap">
            {i > 0 && <ArrowRight size={18} className="ij-arrow" aria-hidden="true" />}
            <div className={`ij-step${s.value ? "" : " ij-pending"}${s.here ? " ij-here" : ""}`}>
              <span className="ij-icon" aria-hidden="true">{s.icon}</span>
              <span className="ij-step-text">
                <small>{s.label}</small>
                {s.value
                  ? s.href ? <Link href={s.href} title={s.value}><strong>{s.value}</strong></Link> : <strong title={s.value}>{s.value}</strong>
                  : <span className="page-sub">{t("journey.notYet")}</span>}
              </span>
            </div>
          </div>
        ))}
      </section>

      <div className="ij-grid">
        <section className="card">
          <div className="card-head"><h2>{t("journey.movements")}</h2></div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>{t("journey.date")}</th><th>{t("journey.document")}</th><th>{t("journey.movement")}</th><th className="r">{t("journey.qty")}</th></tr></thead>
              <tbody>
                {(events as any[]).map((e, i) => {
                  const sign = SIGN[e.event] ?? 0;
                  const what = e.event === "SOLD" && (events as any[]).slice(0, i).some((x) => x.event === "SOLD") ? t("dev.resold")
                    : t.has(`dev.ev.${e.event}`) ? t(`dev.ev.${e.event}`) : e.event;
                  return (
                    <tr key={i} className={e.status === "REVERSED" ? "ij-voided" : undefined}>
                      {/* The day, and the moment to the second: two moves on one day read in order. */}
                      <td>{shortDate(e.created_at)}<div className="subline m">{timeSec(e.created_at)}</div></td>
                      <td className="code">{e.document_id ? <Link href={`/documents/${e.document_id}`}>{e.doc_no}</Link> : "—"}</td>
                      <td className="wrap">
                        {what}{e.status === "REVERSED" && ` ${t("dev.voided")}`}
                        <div className="subline">{[e.partner_name, [e.from_location, e.to_location].filter(Boolean).join(" → "), e.acted_by && t("dev.by", { name: e.acted_by })].filter(Boolean).join(" · ")}</div>
                      </td>
                      <td className={`r ij-qty${sign > 0 ? " in" : sign < 0 ? " out" : ""}`}>{sign > 0 ? "+1" : sign < 0 ? "−1" : "·"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h2>{t("journey.linked")}</h2></div>
          <div className="tablewrap">
            <table>
              <thead><tr><th>{t("journey.document")}</th><th>{t("journey.type")}</th><th>{t("journey.date")}</th><th>{t("journey.party")}</th></tr></thead>
              <tbody>
                {[...docs.values()].map((x) => (
                  <tr key={x.id}>
                    <td className="code"><Link href={`/documents/${x.id}`}>{x.no}</Link></td>
                    <td>{docType(x.type)}</td>
                    <td>{x.date ? shortDate(x.date) : "—"}</td>
                    <td>{x.party ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {can(user, "inventory.manage") && (u.status === "IN_STOCK" || u.hold_kind) && (
        <div id="hold"><SerialHoldForm serialId={u.serial_id as string} held={u.hold_kind as string | null} /></div>
      )}
      {holds.length > 0 && (
        <p className="page-sub">
          {t("dev.holds")} {holds.map((h: any) => `${t.has(`dev.holdKind.${h.kind}`) ? t(`dev.holdKind.${h.kind}`) : h.kind.toLowerCase()} ${shortDate(h.created_at)}${h.released_at ? `–${shortDate(h.released_at)}` : ` ${t("dev.open")}`}`).join(", ")}
        </p>
      )}
      <WarrantyClaims serialId={u.serial_id as string} companyId={user.companyId}
        sold={u.status === "SOLD"}
        mayOpen={can(user, "sales.return") || can(user, "inventory.manage")} />
      <FoundFaulty serialId={u.serial_id as string} companyId={user.companyId}
        mayReport={can(user, "inventory.manage")} />
    </>
  );
}

/** The phone's warranty claims (0221), and a way to open one while none is open. */
async function WarrantyClaims({ serialId, companyId, sold, mayOpen }: {
  serialId: string; companyId: string; sold: boolean; mayOpen: boolean;
}) {
  const t = await getTranslations("inventory");
  const claims = await sql`
    select id, claim_no, claimed_on, fault, status, outcome from warranty_claim
     where serial_id = ${serialId} and company_id = ${companyId} order by created_at desc`;
  const open = claims.some((c) => c.status === "OPEN");
  if (claims.length === 0 && !(sold && mayOpen)) return null;
  return (
    <p className="page-sub">
      {t("claims.title")}:{" "}
      {claims.map((c, i) => (
        <span key={c.id as string}>
          {i > 0 && ", "}
          <Link href={`/inventory/warranty/claims/${c.id}`}>{c.claim_no}</Link>{" "}
          {shortDate(c.claimed_on as string)} — {c.fault} ({c.status === "OPEN" ? t("claims.stOpen") : t(`claims.out.${c.outcome}`)})
        </span>
      ))}
      {claims.length === 0 && t("claims.noneForPhone")}
      {sold && mayOpen && !open && <> · <Link href={`/inventory/warranty/claims/new?serial=${serialId}`}>{t("claims.new")}</Link></>}
    </p>
  );
}

/**
 * Found faulty after its receipt (0224): what was found, or — for a phone
 * still on the shelf — a way to report it against the receipt it came in on.
 */
async function FoundFaulty({ serialId, companyId, mayReport }: { serialId: string; companyId: string; mayReport: boolean }) {
  const t = await getTranslations("inventory");
  const [f] = await sql`
    select fr.reason, fr.outcome, fr.created_at, d.id as gr_id, d.doc_no
      from fault_report fr join document_line dl on dl.id = fr.receipt_line_id join document d on d.id = dl.document_id
     where fr.serial_id = ${serialId} and fr.company_id = ${companyId}`;
  if (f) {
    return (
      <p className="page-sub">
        {t("fault.found", { d: shortDate(f.created_at as string), reason: f.reason as string })}{" "}
        <Link href={`/documents/${f.gr_id}`}>{f.doc_no as string}</Link>{" "}
        ({f.outcome === "REPLACE" ? t("fault.replace") : t("fault.credit")})
      </p>
    );
  }
  if (!mayReport) return null;
  const [r] = await sql`
    select d.id, d.doc_no from stock_serial_event e
      join stock_lot lot on lot.id = e.lot_id
      join stock_movement sm on sm.id = lot.stock_movement_id
      join document_line dl on dl.id = sm.document_line_id and dl.reject_reason is null
      join document d on d.id = dl.document_id and d.doc_type = 'GOODS_RECEIPT' and d.status = 'POSTED'
      join v_stock_serial v on v.serial_id = e.serial_id and v.status = 'IN_STOCK'
      join location l on l.id = v.location_id and not l.is_quarantine
     where e.serial_id = ${serialId} and e.event = 'RECEIVED' and e.company_id = ${companyId}
     limit 1`;
  if (!r) return null;
  const [s] = await sql`select serial_no from stock_serial where id = ${serialId}`;
  return (
    <p className="page-sub">
      {t("fault.ask")}{" "}
      <Link href={`/purchases/receive/${r.id}/faulty?serial=${encodeURIComponent(s.serial_no as string)}`}>
        {t("fault.report", { doc: r.doc_no as string })}
      </Link>
    </p>
  );
}
