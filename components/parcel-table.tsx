"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { BoardRow, Mark, Stage } from "@/lib/delivery-board";
import { shortDate } from "@/lib/format";
import { DataTable, type DataRow } from "./data-table";
import { PartnerCell } from "./balance-hero";
import { MarkChips, StageChips } from "./filter-chips";
import { RowMenu } from "./row-menu";
import { DateField, Step } from "./cod-step";
import { Handover, LostInTransit, NotHome, PartPayment, ReceiveBack, Refused } from "./cod-panel";
import { Received, SendDialog, type Carrier } from "./send-goods";
import { GoodsChips, plainName, Steps, tookWords } from "./delivery-ui";
import { confirmDeliveredAction, receiveFromDriverAction, sendAgainAction } from "@/lib/cod-actions";
import { MoneyInput } from "./money-input";

const STAGES: Stage[] = ["WAITING", "ROAD", "RETRY", "BACK", "DELIVERED"];
const MARKS: Mark[] = ["PART_SENT", "PART_PAID", "PAID_AHEAD", "WITH_DRIVER", "WITH_COURIER", "CREDIT", "CAME_BACK"];
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
type Account = { id: string; label: string };
/** What the row's buttons need: who can carry, where money can go, and what the reader may do. */
export type BoardTools = { drivers: Carrier[]; couriers: Carrier[]; banks: Account[]; tills: Account[]; today: string; currency: string; canPost: boolean; canAdjust: boolean; canWriteOff: boolean };

/**
 * Parcels in the Sales invoices table: where each is, what it collects and the
 * one thing to do next. The chips above it filter by where a parcel stands and
 * by what else is true of it (part sent, part paid, cash with the driver).
 */
export function ParcelTable({ rows, tools, title, sub, first, carrier }: {
  rows: BoardRow[]; tools: BoardTools; title: string; sub: string; first?: Stage | null; carrier?: string;
}) {
  const t = useTranslations("deliveryBoard");
  const [stage, setStage] = useState<Stage | "">(first ?? "");
  const [on, setOn] = useState<string[]>([]);
  const inStage = rows.filter((r) => !stage || r.stage === stage);
  const inMarks = (list: BoardRow[]) => list.filter((r) => on.every((m) => r.marks.includes(m as Mark)));
  const shown = inMarks(inStage), across = inMarks(rows);
  const carriers = [...new Set(rows.flatMap((r) => (r.carrier ? [r.carrier.name] : [])))].sort();

  const table: DataRow[] = useMemo(() => shown.map((r) => ({
    key: r.key,
    searchText: [r.customer, r.phone, r.no, r.invoiceNo, r.carrier?.name, ...r.goods.map((g) => g.item), ...r.imeis].filter(Boolean).join(" "),
    facet: { carrier: r.carrier?.name ?? "" },
    sort: { customer: r.customer, number: r.no ?? r.invoiceNo ?? "", where: `${STAGES.indexOf(r.stage)}${r.when?.iso ?? r.date}`, money: r.money.collect || r.money.taken },
    node: <ParcelRow r={r} t={t} tools={tools} />,
  })), [rows, stage, on, tools, t]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="pl-main bal2 dv-list" id="parcels">
      <div className="pl-head">
        <div><h2>{title}</h2><p>{sub}</p></div>
        <StageChips label={t("showing")} value={stage} onPick={(k) => setStage(k as Stage | "")} items={[{ key: "", label: t("all"), n: across.length },
          ...STAGES.filter((s) => s === stage || rows.some((r) => r.stage === s)).map((s) => ({ key: s, label: t(`stage.${s}`), n: across.filter((r) => r.stage === s).length }))]} />
      </div>
      <MarkChips label={t("alsoShow")} value={on} onChange={setOn}
        items={MARKS.filter((m) => on.includes(m) || inStage.some((r) => r.marks.includes(m))).map((m) => ({ key: m, label: t(`mark.${m}`), n: shown.filter((r) => r.marks.includes(m)).length }))} />
      <DataTable tableClassName="pl-table dv-table" rows={table} defaultPageSize={20} emptyLabel={t("none")} searchPlaceholder={t("search")} initialFilters={carrier ? { carrier } : undefined}
        filters={[{ key: "carrier", allLabel: t("anyCarrier"), options: carriers.map((c) => ({ value: c, label: plainName(c) })) }]}
        columns={[
          { key: "customer", label: t("colCustomer"), sortable: true }, { key: "number", label: t("colNumber"), sortable: true },
          { key: "goods", label: t("colGoods") }, { key: "where", label: t("colWhere"), sortable: true },
          { key: "money", label: t("colMoney"), sortable: true, align: "r" }, { key: "do", label: "" },
        ]} />
    </section>
  );
}

