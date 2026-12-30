import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { money, qty, shortDate, sql } from "@/lib/db";
import { can, requirePermission } from "@/lib/auth";
import { myLocations, seenLocations } from "@/lib/branch-scope";
import { getStockByLocation } from "@/lib/queries";
import { isUuid } from "@/lib/input";
import { todayLocal } from "@/lib/format";
import { periodFromParams } from "@/lib/date-range";
import { TRANSFER_SORTS, transferPage, transfersOnWay } from "@/lib/transfers";
import { UrlDateFilter } from "@/components/date-filter";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { BranchScope } from "@/components/branch-scope";
import { ConfirmArrival } from "@/components/confirm-arrival";
import { packsOfItems } from "@/lib/item-packs";
import { packSplit } from "@/lib/pack-split";

const TONE = { SHORT: "overdue", ARRIVED: "posted", BACK: "draft", LOST: "overdue", VOIDED: "reversed" } as const;
const CHIPS = ["", "OPEN", "SHORT", "ARRIVED", "BACK", "LOST"] as const;

/** Stock transfers: what is on the way and who has to count it in, then the history, in the Receivables style (2026-12-30). */
export default async function StockTransfers({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [user, sp, t, any] = [await requirePermission("inventory.manage"), await searchParams, await getTranslations("transferWay"), await getTranslations("inventoryTransfer")];
  const seeCost = can(user, "cost.view");
  const [seen, mine] = [await seenLocations(), await myLocations()];
  const state = (CHIPS as readonly string[]).includes(sp.state ?? "") ? sp.state! : "";
  const size = [10, 25, 50, 100].find((n) => n === Number(sp.size)) ?? 10, page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const sort = sp.sort && sp.sort in TRANSFER_SORTS && (seeCost || sp.sort !== "value") ? sp.sort as keyof typeof TRANSFER_SORTS : null;
  const dir = sp.dir === "asc" ? "asc" as const : "desc" as const;
  const filters = { from: isUuid(sp.f_from) ? sp.f_from! : "", to: isUuid(sp.f_to) ? sp.f_to! : "" };
  const [list, places, stock] = await Promise.all([
    transferPage(user.companyId, { seen, mine: mine && [...mine], q: sp.q, state, ...filters, period: periodFromParams(sp), sort, dir, page, size }),
    sql`select id, name, is_transit, is_quarantine, transit_for from location where company_id = ${user.companyId} and is_stock_location and is_active order by code` as unknown as
      Promise<{ id: string; name: string; is_transit: boolean; is_quarantine: boolean; transit_for: string | null }[]>,
    getStockByLocation(user.companyId) as unknown as Promise<{ location_id: string; qty_on_hand: string; value_on_hand: string }[]>,
  ]);
  const [open, packs] = await Promise.all([
    transfersOnWay(list.rows.filter((r) => r.state === "WAY" || r.state === "SHORT").map((r) => r.id)),
    packsOfItems([...new Set(list.rows.flatMap((r) => r.first?.itemId ?? []))]),
  ]);
  const mayCount = (toId: string) => !mine || mine.has(toId);

  // What every shelf holds, and what is on the way: value where cost may be seen, pieces where it may not.
  const held = new Map<string, number>();
  for (const s of stock) held.set(s.location_id, (held.get(s.location_id) ?? 0) + Number(seeCost ? s.value_on_hand : s.qty_on_hand));
  const inScope = places.filter((p) => !seen || seen.includes(p.id));
  const way = inScope.filter((p) => p.transit_for === "BRANCH").reduce((n, p) => n + (held.get(p.id) ?? 0), 0);
  const shelves = inScope.filter((p) => !p.is_transit).map((p) => ({ id: p.id, name: p.name, v: held.get(p.id) ?? 0 })).filter((p) => p.v > 0).sort((a, b) => b.v - a.v);
  const total = way + shelves.reduce((n, p) => n + p.v, 0);

  const today = todayLocal(), waiting = (list.counts.WAY ?? 0) + (list.counts.SHORT ?? 0), short = list.counts.SHORT ?? 0;
  const href = (s: string) => {
    const p = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "state" && k !== "page") as [string, string][]);
    if (s) p.set("state", s);
    return `/inventory/transfer${p.size ? `?${p}` : ""}`;
  };
  const chipCount = (s: string) => s === "" ? Object.values(list.counts).reduce((a, b) => a + b, 0) : s === "OPEN" ? waiting : list.counts[s] ?? 0;

  const rows: DataRow[] = list.rows.map((r) => {
    const w = open.get(r.id), p = packs.get(r.first?.itemId);
    // One product reads in its packs; several together only add up in pieces.
    const inUnits = (n: number) => packSplit(n, p?.packs ?? [], p?.base ?? "") ?? `${qty(n)} ${p?.base ?? ""}`, count = r.items > 1 ? qty : inUnits;
    return {
      key: r.id, searchText: "",
      node: (
        <tr className="link">
          <td><Link href={`/documents/${r.id}`} className="m">{r.no}</Link>{(r.memo || r.reference) && <div className="subline">{r.memo || r.reference}</div>}</td>
          <td>{shortDate(r.date)}</td>
          <td>{r.from}</td>
          <td>{r.to}</td>
          <td>{r.first?.name ?? "—"}{r.first && <div className="subline">
            {inUnits(r.first.qty)}{r.items > 1 && ` · ${t("moreItems", { n: r.items - 1 })}`}</div>}</td>
          {seeCost && <td className="r">{money(r.value)}</td>}
          <td><span className={r.state === "WAY" ? "dl-pill warn" : `pill ${TONE[r.state]}`}>{t(r.state)}</span>
            {w && <div className="subline">{r.state === "SHORT" ? t("leftOf", { left: count(r.left), n: count(r.units) }) : t("waited", { n: r.days })}</div>}</td>
          <td className="tight">{w && (mayCount(r.toId) ? <ConfirmArrival w={w} today={today} className="btn tiny" /> : <span className="subline">{t("waitingFor", { to: r.to })}</span>)}</td>
        </tr>
      ),
    };
  });
  const options = inScopeOptions(places);

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{waiting ? t("eyebrow", { n: waiting }) : t("eyebrowNone")}</span>
          <h1>{t("title")}</h1>
          <BranchScope />
          <HelpHint>{t("help")}</HelpHint>
        </div>
      </div>
      <div className="pl-strip-bar">
        <div className="pl-seg"><small>{t("dateLabel")}</small><UrlDateFilter /></div>
        <span className="pl-seg pl-exp" style={{ marginLeft: "auto" }}><Link href="/inventory/transfer/new" className="pl-export">{t("new")}</Link></span>
      </div>

      <section className="bh" aria-label={t("title")}>
        <div className="bh-main">
          <div className="bh-top"><div><span className="bh-k">{t("total")}</span>
            <span className="bh-big">{money(total)}<small>{seeCost ? "MMK" : t("colUnits")}</small></span></div></div>
          {total > 0 && (
            <div className="tw-bar" role="img" aria-label={[...shelves.map((s) => `${s.name}: ${money(s.v)}`), `${t("onWay")}: ${money(way)}`].join(", ")}>
              {way > 0 && <i className="way" style={{ flexGrow: way }} title={`${t("onWay")} · ${money(way)}`} />}
              {shelves.map((s, i) => <i key={s.id} data-n={Math.min(i, 3)} style={{ flexGrow: s.v }} title={`${s.name} · ${money(s.v)}`} />)}
            </div>
          )}
          <div className="tw-legend">
            {way > 0 && <span><i className="way" />{t("onWay")} <b>{money(way)}</b></span>}
            {shelves.slice(0, 4).map((s, i) => <span key={s.id}><i data-n={Math.min(i, 3)} />{s.name} <b>{money(s.v)}</b></span>)}
            {shelves.length > 4 && <span>+{shelves.length - 4}</span>}
          </div>
        </div>
        <div className="bh-side">
          <div className="bh-card"><small>{t("onWay")}</small><b>{money(seeCost ? list.waiting.value : list.waiting.qty)}</b><span>{t("wayNote", { n: waiting })}</span></div>
          <div className="bh-card"><small>{t("forYou")}</small><b className={list.toCount ? "warn" : undefined}>{list.toCount}</b>{list.toCount ? <Link href={href("OPEN")}>{t("forYouNote")}</Link> : <span>{t("forYouNone")}</span>}</div>
          <div className="bh-card"><small>{t("short")}</small><b className={short ? "bad" : undefined}>{short}</b>{short ? <Link href={href("SHORT")}>{t("shortNote")}</Link> : <span>{t("shortNone")}</span>}</div>
        </div>
      </section>

      <section className="pl-main bal2">
        <div className="pl-head">
          <div><h2>{t("history")}</h2><p>{t("historyNote", { n: list.total })}</p></div>
          <nav className="bal2-chips" aria-label={t("colState")}>
            {CHIPS.filter((s) => s === "" || s === "OPEN" || s === state || chipCount(s) > 0).map((s) => (
              <Link key={s} href={href(s)} className={state === s ? "on" : ""} aria-current={state === s ? "page" : undefined}>{t(s || "all")}<small>{chipCount(s)}</small></Link>
            ))}
          </nav>
        </div>
        <DataTable tableClassName="pl-table" rows={rows} emptyLabel={t("empty")} searchPlaceholder={t("search")}
          server={{ total: list.total, page, pageSize: size, q: sp.q ?? "", sort: sort ? { key: sort, dir } : null, filters }}
          filters={[{ key: "from", allLabel: any("fromAny"), options }, { key: "to", allLabel: any("toAny"), options }]}
          columns={[
            { key: "no", label: t("colNo"), sortable: true }, { key: "date", label: t("colDate"), sortable: true },
            { key: "from", label: t("colFrom"), sortable: true }, { key: "to", label: t("colTo"), sortable: true },
            { key: "goods", label: t("colItems") }, ...(seeCost ? [{ key: "value", label: t("colValue"), sortable: true, align: "r" as const }] : []),
            { key: "state", label: t("colState") }, { key: "actions", label: "" },
          ]} />
      </section>
    </>
  );
}

const inScopeOptions = (places: { id: string; name: string; is_transit: boolean }[]) => places.filter((p) => !p.is_transit).map((p) => ({ value: p.id, label: p.name }));
