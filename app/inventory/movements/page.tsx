import { BranchScope } from "@/components/branch-scope";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import { isUuid } from "@/lib/input";
import Link from "next/link";
import { DetailsCloser } from "@/components/details-closer";
import { money, qty, sql } from "@/lib/db";
import { getCompany, getItems, getStockOpeningBalance } from "@/lib/queries";
import { AccountPicker } from "@/components/account-picker";
import { HelpHint } from "@/components/help-hint";
import { AutoApply } from "@/components/auto-apply";
import { requireUser, can } from "@/lib/auth";
import { todayLocal } from "@/lib/format";
import { getTranslations } from "next-intl/server";
import { KINDS, bucketFor, costEach, movementFlow, movementList, movementMonths, oddCost, stockLedger, type MoveKind, type MoveFilter } from "@/lib/movements";
import { StockLedger } from "@/components/stock-ledger";

import { unitPacksOn } from "@/lib/features";
import { soldAs } from "@/lib/pack-split";
import { SearchSelect } from "@/components/search-select";
/**
 * Stock movements (2026-12-06, owner-approved preview): what came in and went
 * out, by day; the kind of movement as cards that filter; the list grouped by
 * day. One item turns the list into its stock card, with the running balance.
 * Everything is read in SQL a page at a time (lib/movements.ts).
 *
 * ?view=item is the second view (2026-12-29): each item from opening to
 * closing, in components/stock-ledger.tsx. This one stays the default.
 */

type Search = {
  item?: string; category?: string; from?: string; to?: string; kind?: string; day?: string;
  q?: string; cond?: string; page?: string; period?: string; branch?: string; view?: string;
};
const asDate = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const PAGE = 100;
const KCLASS: Record<MoveKind, string> = { received: "k-in", sold: "k-out", returned: "k-ret", transfer: "k-tr", baskets: "k-tr", free: "k-adj", counted: "k-adj", cost: "k-cost" };
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const dayName = (d: string, year = true) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
const lastDay = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const units = (n: number) => Math.round(n).toLocaleString("en-US").replace("-", "−");

/** Pieces only, for someone who may not see cost: the values never leave the server. */
function hideCost<T extends Record<"open" | "buy" | "sold" | "adjust" | "move" | "close", { q: number; v: number }>>(r: T) {
  const bare = Object.fromEntries((["open", "buy", "sold", "adjust", "move", "close"] as const).map((k) => [k, { q: r[k].q, v: 0 }]));
  return { ...r, ...bare, price: null, each: null, odd: null };
}

