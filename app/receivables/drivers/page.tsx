import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { onlyMyLocations, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { collectTotal, driverHandins, driversCash, openParcels } from "@/lib/cod";
import { goodsChips } from "@/lib/delivery-board";
import { boardTools } from "@/lib/delivery-tools";
import { receiveFromDriverAction } from "@/lib/cod-actions";
import { money } from "@/lib/db";
import { shortDate } from "@/lib/format";
import { HelpHint } from "@/components/help-hint";
import { Face, plainName } from "@/components/delivery-ui";
import { RollNumber } from "@/components/roll-number";
import { cashWaiting } from "@/lib/cash-waiting";
import { CashLost } from "@/components/cash-lost";
import { DriverHandinForm } from "@/components/driver-handin-form";
import { HandinHistory } from "@/components/handin-history";

export async function generateMetadata() {
  const t = await getTranslations("driverCash");
  return { title: t("title") };
}

/** Cash collected at the door, under each driver until the office counts it in. */
export default async function DriverCashPage({ searchParams }: { searchParams: Promise<{ driver?: string }> }) {
  const user = await requirePermission("sales.post");
  const [t, { driver }, seen] = await Promise.all([getTranslations("driverCash"), searchParams, seenLocations()]);
  const [holding, parcels, branches, tools, history, late] = await Promise.all([
    driversCash(user.companyId, undefined, seen), openParcels(user.companyId, null, seen),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    boardTools(user), driverHandins(user.companyId, seen), cashWaiting(user.companyId),
  ]);
  const out = parcels.filter((p) => p.cod && p.collector?.kind === "DRIVER" && p.state !== "REFUSED");
  // Drivers with cash first, then those still out with parcels to collect.
  const drivers = [...holding, ...tools.drivers.filter((d) => !holding.some((h) => h.driverId === d.id) && out.some((p) => p.collector!.id === d.id))
    .map((d) => ({ driverId: d.id, driver: d.name, held: 0, collections: [] }))]
    .map((d) => { const mine = out.filter((p) => p.collector!.id === d.driverId); return { ...d, out: mine.length, toCollect: collectTotal(mine) }; });
  const chosen = drivers.find((d) => d.driverId === driver) ?? drivers[0];
  const goods = Object.fromEntries(await goodsChips(chosen?.collections.flatMap((c) => (c.parcelId ? [c.parcelId] : [])) ?? []));
  const held = holding.reduce((s, d) => s + d.held, 0), open = holding.reduce((s, d) => s + d.collections.length, 0);
  const since = (id: string) => late.drivers.find((l) => l.id === id)?.since;
  return (
    <div className="dv">
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{holding.length ? t("lead", { amount: money(held), n: holding.length, c: open }) : t("leadNone")}</span>
          <h1>{t("title")}</h1><HelpHint label={t("title")}>{t("help")}</HelpHint>
        </div>
        <span className="iv-head-acts">
          <Link href="/sales/deliver/parcels" className="pl-ghost ci-btn">{t("parcelsOut")}</Link>
          {/* The driver list is shared with Logistics trips, but COD needs it without that add-on. */}
          <Link href="/logistics/drivers" className="pl-ghost ci-btn">{t("manage")}</Link>
        </span>
      </div>

      {!chosen ? <section className="dv-card dv-none"><p>{t("nobody")}</p></section> : (
        <div className="dv-hand">
          <section className="dv-card">
            <h2>{t.rich("withDrivers", { n: () => <RollNumber value={money(held)} /> })}</h2>
            <p>{t("pick")}</p>
            <nav className="dv-people" aria-label={t("pick")}>
              {drivers.map((d) => (
                <Link key={d.driverId} href={`/receivables/drivers?driver=${d.driverId}`} scroll={false} className={d === chosen ? "on" : ""} aria-current={d === chosen ? "true" : undefined}>
                  <Face name={d.driver} />
                  <span><b>{plainName(d.driver)}</b>
                    <small>{d.held > 0.005 || !d.out ? t("nCollections", { n: d.collections.length }) : null}{d.held > 0.005 && d.out ? " · " : ""}{d.out ? t("stillOut", { n: d.out, amount: money(d.toCollect) }) : null}</small>
                    {since(d.driverId) && <em className="dv-since">{t("since", { date: shortDate(since(d.driverId)) })}</em>}</span>
                  <strong><RollNumber value={money(d.held)} /></strong>
                </Link>
              ))}
            </nav>
            {tools.canWriteOff && chosen.held > 0.005 && <div className="dv-lost"><CashLost key={`${chosen.driverId}-${chosen.held}`} kind="DRIVER" id={chosen.driverId} name={chosen.driver} held={chosen.held} today={tools.today}
              collections={chosen.collections} branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))} /></div>}
          </section>
          <DriverHandinForm key={chosen.driverId} action={receiveFromDriverAction} driver={chosen} goods={goods}
            branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))} tills={tools.tills} today={tools.today} />
        </div>
      )}
      <HandinHistory rows={history} />
    </div>
  );
}
