"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Download, Printer } from "lucide-react";
import { DataTable, type Column, type DataRow } from "@/components/data-table";
import { TrendPlot } from "@/components/trend-plot";
import { stockLedgerDetail, type LedgerDetail } from "@/lib/stock-detail";

/**
 * Stock movements, By item (owner's pictures, 2026-12-28): what each item
 * opened with, what came, went and was adjusted, and what is left, in pieces
 * and at cost. The table is the Receivables one; a row opens to the item's
 * stock line, what happened, and what it earned, read when it is opened.
 */
type Pair = { q: number; v: number };
export type LedgerRowData = {
  id: string; code: string; name: string; unit: string; each: number | null; odd: "none" | "above" | "low" | null; price: number | null; moved: boolean;
  open: Pair; buy: Pair; sold: Pair; adjust: Pair; move: Pair; close: Pair;
};
type Mode = "both" | "qty" | "money";
type Tab = "all" | "moved" | "still" | "cost";
const COLS = ["open", "buy", "sold", "adjust", "move", "close"] as const;
type Col = (typeof COLS)[number];

const num = (n: number, d = 2) => n.toLocaleString("en-US", { maximumFractionDigits: d }).replace("-", "−");
const whole = (n: number) => num(Math.round(n) || 0, 0);
/** Sold is kept as minus; the column says what went out. */
const shown = (r: LedgerRowData, c: Col): Pair => (c === "sold" ? { q: -r.sold.q || 0, v: -r.sold.v || 0 } : r[c]);
const add = (rows: LedgerRowData[], c: Col): Pair => rows.reduce((t, r) => { const p = shown(r, c); return { q: t.q + p.q, v: t.v + p.v }; }, { q: 0, v: 0 });

