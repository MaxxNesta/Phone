"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Handin } from "@/lib/cod";
import { shortDate } from "@/lib/format";
import { DataTable, type DataRow } from "./data-table";
import { StageChips } from "./filter-chips";
import { Face, plainName } from "./delivery-ui";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const kindOf = (h: Handin) => (h.lost ? "LOST" : h.expected === null ? "LATER" : h.expected - h.counted > 0.005 ? "SHORT" : "FULL");
const KINDS = ["FULL", "SHORT", "LATER", "LOST"] as const;

/** Every hand-in: what was expected, what was counted, and what stayed short. */
export function HandinHistory({ rows }: { rows: Handin[] }) {
  const t = useTranslations("driverCash");
  const [kind, setKind] = useState("");
  const drivers = [...new Set(rows.map((r) => r.driver))].sort();
  const table: DataRow[] = useMemo(() => rows.filter((r) => !kind || kindOf(r) === kind).map((r) => {
    const short = r.lost ? r.lost.amount : r.expected === null ? 0 : Math.max(0, r.expected - r.counted);
    const why = r.customers.join(", ") || t("forLater");
    const into = r.lost ? t(r.lost.by === "SHOP" ? "lostCompany" : "lostDriver", { name: plainName(r.driver) }) : r.into;
    return {
      key: r.id, searchText: [r.driver, r.no, into, why, r.lost?.memo].join(" "), facet: { driver: r.driver },
      sort: { driver: r.driver, no: r.no, date: `${r.date}${r.no}`, expected: r.expected ?? 0, counted: r.counted, short },
      csv: { driver: plainName(r.driver), no: r.no, date: r.date, for: r.lost ? `${why}. ${r.lost.memo}` : why, into, expected: r.expected, counted: r.counted, short },
      node: (
        <tr>
          <td><span className="dv-who"><Face name={r.driver} /><b>{plainName(r.driver)}</b></span></td>
          <td className="code"><Link href={`/documents/${r.id}`} className="dv-no">{r.no}</Link></td>
          <td>{shortDate(r.date)}</td>
          <td className="wrap dv-for">{why}{r.receipts > 1 && <div className="subline">{t("nReceipts", { n: r.receipts })}</div>}{r.lost && <div className="subline">{r.lost.memo}</div>}</td>
          <td className="wrap">{into}</td>
          <td className="r">{r.expected === null ? "—" : fmt(r.expected)}</td>
          <td className="r"><b>{r.lost ? "—" : fmt(r.counted)}</b></td>
          <td className={`r${short > 0.005 && !r.lost ? " dv-bad" : ""}`}>{short > 0.005 ? fmt(short) : "—"}</td>
        </tr>
      ),
    };
  }), [rows, kind, t]);
  return (
    <section className="pl-main bal2 dv-list">
      <div className="pl-head">
        <div><h2>{t("history")}</h2><p>{t("historySub", { n: rows.length })}</p></div>
        <StageChips label={t("history")} value={kind} onPick={setKind} items={[{ key: "", label: t("show.ALL"), n: rows.length },
          ...KINDS.map((k) => ({ key: k, label: t(`show.${k}`), n: rows.filter((r) => kindOf(r) === k).length })).filter((k) => k.n > 0 || k.key === kind)]} />
      </div>
      <DataTable tableClassName="pl-table dv-table" rows={table} emptyLabel={t("none")} searchPlaceholder={t("search")} defaultSort={{ key: "date", dir: "desc" }} csvFilename="driver-cash"
        filters={[{ key: "driver", allLabel: t("allDrivers"), options: drivers.map((d) => ({ value: d, label: plainName(d) })) }]}
        columns={[
          { key: "driver", label: t("colDriver"), sortable: true }, { key: "no", label: t("colVoucher"), sortable: true }, { key: "date", label: t("colDate"), sortable: true },
          { key: "for", label: t("colFor") }, { key: "into", label: t("colInto") }, { key: "expected", label: t("colExpected"), sortable: true, align: "r" },
          { key: "counted", label: t("colCounted"), sortable: true, align: "r" }, { key: "short", label: t("colShort"), sortable: true, align: "r" },
        ]} />
    </section>
  );
}
