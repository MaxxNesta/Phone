"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";
import type { DriverCash } from "@/lib/cod";
import type { BoardGoods } from "@/lib/delivery-board";
import { shortDate } from "@/lib/format";
import { PartnerCell } from "./balance-hero";
import { GoodsChips, Paper, plainName } from "./delivery-ui";
import { MoneyInput } from "./money-input";

type Opt = { id: string; label: string };
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * Receive from driver (0233): the cashier ticks the collections the driver is
 * handing in, counts the cash, and it goes from Cash with Drivers into the
 * till. Counted short, the difference stays against the driver.
 */
export function DriverHandinForm({ action, driver, goods, branches, tills, today }: {
  action: (prev: { error?: string; ok?: string } | null, fd: FormData) => Promise<{ error?: string; ok?: string } | null>;
  driver: DriverCash; goods: Record<string, BoardGoods[]>; branches: Opt[]; tills: Opt[]; today: string;
}) {
  const t = useTranslations("driverCash"), g = useTranslations("deliveryBoard");
  const router = useRouter();
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const [round, setRound] = useState(0);
  useEffect(() => { if (state?.ok) { setRound((r) => r + 1); setCounted(null); setTicked({}); router.refresh(); } }, [state, router]);
  const [key] = useState(() => crypto.randomUUID());
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const isTicked = (id: string) => ticked[id] ?? true;
  const chosen = useMemo(() => driver.collections.filter((c) => isTicked(c.id)), [driver, ticked]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = plainName(driver.driver);
  // No collection left: what is owed is an earlier shortage, handed in now.
  const expected = driver.collections.length ? chosen.reduce((s, c) => s + c.amount, 0) : driver.held;
  const [counted, setCounted] = useState<string | null>(null);
  const countedN = counted === null ? expected : Number(counted) || 0;
  const short = Math.round((expected - countedN) * 100) / 100;

  return (
    <form action={formAction} className="dv-handform" key={round}>
      <input type="hidden" name="idempotency_key" value={`${key}-${round}`} />
      <input type="hidden" name="driver_id" value={driver.driverId} />
      <section className="pl-main bal2 dv-list">
        <div className="pl-head"><div><h2>{t("collected", { name })}</h2>{driver.collections.length > 0 && <p>{t("tick")}</p>}</div></div>
        {driver.collections.length === 0 ? (
          <p className="dv-empty">{driver.held > 0.005 ? t("shortOnly", { name, amount: fmt(driver.held) }) : t("nothingYet", { name })}</p>
        ) : (
          <div className="tablewrap">
            <table className="pl-table dv-table dv-took">
              <thead><tr><th className="tight" /><th>{t("colCustomer")}</th><th>{t("colReceipt")}</th><th>{t("colGoods")}</th><th className="r">{t("colAmount")}</th></tr></thead>
              <tbody>
                {driver.collections.map((c) => (
                  <tr key={c.id}>
                    <td className="tight"><input type="checkbox" name="receipt_id" value={c.id} checked={isTicked(c.id)} aria-label={t("handIn", { no: c.no })}
                      onChange={(e) => { setTicked((x) => ({ ...x, [c.id]: e.target.checked })); setCounted(null); }} /></td>
                    <td><PartnerCell id={c.customerId} name={c.customer} code={shortDate(c.date)} /></td>
                    <td className="code"><Link href={`/documents/${c.id}`} className="dv-no">{c.no}</Link>
                      {c.parcelId && <Link href={`/documents/${c.parcelId}`} className="subline">{c.parcelNo}</Link>}</td>
                    <td className="wrap">{c.parcelId ? <GoodsChips goods={goods[c.parcelId] ?? []} t={g} /> : <span className="subline">{c.memo}</span>}</td>
                    <td className="r"><b>{fmt(c.amount)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {driver.held > 0.005 && (
        <Paper label={t("cashFrom", { name })} foot={<button type="submit" className="dv-go" disabled={pending || countedN <= 0}>{pending ? t("posting") : t("receive", { amount: fmt(countedN) })}</button>}>
          <small>{t("cashFrom", { name })}</small>
          <MoneyInput id="counted" className="dv-count" name="counted" min="0" value={counted ?? String(expected)} aria-label={t("counted")}
            onChange={(e) => setCounted(e.target.value)} />
          {state?.error && <div className="alert">{state.error}</div>}
          <ul>
            {driver.collections.length > 0 && <li><span>{t("ticked", { n: chosen.length, all: driver.collections.length })}</span><span>{fmt(expected)}</span></li>}
            <li className={short > 0.005 ? "bad" : ""}><span>{short > 0.005 ? t("short", { name }) : short < -0.005 ? t("over") : t("exact")}</span><span>{fmt(Math.abs(short))}</span></li>
          </ul>
          <hr />
          <label className="dv-line"><span>{t("into")}</span>
            <select name="till_account_id" defaultValue={tills[0]?.id ?? ""} required>{tills.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
          {/* Where the collections were taken, so the cash lands in that branch's till. */}
          <label className="dv-line"><span>{t("branch")}</span>
            <select name="location_id" required={branches.length > 1}
              defaultValue={branches.length === 1 ? branches[0].id : branches.find((b) => b.id === driver.collections[0]?.branchId)?.id ?? ""}>
              {branches.length > 1 && <option value="" data-hint>{t("chooseBranch")}</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select></label>
          <label className="dv-line"><span>{t("date")}</span><input name="doc_date" type="date" defaultValue={today} max={today} required /></label>
          <label className="dv-line"><span>{t("note")}</span><input name="memo" type="text" placeholder={t("optional")} /></label>
        </Paper>
      )}
    </form>
  );
}
