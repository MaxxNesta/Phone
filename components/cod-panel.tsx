"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ConfirmDelete } from "./confirm-delete";
import { useNotice } from "@/components/toast";
import {
  depositAction, dispatchCodAction, handoverAction, lostInTransitAction, notHomeAction, receiveReturnAction, refusedAction,
} from "@/lib/cod-actions";
import type { CodSheet, Parcel } from "@/lib/cod";
import { collectText } from "@/lib/cod-collect";
import { RowMenu } from "./row-menu";

type Opt = { id: string; name: string };
type Account = { id: string; label: string };
type Act = (prev: { error?: string; ok?: string } | null, fd: FormData) => Promise<{ error?: string; ok?: string } | null>;

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const TONE: Record<Parcel["state"], string> = { OUT: "info", NOT_HOME: "warn", REFUSED: "warn", RETURNED: "", HANDED_OVER: "ok", LOST: "bad" };

/** One dialog bound to one server action; reopens fresh after it succeeds. */
function Step({ action, children, ...rest }: { action: Act; children: React.ReactNode } & Omit<Parameters<typeof ConfirmDelete>[0], "action" | "pending" | "error" | "children">) {
  const t = useTranslations("codPanel");
  const router = useRouter();
  const [state, run, pending] = useActionState(action, null);
  const [round, setRound] = useState(0);
  useNotice(state, { errors: false });
  useEffect(() => { if (state?.ok) { setRound((r) => r + 1); router.refresh(); } }, [state, router]);
  const [key] = useState(() => crypto.randomUUID());
  return (
    <ConfirmDelete key={round} action={run} pending={pending} error={state?.error ?? null} failTitle={t("notDone")} confirmClassName="" {...rest}>
      <input type="hidden" name="idempotency_key" value={`${key}-${round}`} />
      <div className="cod-collect">{children}</div>
    </ConfirmDelete>
  );
}

function DateField({ today }: { today: string }) {
  const t = useTranslations("codPanel");
  return (
    <div className="field">
      <label>{t("date")}</label>
      <input name="doc_date" type="date" defaultValue={today} max={today} required />
    </div>
  );
}

/**
 * How the customer paid. To whoever carried it (cash, or the driver's own
 * wallet or QR: the driver holds it either way and hands it in), or straight
 * into the company's own bank, wallet or MMQR, seen to have arrived.
 */
function PayFields({ parcel, amount, accounts, deposit }: { parcel: Parcel; amount: number; accounts: Account[]; deposit?: boolean }) {
  const t = useTranslations("codPanel");
  const carrier = parcel.collector?.kind === "COURIER" ? "COURIER" : "DRIVER";
  const [to, setTo] = useState<"DRIVER" | "COURIER" | "ACCOUNT">(carrier);
  return (
    <>
      <div className="field">
        <label>{t("paidTo")}</label>
        <select name="pay_to" value={to} onChange={(e) => setTo(e.target.value as typeof to)}>
          <option value={carrier}>{parcel.collector
            ? t("collectorCash", { name: parcel.collector.name, role: carrier === "COURIER" ? t("courier") : t("driver") })
            : t("cash")}</option>
          {accounts.length > 0 && <option value="ACCOUNT">{t("ownAccount")}</option>}
        </select>
      </div>
      <div className="field">
        <label>{deposit ? t("amountPaid") : t("amountCollected")}</label>
        <input name="amount" type="number" min="0" step="any" defaultValue={deposit ? undefined : amount} required />
      </div>
      {to !== "ACCOUNT" && (
        <div className="field cod-wide">
          <label>{t("txnId")}</label>
          <input name="reference" maxLength={80} autoComplete="off" placeholder={t("ifWallet")} />
        </div>
      )}
      {to === "ACCOUNT" && (
        <>
          <div className="field">
            <label>{t("into")}</label>
            <select name="account_id" required>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
          </div>
          <div className="field cod-wide">
            <label>{t("txnId")}</label>
            <input name="reference" maxLength={80} autoComplete="off" />
          </div>
          {/* Required: a transfer not yet seen in the account is not payment, so the goods cannot be released. */}
          <label className="check cod-wide"><input type="checkbox" name="verified" required /> {t("moneyInAccount")}</label>
        </>
      )}
    </>
  );
}

