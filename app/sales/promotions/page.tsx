import Link from "next/link";
import { Tag, Receipt, CircleDollarSign, Clock, List, Plus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { todayLocal } from "@/lib/format";
import { promotionsSpace, type OfferRow } from "@/lib/retail-data";
import { PromotionForm, OfferSwitch } from "@/components/promotion-form";
import { Ring, Dial, Arc, Bars, TONES, money, short } from "@/components/space-bits";

export async function generateMetadata() {
  return { title: (await getTranslations("promotions"))("title") };
}

/**
 * Promotions (0271): offers the till applies by itself. Live offers as dials
 * (how far through their dates), what bills with an offer sold for, what the
 * offers cost, every offer, and the form. Changing offers is a manager's.
 */
export default async function PromotionsPage({ searchParams }: { searchParams: Promise<{ edit?: string; kind?: string }> }) {
  const user = await requirePermission("sales.view");
  const t = await getTranslations("promotions");
  const co = user.companyId;
  const sp = await searchParams;
  const manage = can(user, "discount.unlimited");
  const [space, items, groups, tiers] = await Promise.all([
    promotionsSpace(co),
    manage ? sql`select id, code, name from item i where company_id = ${co} and is_active
                  and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only) order by code limit 5000` : [],
    manage ? sql`select id, name from item_group where company_id = ${co} and not purchase_only order by name` : [],
    sql`select id, name from member_tier where company_id = ${co} and is_active order by sort_order`,
  ]);
  const { offers, month, weeks } = space;
  const live = offers.filter((o) => o.state === "LIVE");
  const weekEnd = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const ending = live.filter((o) => o.valid_to && o.valid_to <= weekEnd).length;
  const editing = sp.edit ? offers.find((o) => o.id === sp.edit) ?? null : null;
  const usedMonth = live.reduce((s, o) => s + o.used, 0);
  const rule = (o: OfferRow) => o.kind === "PCT_OFF" ? t("rulePct", { pct: o.discount_pct ?? 0, on: o.scope ?? t("everything") })
    : o.kind === "AMOUNT_OFF" ? t("ruleAmount", { amount: money(o.amount_off ?? 0), on: o.scope ?? t("everything") })
    : o.kind === "BUY_GET" ? t("ruleBuyGet", { buy: o.buy_qty ?? 1, on: o.scope ?? "", free: o.free_qty ?? 1, get: o.get_name ?? o.scope ?? "" })
    : t("ruleBundle", { items: o.bundle ?? "", price: money(o.bundle_price ?? 0) });
  const who = (o: OfferRow) => (o.tier ? t("tierUp", { name: o.tier }) : o.members_only ? t("anyMember") : t("everyone"));
  const dates = (o: OfferRow) => (o.valid_to ? t("dates", { from: o.valid_from, to: o.valid_to }) : t("fromOn", { from: o.valid_from }));
  const stateTag = (s: OfferRow["state"]) => <span className={`csg-tag rs-${s.toLowerCase()}`}>{t(`state.${s}`)}</span>;

  return (
    <div className="csg">
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts">
          <a href="#rules" className="csg-pill ghost">{t("howStack")}</a>
          {manage && <Link href="/sales/promotions?edit=new#form" className="csg-pill"><Plus size={16} aria-hidden="true" /> {t("new")}</Link>}
        </div>
      </header>

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Tag size={17} /></Ring><span>{t("liveOffers")}</span></div><b>{live.length}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Receipt size={17} /></Ring><span>{t("billsWith")}</span></div>
          <b>{month.bills ? Math.round((month.with_offer / month.bills) * 100) : 0}<small>{t("pctMonth")}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><CircleDollarSign size={17} /></Ring><span>{t("givenMonth")}</span></div><b>{short(month.money_off)}<small>MMK</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Clock size={17} /></Ring><span>{t("endingWeek")}</span></div><b>{ending}</b></div>
      </section>

      {live.length > 0 && (
        <section className="csg-band" aria-label={t("liveOffers")}>
          <div className="csg-band-h">
            <span className="csg-band-t"><Ring><Tag size={17} /></Ring>{t("liveOffers")}</span>
            <span className="csg-band-n"><b>{money(usedMonth)}</b> {t("usedWord")}</span>
          </div>
          <div className="csg-dials">{live.map((o, i) => {
            const pct = o.days_total ? Math.round((o.days_gone / o.days_total) * 100) : 100;
            return (
              <div key={o.id} className="csg-dcard"><span className="csg-dpct">{money(o.used)}<small> {t("used")}</small></span>
                <Dial pct={pct} color={TONES[i % TONES.length]} />
                <span className="csg-dname">{o.name}</span>
                <span className="csg-dsub">{t(`kinds.${o.kind}`)} · {o.days_total ? t("dayOf", { n: Math.min(o.days_gone, o.days_total), of: o.days_total }) : t("noEnd")}</span></div>);
          })}</div>
        </section>)}

      <div className="csg-pair">
        <section className="csg-card yellow">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Receipt size={17} /></Ring>{t("salesWith")}</span><span className="csg-sub rs-ink">{t("thisMonth")}</span></div>
          <div className="csg-rev"><div><small>{t("soldFor")}</small><b>{money(month.offer_sales)}<i> MMK</i></b></div>
            <dl><dt>{t("given")}</dt><dd>{short(month.money_off)}</dd><dt>{t("bills")}</dt><dd>{money(month.with_offer)}</dd></dl></div>
          <Bars label={t("salesWith")} values={weeks.map((w) => ({ key: w.week, value: w.value, title: `${w.week}: ${money(w.value)}` }))} />
          <div className="csg-bars-x"><span>{weeks[0]?.week}</span><span>{weeks[weeks.length - 1]?.week}</span></div>
        </section>
        <section className="csg-card blue">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><CircleDollarSign size={17} /></Ring>{t("cost")}</span>
            <Link href="/sales/discounts-given" className="csg-round" aria-label={t("discountsReport")}><List size={18} color="#fff" /></Link></div>
          <Arc part={month.money_off} whole={Math.max(month.money_off, month.offer_sales + month.money_off)} figure={short(month.money_off)} label={t("moneyOffMonth")} />
          <div className="csg-arc-legend">
            <span><b>{short(month.money_off)}</b><small><i className="dot navy" />{t("moneyOff")}</small></span>
            <span><b>{money(month.free_units)}</b><small><i className="dot white" />{t("freeUnits")}</small></span>
            <span><b>{live.length}</b><small>{t("running")}</small></span>
          </div>
        </section>
      </div>

      <div className={manage && sp.edit ? "csg-pair wide" : ""}>
        <section className="csg-card">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><List size={17} /></Ring>{t("all")}</span>
            <span className="csg-sub">{t("counts", { n: offers.length, live: live.length, planned: offers.filter((o) => o.state === "PLANNED").length })}</span></div>
          {offers.length === 0 ? <p className="csg-fine">{t("none")}</p> : (
            <div className="csg-tablewrap"><table className="csg-table">
              <thead><tr><th>{t("colOffer")}</th><th>{t("colKind")}</th><th>{t("colWho")}</th><th>{t("colDates")}</th><th className="n">{t("colUsed")}</th><th className="n">{t("colGiven")}</th><th>{t("colState")}</th>{manage && <th />}</tr></thead>
              <tbody>{offers.map((o) => (
                <tr key={o.id}>
                  <td><b>{o.name}</b><small>{rule(o)}</small></td>
                  <td><span className="csg-tag rs-kind">{t(`kinds.${o.kind}`)}</span></td>
                  <td>{who(o)}</td><td>{dates(o)}</td>
                  <td className="n">{money(o.used)}</td>
                  <td className="n">{money(o.given)}{o.free_units > 0 && <small>{t("freeN", { n: money(o.free_units) })}</small>}</td>
                  <td>{stateTag(o.state)}</td>
                  {manage && <td className="rs-row-acts"><Link className="csg-link" href={`/sales/promotions?edit=${o.id}#form`}>{t("edit")}</Link><OfferSwitch id={o.id} active={o.is_active} /></td>}
                </tr>))}</tbody>
            </table></div>)}
          <div id="rules" className="rs-notes"><p>{t("ruleOne")}</p><p>{t("ruleMembers")}</p><p>{t("ruleBooks")}</p></div>
        </section>
        {manage && sp.edit && (
          <section className="csg-card" id="form">
            <div className="csg-card-h"><span className="csg-card-t"><Ring><Tag size={17} /></Ring>{editing ? t("editOffer") : t("new")}</span>
              <Link href="/sales/promotions" className="csg-link">{t("cancel")}</Link></div>
            <PromotionForm key={editing?.id ?? "new"} offer={editing} items={items as never} groups={groups as never} tiers={tiers as never} today={todayLocal()} />
          </section>)}
      </div>
    </div>
  );
}