function ParcelRow({ r, t, tools }: { r: BoardRow; t: ReturnType<typeof useTranslations>; tools: BoardTools }) {
  const who = r.carrier ? plainName(r.carrier.name) : null;
  // Today's clock time; an earlier day says its date.
  const at = !r.when ? "" : r.when.date === tools.today ? r.when.time : shortDate(r.when.date).replace(/ \d{4}$/, "");
  const cashOut = r.stage === "DELIVERED" && (r.money.holder === "DRIVER" || r.money.holder === "COURIER");
  const where =
    r.stage === "WAITING" ? (r.marks.includes("CAME_BACK") ? t("cameBack") : r.marks.includes("PART_SENT") ? t("restInWarehouse") : t("inWarehouse"))
    : r.stage === "ROAD" ? (who ? t("withSince", { name: who, time: at }) : t("outSince", { time: at }))
    : r.stage === "RETRY" ? (who ? t("tryBack", { reason: r.reason ?? t("notHome"), name: who }) : r.reason ?? t("notHome"))
    : r.stage === "BACK" ? t("comingBack", { reason: r.reason ?? "" })
    : cashOut ? t("deliveredCash", { name: who ?? "" }) : r.money.taken > 0 ? t("deliveredIn") : t("delivered");
  const small =
    r.stage === "RETRY" && r.retryOn ? t("retryOnDay", { date: shortDate(r.retryOn) })
    : r.stage === "DELIVERED" ? (r.took && r.took > 0 ? t("tookTime", { time: at, took: tookWords(t, r.took) }) : at)
    : r.lastTook && r.stage !== "BACK" ? t("lastTime", { took: tookWords(t, r.lastTook) }) : null;
  const step = r.stage === "WAITING" ? 1 : r.stage === "ROAD" ? 2 : r.stage === "DELIVERED" ? (cashOut ? 3 : 4) : 1;
  const m = r.money;
  const [big, note] =
    m.collect > 0 ? [fmt(m.collect), r.stage === "WAITING" ? t("whenSent") : t("toCollect")]
    : m.taken > 0 ? [fmt(m.taken), m.holder === "OFFICE" ? t("officeHas") : t("heldBy", { name: who ?? "" })]
    : r.stage === "DELIVERED" && m.terms === "COD" ? [t("alreadyPaid"), t("paidWithBefore")]
    : m.terms === "CREDIT" ? [t("onCredit"), t("collectNothing")]
    : m.terms === "CASH" ? [fmt(m.owed), t("owedCash")]
    : m.terms === "FREE" ? [t("freeGift"), t("collectZero")]
    : m.terms === "LATER" ? [t("invoiceLater"), t("collectNothing")]
    : [t("alreadyPaid"), t("collectNothing")];
  return (
    <tr>
      <td><PartnerCell id={r.customerId} name={r.customer} code={r.phone} /></td>
      <td className="code">
        {r.no ? <Link href={`/documents/${r.id}`} className="dv-no">{r.no}</Link> : <Link href={`/documents/${r.invoiceId}`} className="dv-no">{r.invoiceNo}</Link>}
        {r.no && r.invoiceId && <Link href={`/documents/${r.invoiceId}`} className="subline">{r.invoiceNo}</Link>}
      </td>
      <td className="wrap"><GoodsChips goods={r.goods} t={t} /></td>
      <td className="wrap dv-where">
        <span>{where}</span>
        <Steps n={step} tone={r.stage === "RETRY" || r.stage === "BACK" ? "bad" : step === 4 ? "done" : "go"} />
        {small && <small>{small}</small>}
        {r.marks.some((x) => x !== "WITH_DRIVER" && x !== "WITH_COURIER" && x !== "CREDIT" && x !== "CAME_BACK") && (
          <span className="dv-tags">{r.marks.filter((x) => x === "PART_SENT" || x === "PART_PAID" || x === "PAID_AHEAD").map((x) => <em key={x} data-mark={x}>{t(`mark.${x}`)}</em>)}</span>
        )}
      </td>
      <td className="r dv-money"><b>{big}</b><small>{note}</small>
        {m.ifLast !== null && <small>{t("ifOtherFirst", { amount: fmt(m.ifLast) })}</small>}
        {m.paidBefore > 0 && r.stage !== "DELIVERED" && <small>{t("paidBefore", { amount: fmt(m.paidBefore) })}</small>}</td>
      <td className="tight"><RowActions r={r} t={t} tools={tools} who={who} /></td>
    </tr>
  );
}

