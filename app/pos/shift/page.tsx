import { Fragment } from "react";
import Link from "next/link";
import { Clock, Receipt, TrendingUp, Banknote, Wallet, History } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { onlyMyLocations } from "@/lib/branch-scope";
import { shiftReport, pastShifts, GAP_NEEDS_MANAGER } from "@/lib/till-shift";
import { ShiftCount } from "@/components/shift-count";
import { PrintButton } from "@/components/print-button";
import { Ring, Dial, TONES, money, short } from "@/components/space-bits";

export async function generateMetadata() {
  return { title: (await getTranslations("tillShift"))("title") };
}

const hhmm = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Yangon", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });

/**
 * Shift close and Z report (0271), in the owner's space style: what the
 * shift took and how, the drawer count against what the ledger expects, the
 * report so far, and the closes before it.
 */
export default async function ShiftPage({ searchParams }: { searchParams: Promise<{ loc?: string }> }) {
  const user = await requirePermission("pos.sell");
  const t = await getTranslations("tillShift");
  const co = user.companyId;
  const all = await sql`
    select l.id, l.name, p.name as branch from location l left join location p on p.id = l.parent_id
     where l.company_id = ${co} and l.is_stock_location and l.is_active and not l.is_quarantine and not l.is_transit
     order by l.code`;
  const mine = (await onlyMyLocations(all as unknown as { id: string }[])) as unknown as { id: string; name: string; branch: string | null }[];
  const sp = await searchParams;
  const here = mine.find((l) => l.id === sp.loc) ?? mine[0];
  if (!here) return <div className="csg"><section className="csg-card csg-empty"><b>{t("noTill")}</b></section></div>;

  let z: Awaited<ReturnType<typeof shiftReport>>;
  try { z = await shiftReport(sql, co, here.id); }
  catch (e) { return <div className="csg"><section className="csg-card csg-empty"><b>{t("title")}</b><p>{e instanceof Error ? e.message : String(e)}</p></section></div>; }
  const [past, accounts] = await Promise.all([
    pastShifts(co, here.id),
    sql`select id, code, name from account where company_id = ${co} and is_cash_account and is_postable and is_active and id <> ${z.accountId} order by code`,
  ]);
  const taken = z.takings.reduce((s, x) => s + x.amount, 0);

  return (
    <div className="csg rs-print">
      <header className="csg-head">
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts rs-noprint">
          {mine.length > 1 && (
            <form className="rs-loc">
              <select name="loc" defaultValue={here.id} aria-label={t("till")}>{mine.map((l) => <option key={l.id} value={l.id}>{l.branch ? `${l.branch} · ${l.name}` : l.name}</option>)}</select>
              <button type="submit" className="csg-pill ghost sm">{t("show")}</button>
            </form>
          )}
          <a href="#past" className="csg-pill ghost">{t("past")}</a>
          <PrintButton className="csg-pill" label={t("printZ")} />
        </div>
      </header>

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Clock size={17} /></Ring><span>{t("openSince")}</span></div><b className="rs-time">{hhmm(z.from)}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Receipt size={17} /></Ring><span>{t("bills")}</span></div><b>{money(z.bills)}{z.returnsCount > 0 && <small>{t("returnsN", { n: z.returnsCount })}</small>}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><TrendingUp size={17} /></Ring><span>{t("takings")}</span></div><b>{short(taken)}<small>MMK</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Banknote size={17} /></Ring><span>{t("expected")}</span></div><b>{short(z.expected)}<small>MMK</small></b></div>
      </section>

      <section className="csg-band" aria-label={t("byMethod")}>
        <div className="csg-band-h">
          <span className="csg-band-t"><Ring><Wallet size={17} /></Ring>{t("byMethod")}</span>
          <span className="csg-band-n"><b>{short(taken)}</b> MMK</span>
        </div>
        {z.takings.length === 0 ? <p className="csg-fine light">{t("nothingYet")}</p> : (
          <div className="csg-dials">
            {z.takings.map((m, i) => {
              const pct = taken > 0 ? Math.round((m.amount / taken) * 100) : 0;
              return (
                <div key={m.name} className="csg-dcard">
                  <span className="csg-dpct">{pct}<small>%</small></span>
                  <Dial pct={pct} color={TONES[i % TONES.length]} />
                  <span className="csg-dname">{m.name}</span>
                  <span className="csg-dsub">{t("methodSub", { amount: money(m.amount), n: m.bills })}</span>
                </div>);
            })}
          </div>)}
      </section>

      <div className="rs-noprint">
        <ShiftCount locationId={here.id} expected={z.expected} floatIn={z.floatIn} cashIn={z.cashIn} cashOut={z.cashOut}
          accounts={accounts as never} threshold={GAP_NEEDS_MANAGER} isManager={can(user, "discount.unlimited")} />
      </div>

      <section className="csg-card rs-z">
        <div>
          <div className="csg-card-h"><span className="csg-card-t"><Ring><Receipt size={17} /></Ring>{t("zReport")}</span><span className="csg-sub">{t("zSince", { from: hhmm(z.from) })}</span></div>
          <dl className="rs-zl">
            <dt>{t("gross")}</dt><dd>{money(z.gross)}</dd>
            <dt>{t("discounts")}</dt><dd>−{money(z.discounts)}</dd>
            <dt><b>{t("net")}</b></dt><dd><b>{money(z.net)}</b></dd>
            {z.tax > 0 && <><dt>{t("tax")}</dt><dd>{money(z.tax)}</dd></>}
            <dt>{t("returns", { n: z.returnsCount })}</dt><dd>{z.returns ? `−${money(z.returns)}` : "0"}</dd>
            <dt>{t("refunds")}</dt><dd>{z.refunds ? `−${money(z.refunds)}` : "0"}</dd>
            {z.takings.map((m) => <Fragment key={m.name}><dt>{t("paidBy", { name: m.name })}</dt><dd>{money(m.amount)}</dd></Fragment>)}
            <dt>{t("giftCardsSold")}</dt><dd>{money(z.giftCardsSold)}</dd>
            <dt>{t("averageBill")}</dt><dd>{z.bills ? money(z.net / z.bills) : "0"}</dd>
            <dt>{t("cashExpected")}</dt><dd>{money(z.expected)}</dd>
          </dl>
        </div>
        <div id="past" className="rs-noprint">
          <div className="csg-card-h"><span className="csg-card-t"><Ring><History size={17} /></Ring>{t("past")}</span></div>
          {past.length === 0 ? <p className="csg-fine">{t("noPast")}</p> : (
            <div className="csg-tablewrap"><table className="csg-table">
              <thead><tr><th>{t("colShift")}</th><th>{t("colCashier")}</th><th className="n">{t("colNet")}</th><th className="n">{t("colGap")}</th></tr></thead>
              <tbody>{past.map((s) => (
                <tr key={s.id}><td><b>{s.closed}</b><small>{t("from", { at: s.opened })}</small></td><td>{s.cashier ?? "—"}{s.note && <small>{s.note}</small>}</td>
                  <td className="n">{money(s.net ?? 0)}</td>
                  <td className="n"><span className={`csg-tag ${Math.abs(s.gap) > 0.5 ? "rs-short" : "rs-ok"}`}>{s.gap > 0 ? "+" : s.gap < 0 ? "−" : ""}{money(Math.abs(s.gap))}</span></td></tr>))}</tbody>
            </table></div>)}
        </div>
      </section>
      <p className="csg-fine c rs-noprint"><Link href="/pos">{t("backToTill")}</Link></p>
    </div>
  );
}