/** Back to the shop, refused or nobody home: the same IMEIs scanned, anything else counted. */
function ReceiveBack({ p, today, primary }: { p: Parcel; today: string; primary?: boolean }) {
  const t = useTranslations("codPanel");
  const imeis = p.lines.flatMap((l) => l.serials);
  const counted = p.lines.filter((l) => l.serials.length === 0);
  return (
    <Step action={receiveReturnAction} className={primary ? "btn primary" : ""}
      label={primary ? t("receiveReturned") : t("backToShop")} pendingLabel={t("posting")}
      title={t("receiveBackTitle", { no: p.no })}
      detail={t("receiveBackDetail")}
      confirmLabel={t("backInStock")}>
      <input type="hidden" name="parcel_id" value={p.id} />
      <DateField today={today} />
      {imeis.length > 0 && (
        <div className="field cod-wide">
          <label>{t("scanImeis")}</label>
          <textarea name="scanned" rows={3} required placeholder={t("scanEach")} />
          <span className="hint">{t("expected", { list: imeis.join(", ") })}</span>
        </div>
      )}
      {counted.map((l) => (
        <div key={l.lineId} className="field">
          <label>{t("wentOut", { item: l.item, n: String(l.qty) })}</label>
          <input name={`count_${l.lineId}`} type="number" min="0" step="1" required placeholder={t("countBack")} />
        </div>
      ))}
    </Step>
  );
}

/** Paid at the door: this parcel, its IMEIs, and the cash it takes now (deposit and charge already counted). */
function Handover({ p, today, accounts, primary }: { p: Parcel; today: string; accounts: Account[]; primary?: boolean }) {
  const t = useTranslations("codPanel");
  return (
    <Step action={handoverAction} className={primary ? "btn primary" : "btn tiny"}
      label={primary ? t("confirmHandover") : t("handOver")} pendingLabel={t("posting")}
      title={t("handOverTitle", { no: p.no })}
      detail={`${p.lines.map((l) => `${l.item} (${l.serials.length ? l.serials.join(", ") : l.counted})`).join("; ")}. `
        + `${t("toCollect", { amount: fmt(p.collectNow) })}${p.deposit > 0 ? t("afterDeposit", { amount: fmt(Math.min(p.deposit, p.goods + p.extras)) }) : ""}. `
        + t("releasedOnlyPaid")}
      confirmLabel={t("paidHandOver")}>
      <input type="hidden" name="parcel_id" value={p.id} />
      <DateField today={today} />
      <PayFields parcel={p} amount={p.collectNow} accounts={accounts} />
    </Step>
  );
}

/** Never arrived, not coming back: written off at cost, borne by the shop or by whoever carried it. */
function LostInTransit({ p, today }: { p: Parcel; today: string }) {
  const t = useTranslations("codPanel");
  return (
    <Step action={lostInTransitAction} className="" label={t("lostInTransit")} pendingLabel={t("posting")}
      title={t("lostTitle", { no: p.no })}
      detail={`${p.lines.map((l) => (l.serials.length ? `IMEI ${l.serials.join(", ")}` : `${l.item} × ${l.counted}`)).join("; ")} `
        + t("lostDetail")}
      confirmLabel={t("writeOff")}>
      <input type="hidden" name="parcel_id" value={p.id} />
      <DateField today={today} />
      <div className="field">
        <label>{t("whoBears")}</label>
        <select name="bearer" defaultValue="SHOP">
          <option value="SHOP">{t("theShop")}</option>
          {p.collector && <option value="CARRIER">{t("carrierPays", { name: p.collector.name })}</option>}
        </select>
      </div>
      <div className="field cod-wide"><label>{t("whatHappened")}</label><input name="reason" required placeholder={t("lostPlaceholder")} /></div>
    </Step>
  );
}

