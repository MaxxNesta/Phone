import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { onlyMyLocations, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { codCouriers } from "@/lib/cod-couriers";
import { deliveryBoard, whenOf } from "@/lib/delivery-board";
import { boardTools } from "@/lib/delivery-tools";
import { money, shortDate } from "@/lib/db";
import { RollNumber } from "@/components/roll-number";
import { cashWaiting } from "@/lib/cash-waiting";
import { CashLost } from "@/components/cash-lost";
import { HelpHint } from "@/components/help-hint";
import { Face, Paper, plainName } from "@/components/delivery-ui";
import { ParcelTable } from "@/components/parcel-table";
import { RoadCard } from "@/components/road-card";

export async function generateMetadata() {
  const t = await getTranslations("courierBoard");
  return { title: t("title") };
}

/** Courier companies carrying cash on delivery: what each carries, holds and has paid in (Delivery menu). */
export default async function CodCouriers({ searchParams }: { searchParams: Promise<{ courier?: string }> }) {
  const user = await requirePermission("sales.view");
  const [t, b, { courier }, seen, tools] = await Promise.all([getTranslations("courierBoard"), getTranslations("deliveryBoard"), searchParams, seenLocations(), boardTools(user)]);
  const monthAgo = new Date(Date.parse(tools.today) - 30 * 86400000).toISOString().slice(0, 10);
  const [couriers, rows, branches, late] = await Promise.all([codCouriers(user.companyId, seen), deliveryBoard(user.companyId, seen, { since: monthAgo, couriersOnly: true }),
    getBranches(user.companyId).then((x) => onlyMyLocations(x as unknown as { id: string; code: string; name: string }[])), cashWaiting(user.companyId)]);
  const chosen = couriers.find((c) => c.id === courier) ?? couriers[0];
  const held = couriers.reduce((s, c) => s + c.held, 0), out = couriers.reduce((s, c) => s + c.outCount, 0);
  const plain = (c: { name: string }) => plainName(c.name);
  const since = (id: string) => late.couriers.find((l) => l.id === id)?.since;
  return (
    <div className="dv">
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{t("lead", { held: money(held), out })}</span>
          <h1>{t("title")}</h1><HelpHint label={t("title")}>{t("help")}</HelpHint>
        </div>
        <span className="iv-head-acts">
          <Link href="/sales/deliver/carriers" className="pl-ghost ci-btn">{t("manage")}</Link>
          {tools.canPost && <Link href="/receivables/couriers/pay" className="pl-export">{t("payIn")}</Link>}
        </span>
      </div>
      {!chosen ? <section className="dv-card dv-none"><p>{t("noCourier")}</p></section> : (
        <div className="dv-top">
          <section className="dv-card">
            <h2>{t.rich("held", { n: () => <RollNumber value={money(held)} /> })}</h2>
            <p>{t("heldSub")}</p>
            <nav className="dv-people" aria-label={t("title")}>
              {couriers.map((c) => (
                <Link key={c.id} href={`/receivables/couriers?courier=${c.id}`} scroll={false} className={c === chosen ? "on" : ""} aria-current={c === chosen ? "true" : undefined}>
                  <Face name={c.name} courier />
                  <span><b>{plain(c)}</b><small>{t("nOut", { n: c.outCount })}</small>
                    {since(c.id) && <em className="dv-since">{t("since", { date: shortDate(since(c.id)) })}</em>}</span>
                  <strong><RollNumber value={money(c.held)} /></strong>
                </Link>
              ))}
            </nav>
            {tools.canWriteOff && chosen.held > 0.005 && <div className="dv-lost"><CashLost key={`${chosen.id}-${chosen.held}`} kind="COURIER" id={chosen.id} name={chosen.name} held={chosen.held} today={tools.today}
              branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))} /></div>}
          </section>
          <RoadCard rows={rows} today={tools.today} nowMin={whenOf(new Date()).min} t={b} />
          <Paper label={plain(chosen)} foot={tools.canPost && (chosen.held > 0.005 || chosen.outCount > 0)
            ? <Link href={`/receivables/couriers/pay?courier=${chosen.id}`} className="dv-go">{t("receiveFrom", { name: plain(chosen) })}</Link> : undefined}>
            <small><Link href={`/partners/${chosen.id}`}>{plain(chosen)}</Link></small>
            <strong className="dv-big">{money(chosen.held)}</strong>
            <ul>
              <li><span>{t("collectedNot")}</span><span>{money(chosen.held)}</span></li>
              <li><span>{t("onRoad")}</span><span>{money(chosen.out)}</span></li>
            </ul>
            <hr />
            <ul className="sum"><li><span>{t("paidIn")}</span><span>{money(chosen.remitted)}</span></li></ul>
            <p>{chosen.lastRemitted ? t("lastPaid", { date: shortDate(chosen.lastRemitted) }) : t("neverPaid")}</p>
            <p>{chosen.feeMode === "BILLED" ? t("feeBilled") : t("feeKept")}</p>
          </Paper>
        </div>
      )}
      {/* A courier chosen above narrows the list to its parcels. */}
      <ParcelTable key={courier ?? "all"} rows={rows} tools={tools} title={t("list")} sub={t("listSub")} carrier={courier && chosen ? chosen.name : undefined} />
    </div>
  );
}
