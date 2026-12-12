import { Gift, CircleDollarSign, Receipt, CreditCard, Search } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { onlyMyLocations } from "@/lib/branch-scope";
import { channelsAt } from "@/lib/payment-channels";
import { giftCards, expireGiftCards } from "@/lib/gift-cards";
import { GiftCardSell } from "@/components/gift-card-sell";
import { Ring, Dial, Arc, Bars, TONES, money, short } from "@/components/space-bits";

export async function generateMetadata() {
  return { title: (await getTranslations("giftCards"))("title") };
}

/**
 * Gift cards (0271): sold at the counter, spent like cash, owed until spent.
 * Balances past their date move to income the first time this page opens
 * after it.
 */
export default async function GiftCardsPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  const user = await requirePermission("sales.view");
  const t = await getTranslations("giftCards");
  const co = user.companyId;
  await expireGiftCards(co);
  const sp = await searchParams;
  const [cards, month, weeks, locs, customers] = await Promise.all([
    giftCards(sql, co),
    sql`select coalesce((select sum(g.value) from gift_card g join document v on v.id = g.sale_doc_id and v.status = 'POSTED'
                          where g.company_id = ${co} and g.sold_on >= date_trunc('month', fn_shop_today())), 0)::float as sold,
               coalesce((select sum(r.gross_total) from document r where r.company_id = ${co} and r.gift_card_id is not null
                          and r.doc_type = 'CUSTOMER_RECEIPT' and r.status = 'POSTED' and r.reverses_document_id is null
                          and r.doc_date >= date_trunc('month', fn_shop_today())), 0)::float as spent`,
    sql`select to_char(w, 'YYYY-MM-DD') as week,
               coalesce((select sum(g.value) from gift_card g join document v on v.id = g.sale_doc_id and v.status = 'POSTED'
                          where g.company_id = ${co} and g.sold_on >= w and g.sold_on < w + 7), 0)::float as value
          from (select g::date as w from generate_series(date_trunc('week', fn_shop_today())::date - 49, date_trunc('week', fn_shop_today())::date, interval '7 days') g) s`,
    sql`select l.id, l.name from location l where l.company_id = ${co} and l.is_stock_location and l.is_active and not l.is_quarantine and not l.is_transit order by l.code`,
    sql`select id, name from business_partner where company_id = ${co} and is_customer and is_active and code <> 'WALKIN' order by name limit 2000`,
  ]);
  const mine = (await onlyMyLocations(locs as unknown as { id: string }[])) as unknown as { id: string; name: string }[];
  const channels = Object.fromEntries(await Promise.all(mine.map(async (l) => [l.id, await channelsAt(co, l.id)])));
  const live = cards.filter((c) => c.status === "ACTIVE");
  const owed = live.reduce((s, c) => s + c.balance, 0);
  const soldAll = cards.filter((c) => c.status !== "VOID").reduce((s, c) => s + c.value, 0);
  const spentAll = cards.filter((c) => c.status !== "VOID").reduce((s, c) => s + c.spent, 0);
  const soon = live.filter((c) => c.expires_on <= new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)).reduce((s, c) => s + c.balance, 0);
  // Card values: the commonest three, the rest together.
  const valid = cards.filter((c) => c.status !== "VOID");
  const counts = new Map<number, number>();
  valid.forEach((c) => counts.set(c.value, (counts.get(c.value) ?? 0) + 1));
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([v]) => v);
  const groups = [...common.map((v) => ({ label: money(v), cards: valid.filter((c) => c.value === v) })),
    { label: t("anyAmount"), cards: valid.filter((c) => !common.includes(c.value)) }].filter((g) => g.cards.length > 0);
  const found = sp.code ? cards.find((c) => c.code.toUpperCase() === sp.code!.trim().toUpperCase()) : null;
  const status = (s: string) => t(`status.${s}`);

  return (
    <div className="csg">
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts">
          <form className="rs-check" role="search">
            <Search size={16} aria-hidden="true" />
            <input name="code" defaultValue={sp.code ?? ""} placeholder="GC-…" aria-label={t("checkBalance")} />
            <button type="submit" className="csg-pill sm">{t("check")}</button>
          </form>
          {can(user, "pos.sell") && <a href="#sell" className="csg-pill">+ {t("sell")}</a>}
        </div>
      </header>

      {sp.code && (
        <section className={`csg-card rs-found ${found ? "" : "none"}`} role="status">
          {found ? <><b>{found.code}</b><span>{t("foundLine", { balance: money(found.balance), value: money(found.value), until: found.expires_on })}</span>
            <span className={`csg-tag rs-${found.status.toLowerCase()}`}>{status(found.status)}</span></> : <b>{t("notFound", { code: sp.code })}</b>}
        </section>)}

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Gift size={17} /></Ring><span>{t("cardsOut")}</span></div><b>{money(live.length)}<small>{t("withBalance")}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><CircleDollarSign size={17} /></Ring><span>{t("owed")}</span></div><b>{short(owed)}<small>MMK</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Receipt size={17} /></Ring><span>{t("soldMonth")}</span></div><b>{short(month[0].sold)}<small>MMK</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><CreditCard size={17} /></Ring><span>{t("spentMonth")}</span></div><b>{short(month[0].spent)}<small>MMK</small></b></div>
      </section>

      {groups.length > 0 && (
        <section className="csg-band" aria-label={t("values")}>
          <div className="csg-band-h">
            <span className="csg-band-t"><Ring><Gift size={17} /></Ring>{t("values")}</span>
            <span className="csg-band-n"><b>{soldAll ? Math.round((spentAll / soldAll) * 100) : 0}</b>{t("pctSpent")}</span>
          </div>
          <div className="csg-dials">{groups.map((g, i) => {
            const v = g.cards.reduce((s, c) => s + c.value, 0), sp2 = g.cards.reduce((s, c) => s + c.spent, 0);
            const pct = v ? Math.round((sp2 / v) * 100) : 0;
            return (
              <div key={g.label} className="csg-dcard"><span className="csg-dpct">{pct}<small>%</small></span><Dial pct={pct} color={TONES[i % TONES.length]} />
                <span className="csg-dname">{g.label}</span><span className="csg-dsub">{t("valueSub", { n: g.cards.length, left: short(g.cards.reduce((s, c) => s + c.balance, 0)) })}</span></div>);
          })}</div>
        </section>)}

      <div className="csg-pair">
        <section className="csg-card yellow">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Receipt size={17} /></Ring>{t("soldWeeks")}</span></div>
          <div className="csg-rev"><div><small>{t("soldAll")}</small><b>{money(soldAll)}<i> MMK</i></b></div>
            <dl><dt>{t("spent")}</dt><dd>{short(spentAll)}</dd><dt>{t("cards")}</dt><dd>{money(valid.length)}</dd></dl></div>
          <Bars label={t("soldWeeks")} values={(weeks as unknown as { week: string; value: number }[]).map((w) => ({ key: w.week, value: w.value, title: `${w.week}: ${money(w.value)}` }))} />
        </section>
        <section className="csg-card blue">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><CircleDollarSign size={17} /></Ring>{t("owedOnCards")}</span></div>
          <Arc part={owed} whole={soldAll} figure={short(owed)} label={t("stillOwed")} />
          <div className="csg-arc-legend">
            <span><b>{short(soldAll)}</b><small><i className="dot navy" />{t("soldAllShort")}</small></span>
            <span><b>{short(spentAll)}</b><small>{t("spent")}</small></span>
            <span><b>{short(soon)}</b><small><i className="dot coral" />{t("expiresSoon")}</small></span>
          </div>
        </section>
      </div>

      <div className="csg-pair wide">
        <section className="csg-card">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Gift size={17} /></Ring>{t("cards")}</span><span className="csg-sub">{t("cardsSub")}</span></div>
          {cards.length === 0 ? <p className="csg-fine">{t("none")}</p> : (
            <div className="csg-tablewrap"><table className="csg-table">
              <thead><tr><th>{t("colCard")}</th><th>{t("colSold")}</th><th className="n">{t("colValue")}</th><th className="n">{t("colSpent")}</th><th className="n">{t("colBalance")}</th><th>{t("colExpires")}</th><th>{t("colStatus")}</th></tr></thead>
              <tbody>{cards.slice(0, 200).map((c) => (
                <tr key={c.id}><td><b>{c.code}</b><small>{c.buyer ?? t("walkIn")}</small></td><td>{c.sold_on}<small>{c.location}</small></td>
                  <td className="n">{money(c.value)}</td><td className="n">{money(c.spent)}</td><td className="n"><b>{money(c.balance)}</b></td>
                  <td>{c.expires_on}</td><td><span className={`csg-tag rs-${c.status.toLowerCase()}`}>{status(c.status)}</span></td></tr>))}</tbody>
            </table></div>)}
          <div className="rs-notes"><p>{t("ruleSell")}</p><p>{t("ruleSpend")}</p><p>{t("ruleExpire")}</p></div>
        </section>
        {can(user, "pos.sell") && mine.length > 0 && (
          <section className="csg-card" id="sell">
            <div className="csg-card-h"><span className="csg-card-t"><Ring><Gift size={17} /></Ring>{t("sell")}</span></div>
            <GiftCardSell locations={mine} channels={channels as never} customers={customers as never} />
          </section>)}
      </div>
    </div>
  );
}