/**
 * The next step of a cash-on-delivery sale, beside the document's number where
 * Receive payment is on other invoices: hand over and collect, dispatch,
 * receive back, or take the money from whoever carried it.
 */
export function CodNextStep({ invoiceId, invoiceNo, sheet, drivers, couriers, accounts, today, canPost, defaultCollector }: {
  invoiceId: string; invoiceNo: string; sheet: CodSheet; drivers: Opt[]; couriers: Opt[]; accounts: Account[];
  today: string; canPost: boolean; defaultCollector: string;
}) {
  const t = useTranslations("codPanel");
  const open = sheet.parcels.filter((p) => p.state === "OUT" || p.state === "NOT_HOME");
  const returning = sheet.parcels.filter((p) => p.state === "REFUSED");
  const left = sheet.toDispatch.filter((l) => l.qty > 0);
  const [dispatchLines, setDispatchLines] = useState(() =>
    Object.fromEntries(left.map((l) => [l.lineId, { qty: l.qty, serials: "" }])));
  const linesJson = useMemo(() => JSON.stringify(left.map((l) => ({
    lineId: l.lineId, qty: Number(dispatchLines[l.lineId]?.qty ?? 0),
    serials: (dispatchLines[l.lineId]?.serials ?? "").split(/[\s,]+/).filter(Boolean),
  })).filter((l) => l.qty > 0)), [left, dispatchLines]);

  const first = open[0];

  /* One primary action: whatever moves this sale forward next. */
  let primary: React.ReactNode = null;
  if (canPost && returning[0]) {
    primary = <ReceiveBack p={returning[0]} today={today} primary />;
  } else if (canPost && first && open.length === 1) {
    // One parcel out: its handover is the next step. With several, each row has its own.
    primary = <Handover p={first} today={today} accounts={accounts} primary />;
  } else if (canPost && left.length > 0) {
    primary = (
      <Step action={dispatchCodAction} className="btn primary" label={t("dispatch")} pendingLabel={t("posting")}
        title={t("dispatchTitle", { no: invoiceNo })} detail={t("dispatchDetail")}
        confirmLabel={t("dispatch")}>
        <input type="hidden" name="invoice_id" value={invoiceId} />
        <input type="hidden" name="lines" value={linesJson} />
        <div className="field">
          <label>{t("deliveredBy")}</label>
          <select name="collector" defaultValue={defaultCollector} required>
            <option value="" disabled>{t("choose")}</option>
            {drivers.length > 0 && <optgroup label={t("ourDrivers")}>{drivers.map((d) => <option key={d.id} value={`D:${d.id}`}>{d.name}</option>)}</optgroup>}
            {couriers.length > 0 && <optgroup label={t("courierCompanies")}>{couriers.map((c) => <option key={c.id} value={`C:${c.id}`}>{c.name}</option>)}</optgroup>}
          </select>
        </div>
        <DateField today={today} />
        {left.map((l) => (
          <div key={l.lineId} className="field cod-wide">
            <label>{t("toGo", { item: l.item, n: String(l.qty) })}</label>
            <div className="cod-line">
              <input type="number" min="0" max={l.qty} step="1" value={dispatchLines[l.lineId]?.qty ?? 0} aria-label={t("quantity")}
                onChange={(e) => setDispatchLines((m) => ({ ...m, [l.lineId]: { ...m[l.lineId], qty: Number(e.target.value) } }))} />
              {l.serial && (
                <textarea rows={2} placeholder={t("scanGoingOut")} value={dispatchLines[l.lineId]?.serials ?? ""}
                  onChange={(e) => setDispatchLines((m) => ({ ...m, [l.lineId]: { ...m[l.lineId], serials: e.target.value } }))} />
              )}
            </div>
          </div>
        ))}
      </Step>
    );
  } else if (open.length === 0 && sheet.driverHolds[0]) {
    primary = <Link href={`/receivables/drivers?driver=${sheet.driverHolds[0].driverId}`} className="btn primary">{t("receiveFromDriver")}</Link>;
  } else if (open.length === 0 && sheet.courierHolds[0]) {
    primary = <Link href={`/receivables/couriers/pay?courier=${sheet.courierHolds[0].courierId}`} className="btn primary">{t("courierPayIn")}</Link>;
  }
  return primary;
}

