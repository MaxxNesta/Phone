import Link from "next/link";
import { Package, Wallet, Link2, TriangleAlert } from "lucide-react";
import { money, qty, shortDate } from "@/lib/db";
import { Avatar } from "./document-rail";
import { getTranslations } from "next-intl/server";

/**
 * The two halves of a purchase invoice, side by side.
 *
 * They are separate because they run separately: goods can be outstanding
 * while the money is settled, and the money can be outstanding while every
 * box has arrived. One combined "status" hides whichever of the two is the
 * problem, and an invoice paid in full will sit looking finished with sixty
 * boxes that never turned up.
 *
 * Each half carries what is still owed, when it was owed by, who owns
 * chasing it, and the action that resolves it. A half that is settled says
 * so quietly and offers nothing — there is nothing to do.
 */

type Half = {
  outstanding: number;
  overdue: boolean;
  responsible?: string | null;
  initials?: string | null;
  task?: string | null;
};

export async function InvoiceProgress({
  goods, payment, unit, receiveHref, payHref, linkReceiptHref, sales = false, handedOver = false,
}: {
  /** A counter sale: the invoice handed the goods over, so only payment is left to follow. */
  handedOver?: boolean;
  goods: Half & {
    expectedDate: string | null; expectedFrom: string | null;
    billed?: number; arrived?: number; unmatched?: boolean;
  };
  payment: Half & { dueDate: string | null };
  unit: string | null;
  receiveHref: string;
  payHref: string;
  /** Where a receipt that already exists can be attached, when that is possible. */
  linkReceiptHref?: string | null;
  /** The same two halves read the other way: goods going out, money coming in. */
  sales?: boolean;
}) {
  const settled = (handedOver || goods.outstanding <= 0) && payment.outstanding <= 0;
  if (settled) return null;
  const t = await getTranslations("invoiceProgress");

  return (
    <div className="halves">
      {!handedOver && (
      <Half
        icon={Package}
        title={t("goodsTitle")}
        state={goods}
        amount={goods.outstanding > 0
          ? t("qtyOutstanding", { qty: `${qty(String(goods.outstanding))}${unit ? ` ${unit}` : ""}` })
          : sales ? t("allDelivered") : t("allReceived")}
        rows={[
          {
            label: sales ? t("deliveredAgainst") : t("receivedAgainst"),
            value: goods.unmatched
              ? (sales ? t("noneDelivery") : t("noneReceipt"))
              : t("xOfY", { a: qty(String(goods.arrived ?? 0)), b: qty(String(goods.billed ?? 0)) }),
          },
          goods.expectedDate
            ? { label: sales ? t("promisedBy") : t("expectedDelivery"),
                value: shortDate(goods.expectedDate), strong: goods.overdue }
            : { label: sales ? t("promisedBy") : t("expectedDelivery"),
                value: goods.expectedFrom ? t("notSetOn", { doc: goods.expectedFrom }) : t("notOrdered") },
        ]}
        actions={goods.outstanding > 0 ? (
          <>
            <Link href={receiveHref} className="btn">
              <Package size={14} aria-hidden="true" /> {sales ? t("deliverGoods") : t("receiveGoods")}
            </Link>
            {linkReceiptHref && (
              <Link href={linkReceiptHref} className="btn ghost">
                {/* A sales invoice is answered by a delivery, not a receipt.
                    Every other label on this half already reads the side from
                    `sales`; this one did not. */}
                <Link2 size={14} aria-hidden="true" /> {sales ? t("linkDelivery") : t("linkReceipt")}
              </Link>
            )}
          </>
        ) : null}
      />
      )}

      <Half
        icon={Wallet}
        title={t("payment")}
        state={payment}
        amount={payment.outstanding > 0
          ? t("amountOutstanding", { amount: money(payment.outstanding) })
          : sales ? t("collectedFull") : t("paidFull")}
        rows={[
          payment.dueDate
            ? { label: t("dueDate"), value: shortDate(payment.dueDate), strong: payment.overdue }
            : { label: t("dueDate"), value: t("onReceipt") },
        ]}
        actions={payment.outstanding > 0 ? (
          <Link href={payHref} className="btn primary">
            <Wallet size={14} aria-hidden="true" /> {sales ? t("recordReceipt") : t("recordPayment")}
          </Link>
        ) : null}
      />
    </div>
  );
}

async function Half({
  icon: Icon, title, state, amount, rows, actions,
}: {
  icon: typeof Package;
  title: string;
  state: Half;
  amount: string;
  rows: { label: string; value: string; strong?: boolean }[];
  actions: React.ReactNode;
}) {
  const t = await getTranslations("invoiceProgress");
  const done = state.outstanding <= 0;
  return (
    <section className={`half ${done ? "done" : state.overdue ? "late" : ""}`}>
      <span className="half-icon"><Icon size={16} aria-hidden="true" /></span>
      <div className="half-main">
        <div className="half-head">
          <h2>{title}</h2>
          {state.overdue && (
            <span className="pill overdue">
              <TriangleAlert size={11} aria-hidden="true" /> {t("overdue")}
            </span>
          )}
          {done && <span className="pill ok">{t("settled")}</span>}
        </div>
        <p className="half-amount">{amount}</p>
        <dl className="half-meta">
          {rows.map((r) => (
            <div key={r.label}>
              <dt>{r.label}</dt>
              <dd style={r.strong ? { color: "var(--bad)", fontWeight: 600 } : undefined}>
                {r.value}
              </dd>
            </div>
          ))}
          {state.task && (
            <div>
              <dt>{state.task}</dt>
              {/* A dash, not a name. Nobody owns this yet because nobody can:
                  there are no accounts to own it with. */}
              <dd className="railwho">
                {state.responsible
                  ? <><Avatar initials={state.initials ?? null} /> {state.responsible}</>
                  : <span style={{ color: "var(--ghost)" }}>—</span>}
              </dd>
            </div>
          )}
        </dl>
      </div>
      {actions && <div className="actions half-actions">{actions}</div>}
    </section>
  );
}