export default async function StockMovements({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const tx = await getTranslations("inventoryMovements");
  const tl = await getTranslations("stockLedger");
  const byItem = sp.view === "item";
  const KIND_LABEL: Record<MoveKind, string> = {
    received: tx("kindReceived"), sold: tx("kindSold"), returned: tx("kindReturned"), transfer: tx("kindTransfer"), baskets: tx("kindBaskets"), free: tx("kindFree"), counted: tx("kindCounted"), cost: tx("kindCost"),
  };
  const company = await getCompany();
  const seeCost = can(await requireUser(), "cost.view");
  if (!company) return <div className="empty">{c("noCompany")}</div>;
  // ?branch= narrows to that branch's places; a person kept to one branch never widens it.
  const branchId = isUuid(sp.branch) ? sp.branch! : null;
  const [locs, branches] = await Promise.all([branchLocations(branchId), reportBranches()]);

  const [allItems, categories, months] = await Promise.all([
    (byItem ? Promise.resolve([]) : getItems(company.id)) as unknown as Promise<Array<{ id: string; code: string; name: string; is_stocked: boolean; variant_count: number }>>,
    sql`select id, name from item_group where company_id = ${company.id} and is_active order by name` as unknown as Promise<{ id: string; name: string }[]>,
    movementMonths(company.id, locs),
  ]);
  // A product with variants stands for its variants: choosing it lists every variant's movements.
  const items = allItems.filter((i) => i.is_stocked);
  const selected = sp.item && sp.item !== "all" ? items.find((i) => i.id === sp.item) ?? null : null;
  const category = categories.find((g) => g.id === sp.category) ?? null;
  const kind = (KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as MoveKind) : null;
  const cond = sp.cond === "GOOD" || sp.cond === "DEFECTIVE" ? sp.cond : null;
  const q = sp.q?.trim().slice(0, 80) || null;

  /* The window: what was asked, else all time, else the latest month anything
     moved in (a quiet shop opens on its last busy month, not an empty one). */
  const today = todayLocal();
  const allTime = sp.period === "all";
  const latest = months[0]?.m ?? today.slice(0, 7);
  const earliest = `${months[months.length - 1]?.m ?? latest}-01`;
  const custom = Boolean(asDate(sp.from) || asDate(sp.to));
  const from = asDate(sp.from) ?? (custom || allTime ? earliest : `${latest}-01`);
  const to = asDate(sp.to) ?? (custom ? today : allTime ? months[0]?.last ?? today : lastDay(latest));
  const day = asDate(sp.day);
  const wholeMonth = !sp.from && !sp.to ? !allTime : from.endsWith("-01") && to === lastDay(from.slice(0, 7));
  const periodLabel = allTime && !sp.from ? tx("allTime") : wholeMonth ? monthName(from.slice(0, 7)) : `${dayName(from)} – ${dayName(to)}`;

  const href = (over: Partial<Record<keyof Search, string | null>>) => {
    const p = new URLSearchParams();
    const cur: Record<string, string | null | undefined> = { view: byItem ? "item" : null, branch: branchId, item: selected?.id, category: category?.id, from: sp.from, to: sp.to, period: sp.period, kind, day, q, cond };
    for (const [k, v] of Object.entries({ ...cur, ...over })) if (v) p.set(k, v);
    const s = p.toString();
    return `/inventory/movements${s ? `?${s}` : ""}`;
  };

  const head = (
    <header className="mv-head">
      <div>
        <div className="mv-title">
          <h1>{tx("title")}</h1>
          <nav className="mv-chips" aria-label={tl("views")}>
            <Link href={href({ view: "item", kind: null, day: null, q: null, cond: null, page: null, item: null })} className={byItem ? "on" : ""} aria-current={byItem ? "page" : undefined}>{tl("byItem")}</Link>
            <Link href={href({ view: null })} className={byItem ? "" : "on"} aria-current={byItem ? undefined : "page"}>{tl("byDate")}</Link>
          </nav>
        </div>
        <p>{byItem ? tl("sub") : tx("sub")}</p>
      </div>
      <div className="mv-headr">
        <BranchScope />
        {byItem && <BranchFilter branches={branches} value={branchId} className="mv-branch" />}
        <details className="mv-when">
          <summary><small>{tx("when")}</small>{periodLabel}</summary>
          <div className="mv-whenpop">
            <Link href={href({ period: "all", from: null, to: null, day: null, page: null })} className={allTime && !sp.from ? "on" : ""}>{tx("allTime")}</Link>
            {months.slice(0, 12).map((m) => (
              <Link key={m.m} href={href({ from: `${m.m}-01`, to: lastDay(m.m), period: null, day: null, page: null })}
                className={wholeMonth && from.startsWith(m.m) ? "on" : ""}>{monthName(m.m)}</Link>
            ))}
            <form method="get" action="/inventory/movements" className="mv-range">
              {byItem && <input type="hidden" name="view" value="item" />}
              {branchId && <input type="hidden" name="branch" value={branchId} />}
              {selected && <input type="hidden" name="item" value={selected.id} />}
              {category && <input type="hidden" name="category" value={category.id} />}
              <label><span>{tx("from")}</span><input type="date" name="from" defaultValue={from} /></label>
              <label><span>{tx("to")}</span><input type="date" name="to" defaultValue={to} /></label>
              <button type="submit" className="btn">{tx("show")}</button>
            </form>
          </div>
        </details>
        <HelpHint>{t("mov.help")}</HelpHint>
      </div>
    </header>
  );

  if (byItem) {
    const list = await stockLedger(company.id, { from, to, locs, categoryId: category?.id ?? null });
    return (
      <div className="mv">
        <DetailsCloser selector="details.mv-when" />
        {head}
        <StockLedger from={from} to={to} until={today} branch={branchId} category={category?.id ?? null} categories={categories}
          seeCost={seeCost} currency={company.base_currency} company={company.name} period={periodLabel}
          place={branches.find((b) => b.id === branchId)?.name ?? (branches.length === 1 ? branches[0].name : tl("allPlaces"))}
          rows={list.map(({ category: _c, brand: _b, ...r }) => (seeCost ? { ...r, each: costEach(r), odd: oddCost(r) } : hideCost(r)))} />
      </div>
    );
  }

  const f: MoveFilter = { itemId: selected?.id ?? null, categoryId: category?.id ?? null, locs, from, to, cond, q };
  const bucket = bucketFor(from, to);
  const inPacks = unitPacksOn(company);
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const [flow, rows, opening] = await Promise.all([
    movementFlow(company.id, f, bucket),
    movementList(company.id, f, { kind, day, newestFirst: !selected, limit: PAGE, offset: (page - 1) * PAGE }),
    selected ? getStockOpeningBalance(company.id, selected.id, from, locs) : Promise.resolve(0),
  ]);
  const total = rows[0]?.total ?? 0;

  // The chart: every bucket in the window, in and out (transfers and cost changes move no stock in or out of the shop).
  const buckets: string[] = [];
  const startOf = (d: string) => bucket === "day" ? d : bucket === "month" ? `${d.slice(0, 7)}-01`
    : addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  for (let d = startOf(from); d <= to; d = bucket === "day" ? addDays(d, 1) : bucket === "week" ? addDays(d, 7) : addDays(lastDay(d.slice(0, 7)), 1)) buckets.push(d);
  const flows = new Map(buckets.map((b) => [b, { inn: 0, out: 0 }]));
  const byKind = Object.fromEntries(KINDS.map((k) => [k, { inn: 0, out: 0, n: 0 }])) as Record<MoveKind, { inn: number; out: number; n: number }>;
  for (const r of flow) {
    const k = byKind[r.kind]; k.inn += r.inn; k.out += r.out; k.n += r.n;
    if (r.kind === "transfer" || r.kind === "baskets" || r.kind === "cost") continue;
    const b = flows.get(r.at); if (b) { b.inn += r.inn; b.out += r.out; }
  }
  const max = Math.max(1, ...[...flows.values()].map((b) => Math.max(b.inn, b.out)));
  const focus = day ? flows.get(day) : null;
  const sumIn = [...flows.values()].reduce((s, b) => s + b.inn, 0), sumOut = [...flows.values()].reduce((s, b) => s + b.out, 0);
  const cards: { k: MoveKind; n: number; note: string }[] = [
    { k: "received", n: byKind.received.inn - byKind.received.out, note: tx("noteIn") },
    { k: "sold", n: byKind.sold.out - byKind.sold.inn, note: byKind.sold.inn ? tx("noteOutVoided", { n: units(byKind.sold.inn) }) : tx("noteOut") },
    { k: "returned", n: byKind.returned.inn + byKind.returned.out, note: tx("noteReturned", { back: units(byKind.returned.inn), out: units(byKind.returned.out) }) },
    { k: "transfer", n: byKind.transfer.inn, note: tx("noteTransfer") },
    ...(byKind.baskets.n ? [{ k: "baskets" as const, n: byKind.baskets.n, note: tx("noteBaskets") }] : []),
    { k: "free", n: byKind.free.inn - byKind.free.out, note: tx("noteFree") },
    { k: "counted", n: byKind.counted.inn - byKind.counted.out, note: tx("noteCounted") },
  ];
  const tick = (b: string, i: number) => bucket === "day" ? (Number(b.slice(8)) % 7 === 1 ? String(Number(b.slice(8))) : "")
    : bucket === "week" ? (i % 4 === 0 ? dayName(b, false).replace(/ \w+$/, (m) => m.slice(0, 4)) : "") : new Date(`${b}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  const barHref = (b: string) => bucket === "day" ? href({ day: day === b ? null : b, page: null })
    : href({ from: b, to: bucket === "week" ? addDays(b, 6) : lastDay(b.slice(0, 7)), period: null, day: null, page: null });

  // The list, grouped by day.
  const groups: { d: string; rows: typeof rows }[] = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    if (g && g.d === r.movement_date) g.rows.push(r); else groups.push({ d: r.movement_date, rows: [r] });
  }
  const filtered = Boolean(kind || day || q || cond || category);

  return (
    <div className="mv">
      <DetailsCloser selector="details.mv-when" />
      {head}

      <section className="mv-top">
        <div className="mv-flow">
          <div className="mv-flowhead">
            <div>
              <span className="mv-k">{day ? dayName(day) : periodLabel}{selected ? ` · ${selected.code}` : ""}</span>
              <b className="mv-big">+{units(focus ? focus.inn : sumIn)} <i>/</i> −{units(focus ? focus.out : sumOut)}<small>{tx("unitsInOut")}</small></b>
            </div>
            <div className="mv-legend">
              <span><i className="in" />{tx("in")}</span><span><i className="out" />{tx("out")}</span>
              {day && <Link href={href({ day: null, page: null })} className="pl-ghost ci-btn">{wholeMonth ? tx("wholeMonth") : tx("wholePeriod")}</Link>}
            </div>
          </div>
          <div className="mv-bars" style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}>
            {buckets.map((b, i) => {
              const v = flows.get(b)!;
              return (
                <Link key={b} href={barHref(b)} scroll={false} className={`mv-day${day === b ? " on" : ""}`}
                  title={tx("barTitle", { when: bucket === "day" ? dayName(b) : bucket === "week" ? tx("weekOf", { day: dayName(b) }) : monthName(b.slice(0, 7)), inn: units(v.inn), out: units(v.out) })}
                  aria-label={tx("barAria", { when: b, inn: units(v.inn), out: units(v.out) })}>
                  <span className="mv-up"><i style={{ height: `${(v.inn / max) * 100}%` }} /></span>
                  <span className="mv-dn"><i style={{ height: `${(v.out / max) * 100}%` }} /></span>
                  <small>{tick(b, i)}</small>
                </Link>
              );
            })}
          </div>
        </div>
        <div className="mv-cards">
          {cards.map(({ k, n, note }) => (
            <Link key={k} href={href({ kind: kind === k ? null : k, page: null })} scroll={false}
              className={`mv-card ${KCLASS[k]}${k === "received" ? " pl-dark cob" : ""}${kind === k ? " on" : ""}`} aria-current={kind === k || undefined}>
              <small>{KIND_LABEL[k]}</small><b>{n > 0 && k === "counted" ? "+" : ""}{units(n)}</b><span>{note}</span>
            </Link>
          ))}
          <Link href={href({ kind: kind === "cost" ? null : "cost", page: null })} scroll={false} className={`mv-card k-cost${kind === "cost" ? " on" : ""}`}>
            <small>{tx("kindCost")}</small><b>{units(byKind.cost.n)}</b><span>{tx("costNote")}</span>
          </Link>
        </div>
      </section>

      <section className="mv-list">
        <div className="mv-bar">
          <nav className="mv-chips" aria-label={tx("kindAria")}>
            <Link href={href({ kind: null, page: null })} className={!kind ? "on" : ""} scroll={false}>{tx("allUnits")}</Link>
            {KINDS.map((k) => <Link key={k} href={href({ kind: k, page: null })} className={kind === k ? "on" : ""} scroll={false}>{KIND_LABEL[k]}</Link>)}
          </nav>
          <form method="get" action="/inventory/movements" className="mv-search">
            {Object.entries({ branch: branchId, item: selected?.id, category: category?.id, from: sp.from, to: sp.to, period: sp.period, kind, day, cond })
              .filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v!} />)}
            <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M14 14l4 4" /></svg>
            <input name="q" type="search" defaultValue={q ?? ""} placeholder={tx("searchPh")} aria-label={tx("searchAria")} />
          </form>
          <nav className="mv-chips" aria-label={tx("condAria")}>
            <Link href={href({ cond: null, page: null })} className={!cond ? "on" : ""} scroll={false}>{tx("goodAndDefective")}</Link>
            <Link href={href({ cond: "DEFECTIVE", page: null })} className={cond === "DEFECTIVE" ? "on" : ""} scroll={false}>{tx("defectiveOnly")}</Link>
          </nav>
        </div>
        <div className="mv-bar">
          <AccountPicker accounts={[{ id: "all", code: "—", name: c("allItems") }, ...items]} selectedId={selected?.id ?? "all"}
            basePath="/inventory/movements" paramName="item" label={t("item")}
            keep={{ branch: branchId ?? undefined, from: sp.from, to: sp.to, period: sp.period, category: category?.id, cond: cond ?? undefined }} />
          <form method="get" action="/inventory/movements" className="mv-cat">
            {Object.entries({ branch: branchId, item: selected?.id, from: sp.from, to: sp.to, period: sp.period, cond })
              .filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v!} />)}
            <AutoApply />
            <SearchSelect name="category" defaultValue={category?.id ?? ""} aria-label={c("category")}>
              <option value="">{tx("allCategories")}</option>
              {categories.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </SearchSelect>
          </form>
          <BranchFilter branches={branches} value={branchId} className="mv-branch" />
          {(filtered || selected) && <Link href={`/inventory/movements${branchId || sp.from || sp.to || sp.period ? `?${new URLSearchParams(Object.entries({ branch: branchId, from: sp.from, to: sp.to, period: sp.period }).filter(([, v]) => v) as [string, string][])}` : ""}`} className="mv-clear">{c("clearFilters")}</Link>}
          <span className="mv-count">{total === 1 ? tx("countOne") : tx("count", { shown: total.toLocaleString("en-US") })}</span>
        </div>

        {selected && (
          <p className="mv-card-note">{tx.rich("stockCard", { item: `${selected.code} · ${selected.name}`, day: dayName(from), qty: qty(String(opening)), b: (ch) => <b>{ch}</b> })}</p>
        )}

        {groups.length === 0 ? (
          <div className="mv-empty">{q || filtered ? tx("noMatch") : tx("nothingMoved")}</div>
        ) : groups.map((g) => {
          const inn = g.rows.reduce((s, r) => s + (r.qty > 0 && r.kind !== "transfer" ? r.qty : 0), 0);
          const out = g.rows.reduce((s, r) => s + (r.qty < 0 && r.kind !== "transfer" ? -r.qty : 0), 0);
          return (
            <div key={g.d} className="mv-dayg">
              <div className="mv-dayh">{dayName(g.d)}<em>{tx("dayInOut", { inn: units(inn), out: units(out) })}</em></div>
              {g.rows.map((r) => (
                <div key={r.id} className={`mv-row${selected ? " bal" : ""}${seeCost ? "" : " nocost"}`}>
                  <span className={`mv-kind ${KCLASS[r.kind]}`}>{KIND_LABEL[r.kind]}{r.reversal ? tx("voided") : ""}</span>
                  <span className="mv-item"><b title={r.item_name}>{r.item_name}</b>
                    <small><code>{r.item_code}</code>{r.batch_no ? ` · ${r.batch_no}` : ""}{r.is_quarantine && <em>{tx("defective")}</em>}</small></span>
                  {r.document_id ? <Link href={`/documents/${r.document_id}`} className="mv-doc">{r.doc_no ?? r.doc_type?.replace(/_/g, " ").toLowerCase()}</Link> : <span className="mv-doc">—</span>}
                  <span className="mv-loc">{r.location_code}</span>
                  <span className={`mv-qty ${r.qty > 0 ? "in" : r.qty < 0 ? "out" : ""}`}>{r.qty > 0 ? "+" : r.qty < 0 ? "−" : ""}{r.qty === 0 ? tx("value") : inPacks ? soldAs(Math.abs(r.qty), r) : qty(String(Math.abs(r.qty)))}
                    {inPacks && r.pack && r.pack !== r.base && r.qty % (r.factor || 1) === 0 && <small>{qty(String(Math.abs(r.qty)))} {r.base}</small>}</span>
                  {seeCost && <span className="mv-cost">{money(String(r.qty === 0 ? r.total_cost : r.unit_cost))}{inPacks && r.qty !== 0 && <small>/ {r.base}</small>}</span>}
                  {selected && <span className="mv-bal">{qty(String(opening + r.run))}{inPacks && <small>{r.base}</small>}</span>}
                </div>
              ))}
            </div>
          );
        })}

        {total > PAGE && (
          <nav className="mv-pager" aria-label={c("pages")}>
            {page > 1 ? <Link href={href({ page: String(page - 1) })}>← {selected ? tx("earlier") : tx("newer")}</Link> : <span />}
            <span>{c("pageRange", { from: units((page - 1) * PAGE + 1), to: units(Math.min(total, page * PAGE)), total: units(total) })}</span>
            {page * PAGE < total ? <Link href={href({ page: String(page + 1) })}>{selected ? tx("later") : tx("older")} →</Link> : <span />}
          </nav>
        )}
      </section>
    </div>
  );
}