function RowActions({ r, t, tools, who }: { r: BoardRow; t: ReturnType<typeof useTranslations>; tools: BoardTools; who: string | null }) {
  const { today, banks, tills, canPost } = tools;
  const p = r.parcel, name = who ?? "";
  const slip = r.id && <Link href={`/sales/deliver/slip/${r.id}`} className="dv-item">{t("slip")}</Link>;
  const open = <>{r.invoiceId && <Link href={`/documents/${r.invoiceId}`} className="dv-item">{t("openInvoice")}</Link>}
    {r.id && <Link href={`/documents/${r.id}`} className="dv-item">{t("openDelivery")}</Link>}</>;
  const menu = (more?: React.ReactNode) => <RowMenu label={t("more", { no: r.no ?? r.invoiceNo ?? "" })}>{more}{slip}{open}</RowMenu>;
  const arrived = (cls: string) => p && !p.cod ? <Received p={p} today={today} className={cls} />
    : p ? <Handover p={p} today={today} accounts={banks} label={t("delivered")} className={cls} />
    : <Step action={confirmDeliveredAction} className={cls} label={t("delivered")} title={t("deliveredTitle", { no: r.no! })} detail={t("deliveredDetail")} confirmLabel={t("delivered")}>
        <input type="hidden" name="delivery_id" value={r.id!} /></Step>;

  if (!canPost) return <span className="dv-acts">{menu()}</span>;
  if (r.stage === "WAITING") return (
    <span className="dv-acts">
      <SendDialog cod={r.kind === "COD"} invoiceId={r.invoiceId!} invoiceNo={r.invoiceNo!} lines={r.send!.lines} drivers={tools.drivers} couriers={tools.couriers}
        defaultBy={r.send!.by} today={today} className="dv-go" />{menu()}</span>
  );
  if (r.stage === "ROAD") return (
    <span className="dv-acts">
      <NotHome id={r.id!} no={r.no!} carrier={who} today={today} className="dv-soft" label={t("notHome")} />{arrived("dv-go")}
      {menu(p && <>{p.cod && <PartPayment p={p} today={today} accounts={banks} />}<Refused p={p} />{tools.canAdjust && <LostInTransit p={p} today={today} />}</>)}</span>
  );
  if (r.stage === "RETRY") return (
    <span className="dv-acts">
      {/* One tap: nothing posts, it is on the road again. */}
      <Step action={sendAgainAction} className="dv-go" label={t("sendAgain")} title={`${t("sendAgain")} · ${r.no}`} detail={t("withSince", { name, time: today === r.when?.date ? r.when.time : r.when?.date ?? "" })} confirmLabel={t("sendAgain")}>
        <input type="hidden" name="parcel_id" value={r.id!} /></Step>
      {menu(<>{arrived("")}{p && <>{p.cod && <PartPayment p={p} today={today} accounts={banks} />}<ReceiveBack p={p} today={today} /><Refused p={p} />{tools.canAdjust && <LostInTransit p={p} today={today} />}</>}</>)}</span>
  );
  if (r.stage === "BACK" && p) return (
    <span className="dv-acts"><ReceiveBack p={p} today={today} className="dv-go" />{menu(tools.canAdjust && <LostInTransit p={p} today={today} />)}</span>
  );
  // Delivered: the money, if someone still has it.
  return (
    <span className="dv-acts">
      {r.receipts ? (
        <Step action={receiveFromDriverAction} className="dv-go" label={t("cashReceived")} title={t("cashTitle", { name })}
          detail={t("cashDetail", { customer: r.customer, amount: fmt(r.money.taken), name })} confirmLabel={t("cashReceived")}>
          <input type="hidden" name="driver_id" value={r.receipts.driverId} />
          <input type="hidden" name="location_id" value={r.receipts.branchId} />
          {r.receipts.ids.map((id) => <input key={id} type="hidden" name="receipt_id" value={id} />)}
          <div className="field"><label>{t("counted")}</label><MoneyInput name="counted" min="0" defaultValue={r.money.taken} required /></div>
          <DateField today={today} />
          <div className="field cod-wide"><label>{t("into")}</label>
            <select name="till_account_id" required defaultValue={tills[0]?.id}>{tills.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></div>
        </Step>
      ) : r.money.holder === "COURIER" && r.carrier?.id ? <Link className="dv-go" href={`/receivables/couriers/pay?courier=${r.carrier.id}`}>{t("payIn")}</Link>
        : r.money.terms === "CASH" && r.money.owed > 0.005 && r.invoiceId ? <Link className="dv-soft" href={`/receivables/receive?partner=${r.customerId}&invoice=${r.invoiceId}`}>{t("receivePayment")}</Link>
        : <Link className="dv-soft" href={`/sales/deliver/slip/${r.id}`}>{t("slip")}</Link>}
      {menu()}
    </span>
  );
}
