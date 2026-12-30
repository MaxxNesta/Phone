"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { HistoryMark, HistoryRow } from "@/lib/delivery-history";
import { shortDate } from "@/lib/format";
import { DataTable, type DataRow } from "./data-table";
import { PartnerCell } from "./balance-hero";
import { MarkChips, StageChips } from "./filter-chips";
import { Paper, plainName } from "./delivery-ui";

const STAGES = ["DELIVERED", "ROAD", "VOID"] as const;
const MARKS: HistoryMark[] = ["PART", "UNBILLED", "FREE", "COD", "CREDIT", "PAID"];
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** Finished deliveries, or the ones nobody invoiced, in the Sales invoices table; the row chosen is laid out beside it as its slip. */
export function DeliveryHistory({ rows, currency, sub, title }: { rows: HistoryRow[]; currency: string; sub: string; title?: string }) {
  const t = useTranslations("deliveriesBoard");
  const [stage, setStage] = useState("");
  const [on, setOn] = useState<string[]>([]);
  const [id, setId] = useState<string | null>(null);
  const paper = useRef<HTMLDivElement>(null);
  const inStage = rows.filter((r) => !stage || r.stage === stage);
  const inMarks = (list: HistoryRow[]) => list.filter((r) => on.every((m) => r.marks.includes(m as HistoryMark)));
  const shown = inMarks(inStage), across = inMarks(rows);
  const pick = shown.find((r) => r.id === id) ?? shown[0];
  const froms = [...new Set(rows.flatMap((r) => (r.from ? [r.from] : [])))].sort();
  const choose = (next: string) => {
    setId(next);
    // Under the list on a small screen: bring it into view.
    if (window.matchMedia("(max-width: 1180px)").matches) setTimeout(() => paper.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 30);
  };

  const table: DataRow[] = useMemo(() => shown.map((r) => ({
    key: r.id,
    searchText: [r.customer, r.no, r.sourceNo, r.carrier, r.from, ...r.goods.map((g) => g.item)].filter(Boolean).join(" "),
    facet: { from: r.from ?? "" },
    sort: { customer: r.customer, no: r.no, date: `${r.date}${r.no}`, from: r.from ?? "", value: r.value ?? 0, status: r.stage },
    csv: { customer: r.customer, no: r.no, date: r.date, from: r.from, value: r.value, status: [t(`stage.${r.stage}`), ...r.marks.map((m) => t(`mark.${m}`))].join(", ") },
    node: (
      <tr className={`dv-pickrow${r.id === pick?.id ? " on" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a")) choose(r.id); }}>
        <td><button type="button" className="dv-pick" aria-pressed={r.id === pick?.id}><PartnerCell id={r.customerId} name={r.customer} code={null} /></button></td>
        <td className="code"><Link href={`/documents/${r.id}`} className="dv-no">{r.no}</Link>
          {r.sourceId && <Link href={`/documents/${r.sourceId}`} className="subline">{r.sourceNo}</Link>}</td>
        <td>{r.stage === "ROAD" ? "—" : shortDate(r.date)}</td>
        <td className="wrap">{r.from ?? "—"}</td>
        <td className="r"><b>{r.value === null ? "—" : fmt(r.value)}</b></td>
        <td className="wrap"><span className="dv-pills">
          {r.stage !== "DELIVERED" && <span className={`pill ${r.stage === "ROAD" ? "info" : "draft"}`}>{t(`stage.${r.stage}`)}</span>}
          {r.stage !== "VOID" && <span className={`pill ${r.marks.includes("UNBILLED") ? "warn" : r.marks.includes("FREE") ? "draft" : "ok"}`}>{r.marks.includes("UNBILLED") ? t("mark.UNBILLED") : r.marks.includes("FREE") ? t("mark.FREE") : t("invoiced")}</span>}
          {r.marks.includes("PART") && <span className="pill warn">{t("mark.PART")}</span>}
        </span></td>
      </tr>
    ),
  })), [rows, stage, on, pick?.id, t]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="dv-split">
      <section className="pl-main bal2 dv-list">
        <div className="pl-head">
          <div><h2>{title ?? t("history")}</h2><p>{sub}</p></div>
          {new Set(rows.map((r) => r.stage)).size > 1 && <StageChips label={t("history")} value={stage} onPick={setStage} items={[{ key: "", label: t("all"), n: across.length },
            ...STAGES.filter((s) => s === stage || rows.some((r) => r.stage === s)).map((s) => ({ key: s, label: t(`stage.${s}`), n: across.filter((r) => r.stage === s).length }))]} />}
        </div>
        {!title && <MarkChips label={t("onlyThese")} value={on} onChange={setOn}
          items={MARKS.filter((m) => on.includes(m) || inStage.some((r) => r.marks.includes(m))).map((m) => ({ key: m, label: t(`mark.${m}`), n: shown.filter((r) => r.marks.includes(m)).length }))} />}
        <DataTable tableClassName="pl-table dv-table" rows={table} emptyLabel={t("none")} searchPlaceholder={t("search")} defaultSort={{ key: "date", dir: "desc" }} csvFilename="deliveries"
          filters={[{ key: "from", allLabel: t("anyWarehouse"), options: froms.map((f) => ({ value: f, label: f })) }]}
          columns={[
            { key: "customer", label: t("colCustomer"), sortable: true }, { key: "no", label: t("colDelivery"), sortable: true }, { key: "date", label: t("colDate"), sortable: true },
            { key: "from", label: t("colFrom"), sortable: true }, { key: "value", label: t("value", { currency }), sortable: true, align: "r" }, { key: "status", label: t("colStatus"), sortable: true },
          ]} />
      </section>
      {pick && (
        <div ref={paper} className="dv-aside">
          <Paper key={pick.id} label={pick.no} foot={<>
            <Link href={`/sales/deliver/slip/${pick.slipId}`} className="dv-soft">{t("printSlip")}</Link>
            <Link href={`/documents/${pick.id}`} className="dv-go">{t("openDelivery")}</Link></>}>
            <div className="dv-paper-head">
              <div><b>{pick.customer}</b><small>{pick.stage === "VOID" ? t("stage.VOID") : t(pick.stage === "ROAD" ? "onRoad" : "deliveredOn", { date: shortDate(pick.date) })}</small></div>
              <div><small>{pick.no}</small>{pick.sourceNo && <small>{pick.sourceNo}</small>}</div>
            </div>
            <hr />
            <ul className="dv-paper-goods">{pick.goods.map((g) => <li key={g.item}><span>{g.item}</span><span>{g.chips.map((c) => c.text).join(", ")}</span></li>)}</ul>
            <hr className="solid" />
            <ul className="sum"><li><span>{t("total")}</span><span>{pick.value === null ? t("noPrice") : `${fmt(pick.value)} ${currency}`}</span></li></ul>
            {pick.carrier && <p>{t("carriedBy", { name: plainName(pick.carrier) })}</p>}
          </Paper>
        </div>
      )}
    </div>
  );
}
