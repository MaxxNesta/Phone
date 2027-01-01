import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { money, shortDate } from "@/lib/format";
import {
  isSheet, maskImei, type Paper, type ReceiptConfig, type ReceiptData, type ReceiptIdentity,
} from "@/lib/receipt-config";

/**
 * The receipt: what the till previews, the receipt page prints, and the
 * template editor shows. One component, so what is previewed is what prints.
 * No hooks and no server imports, so the browser and the server both draw it.
 *
 * Every text a template supplies is plain text (React escapes it). The receipt
 * number, date, the items, the grand total, any tax charged and VOIDED always
 * print, whatever the template says.
 */
/** As large as fits corner to corner: shorter words print bigger, long names never clip. */
const wmSize = (s: string) => `min(16cqw, ${(125 / Math.max(1, s.length)).toFixed(2)}cqw)`;

/** The one colour of an invoice at purchase price, whatever colour the shop prints its own in. */
const AT_COST = "#1b6e45";

export function ReceiptSlip({ data: r, config: c, identity: id, paper, logoUrl, sample }: {
  data: ReceiptData; config: ReceiptConfig; identity: ReceiptIdentity; paper: Paper;
  logoUrl?: string | null; sample?: boolean;
}) {
  const tr = useTranslations("receiptSlip");
  const tg = useTranslations("giftBaskets");
  const imei = (s: string) => (c.product.imeiMode === "masked" ? maskImei(s) : s);
  const name = c.identity.displayName || id.companyName;
  const cls = [
    "rc", isSheet(paper) ? `rc-a4 rc-sheet-${paper}` : `rc-thermal rc-${paper}`, `rc-fs-${c.style.fontSize}`,
    `rc-align-${c.style.headerAlign}`, `rc-line-${c.style.lineStyle}`, `rc-${c.style.density}`,
  ].join(" ");
  const style = isSheet(paper) ? undefined : ({ "--rc-width": `${c.general.printableWidthMm}mm` } as React.CSSProperties);
  const showTax = r.tax !== 0 || c.transaction.showTaxWhenZero;
  const when = `${shortDate(r.date)}${r.time ? ` ${r.time}` : ""}`;
  const t = c.transaction, p = c.product;
  // Faint, behind everything, never in the way of the figures.
  const w = c.watermark;
  // Words left blank print the shop's own name.
  const watermark = w.kind === "text" ? (
    <div className="rc-wm" aria-hidden="true"><span style={{ color: r.atCost ? AT_COST : w.color, opacity: w.opacity / 100, fontSize: wmSize(w.text || name) }}>{w.text || name}</span></div>
  ) : w.kind === "image" && w.image ? (
    <div className="rc-wm" aria-hidden="true"><img src={w.image} alt="" style={{ opacity: w.opacity / 100 }} /></div>
  ) : null;

  const header = (
    <header className="rc-head">
      {c.identity.showLogo && id.hasLogo && logoUrl && <img className="rc-logo" src={logoUrl} alt="" />}
      <div className="rc-name">{name}</div>
      {c.identity.showBranchName && id.branchName && <div>{id.branchName}</div>}
      {c.identity.showAddress && id.address && <div className="rc-pre">{id.address}</div>}
      {c.identity.showPhone && id.phone && <div>{tr("tel", { phone: id.phone })}</div>}
      {c.identity.extraContact && <div className="rc-pre">{c.identity.extraContact}</div>}
      {c.custom.headerText && <div className="rc-pre rc-note">{c.custom.headerText}</div>}
    </header>
  );

  const meta: Array<[string, string]> = [
    [tr("receipt"), `${r.docNo}${r.version > 1 ? ` v${r.version}` : ""}`],
    [tr("date"), when],
    ...(t.showCashier && r.cashier ? [[tr("cashier"), r.cashier] as [string, string]] : []),
    ...(t.showSalesman && r.salesman ? [[tr("soldBy"), r.salesman] as [string, string]] : []),
    ...(t.showCustomer && r.customer ? [[tr("customer"), r.customer] as [string, string]] : []),
    ...(t.showPaymentMethod ? [[tr("payment"), r.paymentMethod] as [string, string]] : []),
  ];

  const lineDetails = (l: ReceiptData["lines"][number]) => (
    <>
      {p.showVariant && l.variant && <div className="rc-sub">{l.variant}</div>}
      {p.showImei && l.imeis.map((s) => <div key={s} className="rc-sub rc-imei">IMEI {imei(s)}</div>)}
      {l.inside && <div className="rc-sub">{tg("contents", { what: l.inside })}</div>}
      {c.warranty.show && l.warrantyMonths ? (
        <div className="rc-sub">
          {c.warranty.showPeriod && <>{tr("warrantyMonths", { n: l.warrantyMonths })}</>}
          {c.warranty.showDates && l.warrantyEnd && <>{c.warranty.showPeriod ? " · " : tr("warranty")}{shortDate(r.date)} – {shortDate(l.warrantyEnd)}</>}
        </div>
      ) : null}
      {p.showDiscount && l.discountPct > 0 && !l.freeReason && <div className="rc-sub">{tr("discountPct", { pct: l.discountPct })}</div>}
      {p.showDiscount && l.perks && !l.freeReason && <div className="rc-sub">{l.perks}</div>}
      {l.freeReason && <div className="rc-sub">{tr("freeReason", { reason: l.freeReason })}</div>}
    </>
  );
  const qty = (l: ReceiptData["lines"][number]) => (l.unit ? `${l.qty} ${l.unit}` : l.qty);
  const itemName = (l: ReceiptData["lines"][number]) => (p.showVariant && l.variant ? l.productName : l.itemName);

  const totals = (
    <dl className="rc-totals">
      {t.showSubtotal && <><dt>{tr("subtotal")}</dt><dd>{money(r.subtotal)}</dd></>}
      {t.showDiscounts && r.discount > 0.005 && <><dt>{tr("discount")}</dt><dd>-{money(r.discount)}</dd></>}
      {t.showDiscounts && (r.voucher ?? 0) > 0.005 && <><dt>{tr("voucher")}</dt><dd>-{money(r.voucher ?? 0)}</dd></>}
      {r.freeCount > 0 && (
        <><dt>{tr("freeItems", { n: r.freeCount })}</dt><dd>{r.freeValue > 0 ? tr("notChargedAmt", { amount: money(r.freeValue) }) : tr("notCharged")}</dd></>
      )}
      {showTax && <><dt>{tr("tax")}</dt><dd>{money(r.tax)}</dd></>}
      <dt className="rc-grand">{tr("total")}</dt><dd className="rc-grand">{money(r.total)}</dd>
      {t.showPaymentBreakdown && r.paid.map((x, i) => (
        <Fragment key={i}><dt>{tr("paid", { name: x.name })}</dt><dd>{money(x.amount)}</dd></Fragment>
      ))}
      {r.onAccount > 0.005 && <><dt>{tr("onAccount")}</dt><dd>{money(r.onAccount)}</dd></>}
    </dl>
  );

  const footer = (
    <footer className="rc-foot">
      {c.warranty.show && c.warranty.policyText && <div className="rc-pre rc-policy">{c.warranty.policyText}</div>}
      {c.custom.returnPolicy && <div className="rc-pre rc-policy">{c.custom.returnPolicy}</div>}
      {c.custom.thankYou && <div className="rc-pre rc-thanks">{c.custom.thankYou}</div>}
      {c.custom.footerText && <div className="rc-pre">{c.custom.footerText}</div>}
    </footer>
  );

  if (isSheet(paper) && c.style.layout === "pad") {
    const L = c.pad.labels, pd = c.pad;
    const paidSum = r.paid.reduce((s, x) => s + x.amount, 0);
    const cols = 2 + (p.showQuantity ? 1 : 0) + (p.showUnitPrice ? 1 : 0) + (p.showLineTotal ? 1 : 0);
    const fill = Math.max(0, pd.minRows - r.lines.length);
    const sumRow = (label: string, value: string, grand?: boolean) => (
      <tr className={grand ? "rc-pad-grand" : undefined}>
        <td colSpan={cols - 1} className="rc-pad-sumlabel">{label}</td><td className="rc-num">{value}</td>
      </tr>
    );
    const field = (label: string, value: string | null | undefined) => (
      <div className="rc-pad-field"><span className="rc-pad-label">{label}</span><span className="rc-pad-value">{value ?? ""}</span></div>
    );
    return (
      <div className={`${cls} rc-pad`} style={{ "--pad-accent": r.atCost ? AT_COST : pd.accent, "--pad-label": r.atCost ? AT_COST : pd.labelColor } as React.CSSProperties}>
        {watermark}
        {sample && <div className="rc-sample">{tr("sample")}</div>}
        {r.status === "REVERSED" && <div className="rc-void">{tr("voided")}</div>}
        {pd.banner
          ? <img className="rc-pad-banner" src={pd.banner} alt={name} />
          : <div className="rc-pad-head">{header}</div>}
        <div className="rc-pad-title"><span>{L.title}</span></div>
        <div className="rc-pad-fields">
          {field(L.no, `${r.docNo}${r.version > 1 ? ` v${r.version}` : ""}`)}
          {field(L.date, when)}
          {field(L.name, t.showCustomer ? r.customer : "")}
          {pd.showCustomerPhone && field(L.phone, r.customerPhone)}
          {pd.showCustomerAddress && <div className="rc-pad-wide">{field(L.address, r.customerAddress)}</div>}
        </div>
        <table className="rc-pad-table">
          <thead>
            <tr>
              <th className="rc-pad-no">{L.colNo}</th><th>{L.colItem}</th>
              {p.showQuantity && <th className="rc-num">{L.colQty}</th>}
              {p.showUnitPrice && <th className="rc-num">{L.colPrice}</th>}
              {p.showLineTotal && <th className="rc-num">{L.colAmount}</th>}
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => (
              <tr key={l.lineNo}>
                <td className="rc-pad-no">{i + 1}</td>
                <td><div className="rc-item">{itemName(l)}</div>{lineDetails(l)}</td>
                {p.showQuantity && <td className="rc-num">{qty(l)}</td>}
                {p.showUnitPrice && <td className="rc-num">{l.freeReason ? "—" : money(l.unitPrice)}</td>}
                {p.showLineTotal && <td className="rc-num">{l.freeReason ? tr("free") : money(l.amount)}</td>}
              </tr>
            ))}
            {Array.from({ length: fill }, (_, i) => (
              <tr key={`f${i}`} className="rc-pad-blank"><td className="rc-pad-no">&nbsp;</td><td />{Array.from({ length: cols - 2 }, (_, j) => <td key={j} />)}</tr>
            ))}
          </tbody>
          <tfoot>
            {t.showDiscounts && (r.voucher ?? 0) > 0.005 && sumRow(tr("voucher"), `-${money(r.voucher ?? 0)}`)}
            {r.tax !== 0 && sumRow(tr("tax"), money(r.tax))}
            {sumRow(L.total, money(r.total), true)}
            {sumRow(L.paid, money(paidSum))}
            {sumRow(L.balance, money(r.onAccount))}
          </tfoot>
        </table>
        {footer}
        {pd.showSignature && <div className="rc-pad-sign"><span>{L.signature}</span></div>}
      </div>
    );
  }

  if (isSheet(paper)) {
    return (
      <div className={cls}>
        {watermark}
        {sample && <div className="rc-sample">{tr("sample")}</div>}
        {r.status === "REVERSED" && <div className="rc-void">{tr("voided")}</div>}
        <div className="rc-a4-top">
          {header}
          <div className="rc-a4-doc">
            <div className="rc-a4-title">{tr("receipt")}</div>
            <dl className="rc-meta">{meta.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
          </div>
        </div>
        <table className="rc-table">
          <thead>
            <tr>
              <th>#</th><th>{tr("colItem")}</th>
              {p.showQuantity && <th className="rc-num">{tr("colQty")}</th>}
              {p.showUnitPrice && <th className="rc-num">{tr("colUnitPrice")}</th>}
              {p.showLineTotal && <th className="rc-num">{tr("colAmount")}</th>}
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => (
              <tr key={l.lineNo}>
                <td>{i + 1}</td>
                <td><div className="rc-item">{itemName(l)}</div>{lineDetails(l)}</td>
                {p.showQuantity && <td className="rc-num">{qty(l)}</td>}
                {p.showUnitPrice && <td className="rc-num">{l.freeReason ? "—" : money(l.unitPrice)}</td>}
                {p.showLineTotal && <td className="rc-num">{l.freeReason ? tr("free") : money(l.amount)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="rc-a4-end">{totals}</div>
        {footer}
      </div>
    );
  }

  return (
    <div className={cls} style={style}>
      {sample && <div className="rc-sample">{tr("sample")}</div>}
      {header}
      <hr className="rc-rule" />
      {r.status === "REVERSED" && <div className="rc-void">{tr("voided")}</div>}
      <dl className="rc-meta">{meta.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
      <hr className="rc-rule" />
      <div className="rc-lines">
        {r.lines.map((l) => (
          <div key={l.lineNo} className="rc-line">
            <div className="rc-item">{itemName(l)}</div>
            {lineDetails(l)}
            <div className="rc-row">
              <span>
                {p.showQuantity && <>{qty(l)}{p.showUnitPrice && !l.freeReason ? ` × ${money(l.unitPrice)}` : ""}</>}
              </span>
              {p.showLineTotal && <span className="rc-amt">{l.freeReason ? tr("free") : money(l.amount)}</span>}
            </div>
          </div>
        ))}
      </div>
      <hr className="rc-rule" />
      {totals}
      <hr className="rc-rule" />
      {footer}
    </div>
  );
}