export function StockLedger({ rows, from, to, until, branch, place, category, categories, seeCost, currency, company, period }: {
  rows: LedgerRowData[]; from: string; to: string;
  /** The last day the line is drawn to: today, when the period is still running. */
  until: string;
  branch: string | null; place: string; category: string | null; categories: { id: string; name: string }[];
  seeCost: boolean; currency: string; company: string; period: string;
}) {
  const t = useTranslations("stockLedger");
  const router = useRouter(), path = usePathname(), sp = useSearchParams();
  const [tab, setTab] = useState<Tab>("all");
  const [picked, setMode] = useState<Mode>("both");
  const [printing, setPrinting] = useState(false);
  const mode: Mode = seeCost ? picked : "qty";

  const tabs: [Tab, LedgerRowData[]][] = [["all", rows], ["moved", rows.filter((r) => r.moved)], ["still", rows.filter((r) => !r.moved)],
    ...(seeCost ? [["cost", rows.filter((r) => r.odd)] as [Tab, LedgerRowData[]]] : [])];
  const list = tabs.find(([k]) => k === tab)?.[1] ?? rows;
  const unit = rows.length && rows.every((r) => r.unit === rows[0].unit) ? rows[0].unit : t("units");
  const cols = COLS.filter((c) => c !== "move" || rows.some((r) => r.move.q || r.move.v));

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    const id = window.setTimeout(() => window.print(), 100);
    return () => { window.clearTimeout(id); window.removeEventListener("afterprint", done); };
  }, [printing]);

  // One width for every figure, so quantities and values each keep their own edge down the page.
  const wide = useMemo(() => {
    const all = cols.map((c) => add(list, c)).concat(list.flatMap((r) => cols.map((c) => shown(r, c))));
    return { "--q": `${Math.max(3, ...all.map((p) => num(p.q).length))}ch`, "--v": `${Math.max(8, ...all.map((p) => whole(p.v).length))}ch` } as React.CSSProperties;
  }, [list, cols.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const cell = (p: Pair, o: { quiet?: boolean; odd?: boolean } = {}) => (p.q === 0 && Math.abs(p.v) < 0.5 && o.quiet ? <span className="sl-nil">–</span> : (
    <span className="sl-pair">
      {mode !== "money" && <b className={p.q ? undefined : "zero"}>{num(p.q)}</b>}
      {mode !== "qty" && <i>{p.q && Math.abs(p.v) < 0.5 ? t("noValue") : whole(p.v)}</i>}
    </span>
  ));
  const label: Record<Col, string> = { open: t("opening"), buy: t("purchase"), sold: seeCost ? t("soldAtCost") : t("sold"), adjust: t("adjust"), move: t("transfer"), close: t("closing") };
  const columns: Column[] = [
    { key: "expand", label: "" },
    { key: "code", label: t("item"), sortable: true },
    ...(seeCost ? [{ key: "each", label: t("costEach"), sortable: true, align: "r" as const }] : []),
    ...cols.map((c) => ({ key: c, label: label[c], sortable: true, align: "r" as const })),
    { key: "rate", label: t("soldShare"), sortable: true, align: "r" },
  ];

  const data: DataRow[] = list.map((r) => {
    const out = -r.sold.q, had = r.open.q + r.buy.q + Math.max(0, r.move.q);
    const rate = out > 0 && had > 0 ? Math.min(1, out / had) : 0;
    const end = !r.moved ? t("notMoved") : out <= 0 ? t("notSold") : r.close.q <= 0 ? t("soldOut") : `${Math.round(rate * 100)}%`;
    return {
      key: r.id, searchText: `${r.code} ${r.name}`,
      sort: { code: r.code, each: r.each ?? 0, rate: out > 0 && r.close.q <= 0 ? 1.01 : rate, ...Object.fromEntries(cols.map((c) => [c, mode === "qty" ? shown(r, c).q : shown(r, c).v])) },
      node: (
        <LedgerRow row={r} span={columns.length} from={from} to={to} until={until} branch={branch} seeCost={seeCost} period={period}>
          <td className="wrap sl-item"><b>{r.code}</b><small>{r.name}</small></td>
          {seeCost && <td className="r sl-each">{r.odd
            ? <span className="sl-odd" title={t(`odd.${r.odd}`, { price: whole(r.price ?? 0) })}>{r.each === null ? t("none") : num(r.each)}</span>
            : r.each === null ? <span className="sl-nil">–</span> : num(r.each, r.each < 100 ? 2 : 0)}</td>}
          {cols.map((c) => <td key={c} className="r">{cell(shown(r, c), { quiet: c !== "open" && c !== "close" })}</td>)}
          <td className="r"><span className="sl-rate">{rate > 0 && <i aria-hidden="true"><b style={{ width: `${Math.max(4, rate * 100)}%` }} /></i>}<span className={rate > 0 ? undefined : "sl-nil"}>{end}</span></span></td>
        </LedgerRow>
      ),
    };
  });

  const sum = Object.fromEntries(COLS.map((c) => [c, add(rows, c)])) as Record<Col, Pair>;
  /** A part of the sum, with the sign it goes in with. */
  const part = (k: Col, name: string, down: boolean) => {
    const p = sum[k], big = seeCost ? p.v : p.q;
    const minus = down ? big >= 0 : big < 0;
    const s = big < 0 ? -1 : 1;
    return { k, name, op: minus ? "−" : "+", q: p.q * s, v: p.v * s };
  };
  const parts = [
    { k: "open", name: t("opening"), op: "", ...sum.open }, part("buy", t("purchase"), false), part("sold", label.sold, true), part("adjust", t("adjusted"), false),
    ...(cols.includes("move") ? [part("move", t("transfer"), false)] : []), { k: "close", name: t("closing"), op: "=", ...sum.close },
  ];
  const file = `/inventory/movements/export?${new URLSearchParams({ from, to, show: tab, ...(branch ? { branch } : {}), ...(category ? { category } : {}) })}`;
  const pickCategory = (id: string) => {
    const p = new URLSearchParams(sp.toString());
    if (id) p.set("category", id); else p.delete("category");
    router.push(`${path}?${p}`, { scroll: false });
  };

  return (
    <div className="sl" style={wide}>
      <section className="sl-eq noprint" aria-label={t("sumLabel")}>
        {parts.map((p) => (
          <div key={p.k} className={p.k === "close" ? "end" : undefined}>
            {p.op && <em>{p.op}</em>}
            <span><small>{p.name}</small><b>{seeCost ? whole(p.v) : num(p.q)}</b><small>{seeCost ? `${num(p.q)} ${unit}` : unit}</small></span>
          </div>
        ))}
      </section>

      <section className="pl-main bal2 noprint">
        <div className="pl-head">
          <div className="bal2-chips" role="group" aria-label={t("show")}>
            {tabs.map(([k, l]) => (
              <button key={k} type="button" className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {t(`tab.${k}`)}<small className={k === "cost" && l.length ? "sl-bad" : undefined}>{l.length.toLocaleString("en-US")}</small>
              </button>
            ))}
          </div>
          <div className="sl-tools">
            {seeCost && (
              <div className="segmented" role="group" aria-label={t("figures")}>
                {([["both", t("both")], ["qty", unit], ["money", currency]] as [Mode, string][]).map(([k, l]) => (
                  <button key={k} type="button" className={`seg${mode === k ? " on" : ""}`} aria-pressed={mode === k} onClick={() => setMode(k)}>{l}</button>
                ))}
              </div>
            )}
            <a href={file} className="pl-ghost ci-btn"><Download size={14} aria-hidden="true" /> {t("export")}</a>
            <button type="button" className="pl-ghost ci-btn" onClick={() => setPrinting(true)}><Printer size={14} aria-hidden="true" /> {t("print")}</button>
          </div>
        </div>
        <DataTable
          tableClassName="pl-table sl-table"
          rows={data} columns={columns} defaultPageSize={20} storageKey="stock-ledger"
          searchPlaceholder={t("search")} emptyLabel={t("empty")}
          toolbarStart={
            <select className={`dt-filter${category ? " dt-filter-on" : ""}`} aria-label={t("category")} value={category ?? ""} onChange={(e) => pickCategory(e.target.value)}>
              <option value="">{t("allCategories")}</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>}
          footerCells={{ span: t("items", { n: list.length }), cells: Object.fromEntries(cols.map((c) => [c, cell(add(list, c))])) }}
        />
      </section>

      {printing && (
        <div className="sl-paper">
          <h1>{company}</h1>
          <p>{t("title")} · {period} · {place}{tab === "all" ? "" : ` · ${t(`tab.${tab}`)}`}{seeCost ? ` · ${currency}` : ""}</p>
          <table>
            <thead><tr><th>{t("item")}</th>{seeCost && <th className="r">{t("costEach")}</th>}{cols.map((c) => <th key={c} className="r">{label[c]}</th>)}</tr></thead>
            <tbody>{list.map((r) => (
              <tr key={r.id}><td><b>{r.code}</b> {r.name}</td>{seeCost && <td className="r">{r.each === null ? t("none") : num(r.each)}</td>}
                {cols.map((c) => <td key={c} className="r">{cell(shown(r, c), { quiet: c !== "open" && c !== "close" })}</td>)}</tr>
            ))}</tbody>
            <tfoot><tr><td>{t("items", { n: list.length })}</td>{seeCost && <td />}{cols.map((c) => <td key={c} className="r">{cell(add(list, c))}</td>)}</tr></tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

function LedgerRow({ row, span, from, to, until, branch, seeCost, period, children }: {
  row: LedgerRowData; span: number; from: string; to: string; until: string; branch: string | null; seeCost: boolean; period: string; children: React.ReactNode;
}) {
  const t = useTranslations("stockLedger");
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr className={`link bal-row${open ? " open" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button")) setOpen(!open); }}>
        <td className="bal-chev">
          <button type="button" className="ax-exp" aria-expanded={open} aria-label={t(open ? "hide" : "open", { item: row.code })} onClick={() => setOpen(!open)}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </td>
        {children}
      </tr>
      {open && <tr className="bal-c sl-open"><td colSpan={span}><Detail row={row} from={from} to={to} until={until} branch={branch} seeCost={seeCost} period={period} /></td></tr>}
    </Fragment>
  );
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
/** The days (or week or month ends, for a long period) the line has a point on. */
function points(from: string, to: string): { end: string }[] {
  const days = (at(to) - at(from)) / DAY, out: { end: string }[] = [];
  if (days <= 62) for (let d = at(from); d <= at(to); d += DAY) out.push({ end: iso(d) });
  else if (days <= 400) for (let d = at(from) + 6 * DAY; ; d += 7 * DAY) { out.push({ end: iso(Math.min(d, at(to))) }); if (d >= at(to)) break; }
  else for (let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))]; ; m++) { const d = Date.UTC(y, m, 0); out.push({ end: iso(Math.min(d, at(to))) }); if (d >= at(to)) break; }
  return out;
}
const LISTED = 8;

function Detail({ row, from, to, until, branch, seeCost, period }: {
  row: LedgerRowData; from: string; to: string; until: string; branch: string | null; seeCost: boolean; period: string;
}) {
  const t = useTranslations("stockLedger"), k = useTranslations("inventoryMovements");
  const lang = useLocale() === "my" ? "my-MM-u-nu-latn" : "en-GB";
  const [got, setGot] = useState<{ data?: LedgerDetail; error?: string }>({});
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    stockLedgerDetail(row.id, from, to, branch).then((data) => live && setGot({ data })).catch((e) => live && setGot({ error: String(e?.message ?? e) }));
    return () => { live = false; };
  }, [row.id, from, to, branch]);
  const short = (d: string) => new Date(at(d)).toLocaleDateString(lang, { day: "numeric", month: "short", timeZone: "UTC" });

  if (got.error) return <div className="sl-wait" role="alert">{got.error}</div>;
  if (!got.data) return <div className="sl-wait" aria-busy="true">{t("loading")}</div>;
  const { opening, events, money } = got.data;
  let left = opening;
  const moves = events.map((e) => ({ ...e, left: (left = Math.round((left + e.qty) * 1e4) / 1e4) }));
  const days = points(from, until < from ? from : until < to ? until : to);
  const values = [opening], dots = [true], labels = [t("opening")];
  let i = 0, now = opening;
  for (const p of days) {
    const was = i;
    while (i < moves.length && moves[i].date <= p.end) now = moves[i++].left;
    values.push(now); dots.push(i > was && moves.slice(was, i).some((m) => m.qty !== 0)); labels.push(short(p.end));
  }
  const line = { name: row.code, v: values, c: "var(--st-accent)" };
  const profit = money ? money.revenue - money.cost : 0;
  const href = `/inventory/movements?${new URLSearchParams({ item: row.id, from, to, ...(branch ? { branch } : {}) })}`;
  const kind = (m: (typeof moves)[number]) => k(`kind${m.kind[0].toUpperCase()}${m.kind.slice(1)}` as "kindSold") + (m.back ? k("voided") : "");
  return (
    <div className="sl-detail">
      <div className="sl-chart">
        <h3>{t("during", { period })}<span>{t("fromTo", { a: num(opening), b: num(left), unit: row.unit })}</span></h3>
        <TrendPlot lines={[line]} sel={line} strong="var(--st-accent)" labels={labels} fmt={(n) => num(n)} hover={hover} setHover={setHover}
          aria={t("lineAria", { item: row.code, a: num(opening), b: num(left), unit: row.unit })} height={200} left={100} right={70} dots={dots} ends={false} whole />
      </div>
      <div className="sl-what">
        <h3>{t("happened")}</h3>
        {moves.length === 0 ? <p>{t("nothing")}</p> : (
          <ul>
            {moves.slice(-LISTED).map((m, n) => (
              <li key={`${m.docId}-${n}`}>
                <span>{short(m.date)}</span>
                {m.docId ? <Link href={`/documents/${m.docId}`} title={m.docNo ?? undefined}>{kind(m)}</Link> : <span>{kind(m)}</span>}
                <b>{m.qty ? `${m.qty > 0 ? "+" : ""}${num(m.qty)}` : seeCost ? `${m.value > 0 ? "+" : ""}${whole(m.value)}` : ""}</b>
                <span className="r">{m.qty ? t("left", { n: num(m.left) }) : t("valueOnly")}</span>
              </li>
            ))}
          </ul>
        )}
        <Link href={href} className="sl-all">{moves.length > LISTED ? t("seeAll", { n: moves.length }) : t("seeByDate")}</Link>
      </div>
      {seeCost && money && (
        <div className="sl-money">
          <h3>{t("money")}</h3>
          {money.revenue === 0 && money.cost === 0 ? <p>{t("noSales")}</p> : (
            <dl>
              <div><dt>{t("soldFor")}</dt><dd>{whole(money.revenue)}</dd></div>
              <div><dt>{t("costOfThose")}</dt><dd>{whole(money.cost)}</dd></div>
              <div><dt>{t(profit < 0 ? "loss" : "profit")}</dt><dd className={profit < 0 ? "bad" : undefined}>{whole(Math.abs(profit))}{money.revenue > 0 ? <small>{num(Math.abs(profit / money.revenue) * 100, 1)}%</small> : null}</dd></div>
            </dl>
          )}
          {-row.sold.q - money.billed > 0.0001 && <p>{t("unbilled", { n: `${num(-row.sold.q - money.billed)} ${row.unit}` })}</p>}
          {money.waiting > 0 && <p>{t("waiting", { n: `${num(money.waiting)} ${row.unit}` })}</p>}
          {row.odd && <p className="bad">{t(`odd.${row.odd}`, { price: whole(row.price ?? 0) })}</p>}
        </div>
      )}
    </div>
  );
}