export function CodPanel({ sheet, accounts, today, canPost, canAdjust = false }: {
  sheet: CodSheet; accounts: Account[]; today: string; canPost: boolean; canAdjust?: boolean;
}) {
  const t = useTranslations("codPanel");
  const open = sheet.parcels.filter((p) => p.state === "OUT" || p.state === "NOT_HOME");
  const returning = sheet.parcels.filter((p) => p.state === "REFUSED");
  const handed = sheet.parcels.filter((p) => p.state === "HANDED_OVER");
  const total = sheet.toDispatch.reduce((t, l) => t + l.qty, 0) + sheet.parcels.filter((p) => p.state !== "RETURNED")
    .reduce((t, p) => t + p.lines.reduce((s, l) => s + l.qty, 0), 0);
  const handedQty = handed.reduce((t, p) => t + p.lines.reduce((s, l) => s + l.qty, 0), 0);
  const outQty = [...open, ...returning].reduce((t, p) => t + p.lines.reduce((s, l) => s + l.qty, 0), 0);

  const backQty = returning.reduce((t, p) => t + p.lines.reduce((s, l) => s + l.qty, 0), 0);
  const delivery = handedQty > 0 && handedQty === total ? t("delivered")
    : backQty > 0 ? t("refusedReturning", { n: String(backQty) })
    : outQty > 0 ? `${t("outOf", { n: String(outQty), total: String(total) })}${open[0]?.collector ? t("withName", { name: open[0].collector.name }) : ""}`
    : handedQty > 0 ? t("deliveredOf", { n: String(handedQty), total: String(total) })
    : t("waitingDispatch");
  const payment = sheet.owed > 0.005 ? t("owes", { amount: fmt(sheet.owed) })
    : sheet.billed > 0 ? t("customerPaid", { amount: fmt(sheet.paid) })
    : sheet.deposits > 0.005 ? t("depositPaid", { amount: fmt(sheet.deposits) })
    : t("nothingOwed");
  const settle = [
    ...sheet.driverHolds.map((d) => t("driverHolds", { name: d.name, amount: fmt(d.amount) })),
    ...sheet.courierHolds.map((c) => t("courierHolds", { name: c.name, amount: fmt(c.amount) })),
    ...(sheet.direct > 0 ? [t("direct", { amount: fmt(sheet.direct) })] : []),
  ];

  const oneProduct = new Set([...sheet.parcels.flatMap((p) => p.lines.map((l) => l.itemId)), ...sheet.toDispatch.map((l) => l.itemId)]).size <= 1;

  return (
    <section className="dl-sec cod-sec" aria-label={t("title")}>
      <div className="dl-sec-head">
        <h2>{t("title")}</h2>
      </div>
      {/* Three facts, side by side, ruled like the details above: no boxes. */}
      <dl className="cod-facts">
        <div><dt>{t("factDelivery")}</dt><dd>{delivery}</dd></div>
        <div><dt>{t("factPayment")}</dt><dd>{payment}
          {sheet.deposits > 0.005 && sheet.billed > 0 && <span className="cod-sub">{t("depositWaiting", { amount: fmt(sheet.deposits) })}</span>}</dd></div>
        <div><dt>{t("factSettlement")}</dt><dd>{settle.length ? settle.join(" · ") : sheet.billed > 0 ? t("settled") : t("nothingCollected")}</dd></div>
      </dl>
      {sheet.parcels.length > 0 && (
        <div className="dl-tablewrap">
          <table className="dl-table cod-parcels">
            <thead><tr><th>{t("colParcel")}</th><th>{t("colInParcel")}</th><th>{t("colWith")}</th><th>{t("colStatus")}</th><th className="r">{t("colToCollect")}</th><th /></tr></thead>
            <tbody>
              {sheet.parcels.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/documents/${p.id}`} className="m dl-link">{p.no}</Link>
                    <span className="cod-sub">{p.date} · <Link href={`/sales/deliver/slip/${p.id}`} className="dl-link">{t("slip")}</Link></span></td>
                  {/* The Items section names the product; a parcel says which units it holds.
                      The product is named here only when the invoice has more than one. */}
                  <td>{p.lines.map((l) => (
                    <div key={l.lineId}>
                      {oneProduct ? null : <span className="cod-sub cod-item">{l.item}</span>}
                      {l.serials.length ? `IMEI ${l.serials.join(", ")}` : l.counted}
                    </div>))}</td>
                  <td>{p.collector?.name ?? "—"}</td>
                  <td>
                    <span className={`dl-pill ${TONE[p.state] || "neutral"}`}>{t(`state.${p.state}`)}</span>
                    {p.lastReason && <span className="cod-sub">{p.lastReason}{p.retryOn ? t("retryOn", { date: String(p.retryOn) }) : ""}</span>}
                    {p.closedBy && <span className="cod-sub"><Link href={`/documents/${p.closedBy}`} className="dl-link">{p.closedByNo}</Link></span>}
                  </td>
                  <td className="r cod-collect-cell">{p.state === "OUT" || p.state === "NOT_HOME" ? (() => {
                    // "705,000 MMK" on top; "1,000,000 MMK if ST… goes first" beneath, smaller.
                    const [main, alt] = collectText(p).replace(/^Collect /, "").split(" (");
                    return <>{main}{alt && <span className="cod-sub">{alt.replace(/\)$/, "")}</span>}</>;
                  })() : "—"}</td>
                  <td className="tight">
                    {canPost && (p.state === "OUT" || p.state === "NOT_HOME") && (
                      <span className="cod-row-actions">
                        {open.length > 1 && <Handover p={p} today={today} accounts={accounts} />}
                        <RowMenu label={t("moreFor", { no: p.no })}>
                        <Step action={depositAction} className="" label={t("partialPayment")} pendingLabel={t("posting")}
                          title={t("partialTitle", { no: p.no })} detail={t("partialDetail")}
                          confirmLabel={t("keepDeposit")}>
                          <input type="hidden" name="parcel_id" value={p.id} />
                          <DateField today={today} />
                          <PayFields parcel={p} amount={0} accounts={accounts} deposit />
                        </Step>
                        <Step action={notHomeAction} className="" label={t("notHome")} pendingLabel={t("saving")}
                          title={t("notHomeTitle", { no: p.no })} detail={t("notHomeDetail", { name: p.collector?.name ?? t("theCarrier") })}
                          confirmLabel={t("keepRetry")}>
                          <input type="hidden" name="parcel_id" value={p.id} />
                          <div className="field"><label>{t("whatHappened")}</label><input name="reason" required placeholder={t("notHomePlaceholder")} /></div>
                          <div className="field"><label>{t("retryOnLabel")}</label><input name="retry_on" type="date" min={today} /></div>
                        </Step>
                        {p.state === "NOT_HOME" && <ReceiveBack p={p} today={today} />}
                        <Step action={refusedAction} className="" label={t("refused")} pendingLabel={t("saving")}
                          title={t("refusedTitle", { no: p.no })} detail={t("refusedDetail")}
                          confirmLabel={t("returnToShop")}>
                          <input type="hidden" name="parcel_id" value={p.id} />
                          <div className="field cod-wide"><label>{t("why")}</label><input name="reason" required placeholder={t("refusedPlaceholder")} /></div>
                        </Step>
                        {canAdjust && <LostInTransit p={p} today={today} />}
                        </RowMenu>
                      </span>
                    )}
                    {/* Coming back and never arrived: the one thing left to say about it. */}
                    {canAdjust && p.state === "REFUSED" && (
                      <RowMenu label={t("moreFor", { no: p.no })}><LostInTransit p={p} today={today} /></RowMenu>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
