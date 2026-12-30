"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import type { BoardRow, Stage } from "@/lib/delivery-board";
import { collectTotal } from "@/lib/cod-collect";
import { sendManyAction } from "@/lib/cod-actions";
import { useNotice } from "./toast";
import { Paper, ParcelBox, plainName } from "./delivery-ui";
import { ParcelTable, type BoardTools } from "./parcel-table";
import { RoadCard } from "./road-card";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** Parcels out: load the shelf, see who is on the road, what is to come in, and every parcel below. */
export function ParcelsBoard({ rows, cash, tools, nowMin, first }: {
  rows: BoardRow[]; cash: { drivers: number; couriers: number; office: number }; tools: BoardTools; nowMin: number; first: Stage | null;
}) {
  const t = useTranslations("deliveryBoard");
  const open = rows.filter((r) => r.parcel && (r.stage === "ROAD" || r.stage === "RETRY"));
  const due = open.filter((r) => r.money.collect > 0);
  const got = rows.filter((r) => r.stage === "DELIVERED" && r.money.taken > 0 && r.when?.date === tools.today);
  const lines = [...due.map((r) => ({ key: r.key, name: r.customer, n: r.money.collect, done: false })), ...got.map((r) => ({ key: r.key, name: r.customer, n: r.money.taken, done: true }))];
  const total = collectTotal(open.map((r) => r.parcel!));
  return (
    <>
      <div className="dv-top">
        <Shelf rows={rows.filter((r) => r.stage === "WAITING")} tools={tools} />
        <RoadCard rows={rows} today={tools.today} nowMin={nowMin} t={t} />
        <Paper label={t("collectAtDoor")}>
          <small>{t("collectAtDoor")}</small>
          <strong className="dv-big">{fmt(total)}</strong>
          {lines.length === 0 && <p>{t("nothingToCollect")}</p>}
          <ul>{lines.slice(0, 5).map((l) => <li key={l.key} className={l.done ? "done" : ""}><span>{l.name}</span><span>{l.done ? <s>{fmt(l.n)}</s> : fmt(l.n)}</span></li>)}
            {lines.length > 5 && <li><span>{t("moreN", { n: lines.length - 5 })}</span><span>{fmt(lines.slice(5).reduce((s, l) => s + (l.done ? 0 : l.n), 0))}</span></li>}</ul>
          <hr />
          <ul className="sum">
            <li><Link href="/receivables/drivers">{t("withDrivers")}</Link><span>{fmt(cash.drivers)}</span></li>
            {Math.abs(cash.couriers) > 0.005 && <li><Link href="/receivables/couriers">{t("withCouriers")}</Link><span>{fmt(cash.couriers)}</span></li>}
            <li><span>{t("inOffice")}</span><span>{fmt(cash.office)}</span></li>
          </ul>
        </Paper>
      </div>
      <ParcelTable rows={rows} tools={tools} title={t("allToday")} sub={t("allTodaySub")} first={first} />
    </>
  );
}

/** What waits in the warehouse, as boxes on a shelf: tap them, choose who takes them, send. */
function Shelf({ rows, tools }: { rows: BoardRow[]; tools: BoardTools }) {
  const t = useTranslations("deliveryBoard");
  const router = useRouter();
  const [state, run, pending] = useActionState(sendManyAction, null);
  useNotice(state);
  const [picked, setPicked] = useState<string[]>([]);
  const [by, setBy] = useState("");
  const [key, setKey] = useState("");
  useEffect(() => { setKey(crypto.randomUUID()); if (state?.ok) { setPicked([]); router.refresh(); } }, [state, router]);
  const ready = rows.filter((r) => !r.send!.lines.some((l) => l.serial));
  const on = picked.filter((id) => ready.some((r) => r.invoiceId === id));
  const carriers = [...tools.drivers.map((d) => ({ id: `D:${d.id}`, name: d.name })), ...tools.couriers.map((c) => ({ id: `C:${c.id}`, name: c.name }))];
  const toggle = (r: BoardRow) => {
    const adding = !on.includes(r.invoiceId!);
    setPicked(adding ? [...on, r.invoiceId!] : on.filter((x) => x !== r.invoiceId));
    // The driver chosen on the invoice takes it, unless someone is chosen already.
    if (adding && !by && r.send!.by) setBy(r.send!.by);
  };
  return (
    <section className="dv-card dv-shelf">
      <h2>{t("waitingN", { n: rows.length })}</h2>
      <p>{rows.length ? t("tapToLoad") : t("allLeft")}</p>
      <div className="dv-boxes" data-more={rows.length > 4 || undefined}>
        {rows.length === 0 && <span className="dv-empty">{t("shelfEmpty")}</span>}
        {rows.map((r) => {
          const can = tools.canPost && ready.includes(r), is = on.includes(r.invoiceId!);
          return (
            <button key={r.key} type="button" className={is ? "on" : ""} aria-pressed={is} disabled={!can} onClick={() => toggle(r)}
              title={can ? `${r.customer}, ${r.invoiceNo}\n${r.goods.map((g) => `${g.item} ${g.chips.map((c) => c.text).join(", ")}`).join("\n")}` : t("needsImei")}>
              {is && <i><Check size={13} strokeWidth={3} aria-hidden="true" /></i>}
              <ParcelBox size={74} />
              <span>{r.customer}</span>
            </button>
          );
        })}
      </div>
      {tools.canPost && (
        <form action={run} className="dv-load">
          <input type="hidden" name="idempotency_key" value={key} />
          <input type="hidden" name="collector" value={by} />
          {on.map((id) => <input key={id} type="hidden" name="invoice_id" value={id} />)}
          {carriers.length === 0 ? <Link href="/sales/deliver/carriers">{t("noCarrier")}</Link>
            : carriers.length <= 2 ? carriers.map((c) => <button key={c.id} type="button" className={by === c.id ? "dv-go" : "dv-soft"} aria-pressed={by === c.id} onClick={() => setBy(c.id)}>{plainName(c.name)}</button>)
            : (
              <select value={by} onChange={(e) => setBy(e.target.value)} aria-label={t("whoTakes")} className={by ? "on" : ""}>
                <option value="">{t("whoTakes")}</option>
                {carriers.map((c) => <option key={c.id} value={c.id}>{plainName(c.name)}</option>)}
              </select>
            )}
          <button type="submit" className="dv-send" disabled={pending || !on.length || !by}>{on.length ? t("sendN", { n: on.length }) : t("send")}</button>
        </form>
      )}
    </section>
  );
}
