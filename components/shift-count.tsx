"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { Banknote, Scale } from "lucide-react";
import { useTranslations } from "next-intl";
import { closeShiftAction } from "@/lib/retail-actions";
import { useNotice } from "@/components/toast";
import { tillUnsent, QUEUE_EVENT } from "@/lib/till-store";
import { Ring, Arc, money, short } from "./space-bits";
import { MoneyInput } from "./money-input";

const NOTES = [10000, 5000, 1000, 500, 200, 100, 50];

/**
 * Counting the drawer at a shift close (0271): notes by how many, the gap
 * against what the ledger expects, why, and what leaves the drawer. The
 * server works the expected figure out again when it closes; this is the
 * cashier's view of it while they count.
 */
export function ShiftCount({ locationId, expected, floatIn, cashIn, cashOut, accounts, threshold, isManager }: {
  locationId: string; expected: number; floatIn: number; cashIn: number; cashOut: number;
  accounts: { id: string; code: string; name: string }[]; threshold: number; isManager: boolean;
}) {
  const t = useTranslations("tillShift");
  const [state, action, pending] = useActionState(closeShiftAction, null);
  useNotice(state);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [out, setOut] = useState("");
  const counted = useMemo(() => NOTES.reduce((s, n) => s + n * Math.max(0, Math.floor(Number(counts[n]) || 0)), 0), [counts]);
  const gap = counted - expected;
  const big = Math.abs(gap) > threshold && !isManager;
  // Sales on this computer the server has not got are not in the expected
  // cash yet: the shift closes once they are sent (offline till, 2026-12-15).
  const [unsent, setUnsent] = useState(0);
  useEffect(() => {
    const look = () => void tillUnsent().then(setUnsent);
    look();
    const every = setInterval(look, 5000);
    addEventListener(QUEUE_EVENT, look);
    return () => { clearInterval(every); removeEventListener(QUEUE_EVENT, look); };
  }, []);

  return (
    <form action={action} className="csg-pair">
      <input type="hidden" name="location_id" value={locationId} />
      <section className="csg-card yellow">
        <div className="csg-card-h"><span className="csg-card-t"><Ring><Banknote size={17} /></Ring>{t("count")}</span><span className="csg-sub rs-ink">{t("countHint")}</span></div>
        <div className="rs-count">
          <span className="rs-h">{t("note")}</span><span className="rs-h">{t("howMany")}</span><span className="rs-h n">{t("amount")}</span>
          {NOTES.map((n) => (
            <div key={n} className="rs-count-row">
              <label htmlFor={`n${n}`}>{money(n)}</label>
              <input id={`n${n}`} name={`n${n}`} type="number" inputMode="numeric" min={0} step={1} value={counts[n] ?? ""} placeholder="0"
                onChange={(e) => setCounts((c) => ({ ...c, [n]: e.target.value }))} />
              <span className="n">{money(n * Math.max(0, Math.floor(Number(counts[n]) || 0)))}</span>
            </div>
          ))}
        </div>
        <div className="rs-total"><span>{t("counted")}</span><b>{money(counted)}<i> MMK</i></b></div>
      </section>

      <section className="csg-card blue">
        <div className="csg-card-h"><span className="csg-card-t"><Ring><Scale size={17} /></Ring>{t("against")}</span></div>
        <Arc part={counted} whole={expected} figure={gap === 0 ? "0" : `${gap > 0 ? "+" : "−"}${money(Math.abs(gap))}`}
          label={gap === 0 ? t("matches") : gap > 0 ? t("over") : t("short")} />
        <div className="csg-arc-legend">
          <span><b>{short(floatIn)}</b><small>{t("floatIn")}</small></span>
          <span><b>{cashIn ? `+${short(cashIn)}` : "0"}</b><small>{t("cashIn")}</small></span>
          <span><b>{cashOut ? `−${short(cashOut)}` : "0"}</b><small>{t("cashOut")}</small></span>
        </div>
        <p className="csg-fine rs-ink c">{t("expectedIs", { amount: money(expected) })}</p>
        {gap !== 0 && (
          <label className="csg-f2 rs-ink">{t("why")}
            <input name="note" required maxLength={300} placeholder={t("whyHint")} />
          </label>
        )}
        <div className="csg-row2">
          <label className="csg-f2 rs-ink">{t("takeOut")}
            <MoneyInput name="take_out" min={0} value={out} onChange={(e) => setOut(e.target.value)} placeholder="0" />
          </label>
          <label className="csg-f2 rs-ink">{t("takeOutTo")}
            <select name="take_out_account" required={Number(out) > 0} defaultValue="">
              <option value="">—</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
            </select>
          </label>
        </div>
        <p className="csg-fine rs-ink">{t("leftIn", { amount: money(Math.max(0, counted - (Number(out) || 0))) })}</p>
        {big && <p className="rs-warn" role="status">{t("needsManager", { amount: money(threshold) })}</p>}
        {unsent > 0 && <p className="rs-warn" role="status">{t("waitSales", { n: unsent })}</p>}
        <button type="submit" className="csg-pill wide" disabled={pending || big || counted === 0 || unsent > 0}>{pending ? t("closing") : t("close")}</button>
      </section>
    </form>
  );
}
