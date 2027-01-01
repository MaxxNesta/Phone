import Link from "next/link";
import { Users, TrendingUp, Star, PieChart, Settings2 } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { membersSpace } from "@/lib/retail-data";
import { reviewTiers, loyaltySetting } from "@/lib/members";
import { TierEditor, LoyaltyForm, TierPick, ReviewNow } from "@/components/member-forms";
import { Ring, Dial, Arc, Bars, TONES, money, short } from "@/components/space-bits";

export async function generateMetadata() {
  return { title: (await getTranslations("members"))("title") };
}

const FILTERS = ["all", "near", "idle"] as const;

/**
 * Members (0271): card holders, their tier by the last 12 months' spending,
 * their points, and the tier rules. Tiers are checked on the 1st of each
 * month, the first time anything asks; "Check tiers now" runs it at once.
 */
export default async function MembersPage({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const user = await requirePermission("sales.view");
  const t = await getTranslations("members");
  const co = user.companyId;
  await reviewTiers(co);
  const sp = await searchParams;
  const f = (FILTERS as readonly string[]).includes(sp.f ?? "") ? sp.f! : "all";
  const [space, setting, levels] = await Promise.all([
    membersSpace(co), loyaltySetting(co),
    sql`select id, name from price_level where company_id = ${co} and branch_id is null order by sort_order, name`,
  ]);
  const manage = can(user, "discount.unlimited");
  const { tiers, members, month, months, year } = space;
  const active = tiers.filter((x) => x.is_active);
  const owed = members.reduce((s, m) => s + m.points, 0);
  const bought = members.filter((m) => m.spent > 0).length;
  const idleBefore = new Date(Date.now() - 182 * 864e5).toISOString().slice(0, 10);
  const q = (sp.q ?? "").trim().toLowerCase();
  const shown = members.filter((m) => (f === "near" ? m.next_at != null && m.next_at - m.spent <= m.next_at * 0.2
    : f === "idle" ? !m.last_visit || m.last_visit < idleBefore : true))
    .filter((m) => !q || `${m.name} ${m.card} ${m.code}`.toLowerCase().includes(q));
  const cur = months[months.length - 1] ?? { earned: 0, spent: 0, lapsed: 0 };
  const pv = setting.pointValue;
  const rule = (x: (typeof tiers)[number]) => [
    Number(x.min_spend) > 0 ? t("ruleSpend", { amount: short(Number(x.min_spend)) }) : t("ruleAny"),
    Number(x.discount_pct) > 0 ? t("ruleOff", { pct: Number(x.discount_pct) }) : null,
    x.price_level ? t("ruleLevel", { name: x.price_level }) : null,
    Number(x.points_per_1000) > 0 ? t("rulePoints", { n: Number(x.points_per_1000) }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="csg">
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts">
          {manage && <a href="#rules" className="csg-pill ghost">{t("tierRules")}</a>}
          {manage && <ReviewNow />}
          <Link href="/partners/new?role=customer" className="csg-pill">+ {t("newMember")}</Link>
        </div>
      </header>

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Users size={17} /></Ring><span>{t("members")}</span></div><b>{money(members.length)}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><TrendingUp size={17} /></Ring><span>{t("bought12")}</span></div>
          <b>{money(bought)}<small>{members.length ? `${Math.round((bought / members.length) * 100)}%` : ""}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Star size={17} /></Ring><span>{t("pointsOwed")}</span></div><b>{short(owed)}<small>MMK</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><PieChart size={17} /></Ring><span>{t("share")}</span></div>
          <b>{month.all_sales ? Math.round((month.member_sales / month.all_sales) * 100) : 0}<small>{t("pctMonth")}</small></b></div>
      </section>

      <section className="csg-band" aria-label={t("tiers")}>
        <div className="csg-band-h">
          <span className="csg-band-t"><Ring><Star size={17} /></Ring>{t("tiers")}</span>
          <span className="csg-band-n"><b>{money(members.length)}</b> {t("membersWord")}</span>
        </div>
        <div className="csg-dials">{active.map((x, i) => {
          const n = members.filter((m) => m.tier_id === x.id).length;
          const pct = members.length ? Math.round((n / members.length) * 100) : 0;
          return (
            <div key={x.id as string} className="csg-dcard"><span className="csg-dpct">{pct}<small>%</small></span><Dial pct={pct} color={TONES[i % TONES.length]} />
              <span className="csg-dname">{t("tierCount", { name: x.name as string, n })}</span><span className="csg-dsub">{rule(x)}</span></div>);
        })}</div>
      </section>

      <div className="csg-pair">
        <section className="csg-card yellow">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Star size={17} /></Ring>{t("pointsMonth")}</span></div>
          <div className="csg-rev"><div><small>{t("earnedWorth")}</small><b>{money(cur.earned)}<i> MMK</i></b></div>
            <dl><dt>{t("spentAtTill")}</dt><dd>{money(cur.spent)}</dd><dt>{t("lapsed")}</dt><dd>{money(cur.lapsed)}</dd></dl></div>
          <Bars label={t("pointsMonth")} dotted={1} values={months.map((m) => ({ key: m.month, value: m.earned, title: `${m.month.slice(0, 7)}: ${money(m.earned)}` }))} />
          <div className="csg-bars-x"><span>{months[0]?.month.slice(0, 7)}</span><span>{months[months.length - 1]?.month.slice(0, 7)}</span></div>
        </section>
        <section className="csg-card blue">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Star size={17} /></Ring>{t("stillOwe")}</span></div>
          <Arc part={owed} whole={Math.max(owed, year.earned)} figure={short(owed)} label={t("owedInPoints")} />
          <div className="csg-arc-legend">
            <span><b>{short(year.earned)}</b><small>{t("earnedYear")}</small></span>
            <span><b>{short(year.used)}</b><small>{t("usedYear")}</small></span>
            <span><b>{pv === 1 ? "1" : pv}</b><small>{t("perPoint")}</small></span>
          </div>
          <p className="csg-fine rs-ink c">{t("liabilityNote", { m: setting.lapseMonths })}</p>
        </section>
      </div>

      <section className="csg-card">
        <div className="csg-card-h">
          <span className="csg-card-t"><Ring><Users size={17} /></Ring>{t("members")}</span>
          <nav className="rs-filter" aria-label={t("show")}>
            {FILTERS.map((k) => <Link key={k} href={`/sales/members${k === "all" ? "" : `?f=${k}`}`} className={f === k ? "on" : ""} aria-current={f === k ? "page" : undefined}>{t(`f.${k}`)}</Link>)}
          </nav>
          <form className="rs-check" role="search"><input type="hidden" name="f" value={f === "all" ? "" : f} /><input name="q" defaultValue={sp.q ?? ""} placeholder={t("search")} aria-label={t("search")} /></form>
        </div>
        {members.length === 0 ? <p className="csg-fine">{t("noMembers")}</p> : (
          <div className="csg-tablewrap"><table className="csg-table">
            <thead><tr><th>{t("colMember")}</th><th>{t("colTier")}</th><th className="n">{t("colSpent")}</th><th>{t("colNext")}</th><th className="n">{t("colPoints")}</th><th className="n">{t("colLast")}</th></tr></thead>
            <tbody>{shown.slice(0, 300).map((m) => (
              <tr key={m.id}>
                <td><b><Link href={`/partners/${m.id}`}>{m.name}</Link></b><small>{t("card", { card: m.card })}</small></td>
                <td>{manage ? <TierPick partnerId={m.id} tierId={m.tier_id} locked={m.locked} tiers={active.map((x) => ({ id: x.id as string, name: x.name as string }))} />
                  : <span className="csg-tag rs-tier-tag">{m.tier}</span>}
                  {manage && <small>{m.locked ? t("keptByHand", { name: m.tier ?? "" }) : m.tier}</small>}</td>
                <td className="n">{money(m.spent)}</td>
                <td>{m.next_at != null ? <><span className="csg-split"><i style={{ width: `${Math.min(100, (m.spent / m.next_at) * 100)}%` }} /></span>
                  <small>{t("toNext", { amount: short(m.next_at - m.spent), name: m.next_name ?? "" })}</small></> : <small>{t("top")}</small>}</td>
                <td className="n">{money(m.points / pv)}</td>
                <td className="n">{m.last_visit ?? "—"}</td>
              </tr>))}</tbody>
          </table></div>)}
      </section>

      {manage && (
        <section className="csg-card" id="rules">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Settings2 size={17} /></Ring>{t("tierRules")}</span><span className="csg-sub">{t("rulesSub")}</span></div>
          {tiers.map((x) => <TierEditor key={x.id as string} tier={x as never} levels={levels as never} />)}
          <details><summary className="csg-link">+ {t("addTier")}</summary><TierEditor tier={null} levels={levels as never} /></details>
          <div className="csg-card-h"><span className="csg-card-t">{t("pointsRule")}</span></div>
          <LoyaltyForm pointValue={setting.pointValue} lapseMonths={setting.lapseMonths} />
          <div className="rs-notes"><p>{t("noteMember")}</p><p>{t("noteBooks")}</p></div>
        </section>)}
    </div>
  );
}
