"use client";

import { useActionState, useMemo, useState } from "react";
import Link from "next/link";
import { Building2, CalendarDays, Hash, StickyNote, Truck, Wallet } from "lucide-react";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { collectTotal } from "@/lib/cod-collect";
import { MoneyInput } from "./money-input";

type Parcel = { id: string; courierId: string; no: string; invoiceNo: string; date: string; customer: string;
  invoiceId: string; goods: number; extras: number; deposit: number; note: string; branchId: string | null };
type Opt = { id: string; label: string };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * A courier pays in the cash on delivery it collected (0232), the same sheet
 * as paying a courier for carriage inward. What it already holds comes in
 * with it; any parcel ticked is marked collected in the same step. The fee
 * it kept back is Carriage Outward.
 */
export function CodRemitForm({ action, couriers, parcels, branches, accounts, initialCourierId, today }: {
  action: (prev: { error?: string } | null, fd: FormData) => Promise<{ error?: string } | null>;
  couriers: { id: string; name: string; held: number; feeMode: "DEDUCTED" | "BILLED" }[];
  parcels: Parcel[]; branches: Opt[]; accounts: Opt[]; initialCourierId?: string; today: string;
}) {
  const t = useTranslations("codRemitForm");
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const [courierId, setCourierId] = useState(couriers.some((c) => c.id === initialCourierId) ? initialCourierId! : couriers[0]?.id ?? "");
  const courier = couriers.find((c) => c.id === courierId);
  const mine = useMemo(() => parcels.filter((p) => p.courierId === courierId), [parcels, courierId]);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [fee, setFee] = useState("");
  // How this courier charges, from its record; staff may say otherwise for this one settlement.
  const [feeMode, setFeeMode] = useState<"DEDUCTED" | "BILLED">(courier?.feeMode ?? "DEDUCTED");
  const [received, setReceived] = useState<string | null>(null);
  const [attempt] = useState(() => crypto.randomUUID());

  const held = courier?.held ?? 0;
  // Each invoice's deposit and charge once, however many of its parcels are ticked.
  const collecting = collectTotal(mine.filter((p) => ticked[p.id]));
  const due = held + collecting;
  const feeN = feeMode === "BILLED" ? 0 : Number(fee) || 0;
  // What arrived: everything due less the fee, unless typed otherwise.
  const receivedN = received === null ? Math.max(0, due - feeN) : Number(received) || 0;
  const left = Math.round((due - receivedN - feeN) * 100) / 100;

  return (
    <form action={formAction} className="form wide docsheet">
      <input type="hidden" name="idempotency_key" value={attempt} />
      {state?.error && <div className="alert">{state.error}</div>}
      <div className="card doc-info">
        <div className="card-head"><h2>{t("details")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="courier_id"><Truck size={13} aria-hidden="true" />{t("courier")}</label>
              <select id="courier_id" name="courier_id" value={courierId} required
                onChange={(e) => { setCourierId(e.target.value); setTicked({}); setReceived(null); setFee("");
                  setFeeMode(couriers.find((c) => c.id === e.target.value)?.feeMode ?? "DEDUCTED"); }}>
                {couriers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.held > 0 ? t("holds", { amount: fmt(c.held) }) : ""}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{t("date")}</label>
              <input id="doc_date" name="doc_date" type="date" defaultValue={today} max={today} required />
            </div>
            <div className="field">
              <label htmlFor="location_id"><Building2 size={13} aria-hidden="true" />{t("branch")}</label>
              {/* The branch its parcels were sold from, so the money lands where the sale did. */}
              <select key={courierId} id="location_id" name="location_id" required={branches.length > 1}
                defaultValue={branches.length === 1 ? branches[0].id
                  : branches.find((b) => b.id === mine[0]?.branchId)?.id ?? ""}>
                {branches.length > 1 && <option value="" data-hint>{t("chooseBranch")}</option>}
                {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="money_account_id"><Wallet size={13} aria-hidden="true" />{t("paidInto")}</label>
              <select id="money_account_id" name="money_account_id" defaultValue={accounts[0]?.id ?? ""} required>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{t("reference")}</label>
              <input id="reference" name="reference" type="text" placeholder={t("referencePlaceholder")} />
            </div>
          </div>
          <div className="doc-info-foot">
            <details className="moredetails">
              <summary>{t("additional")} <span className="page-sub">{t("noteHint")}</span></summary>
              <div className="row">
                <div className="field span-2">
                  <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{t("note")}</label>
                  <input id="memo" name="memo" type="text" placeholder={t("notePlaceholder")} />
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>{t("parcelsWith", { name: courier?.name ?? t("theCourier") })}</h2>
          <span className="page-sub">{t("tickHint")}</span>
        </div>
        {mine.length === 0 ? (
          <div className="card-body"><p className="page-sub">{t("noParcels")}</p></div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead><tr><th className="tight" /><th>{t("colDate")}</th><th>{t("colParcel")}</th><th>{t("colCustomer")}</th><th className="r">{t("colToCollect")}</th></tr></thead>
              <tbody>
                {mine.map((p) => (
                  <tr key={p.id}>
                    <td className="tight"><input type="checkbox" name="parcel_id" value={p.id} checked={!!ticked[p.id]} aria-label={t("collected", { no: p.no })}
                      onChange={(e) => { setTicked((m) => ({ ...m, [p.id]: e.target.checked })); setReceived(null); }} /></td>
                    <td>{p.date}</td>
                    <td className="code"><Link href={`/documents/${p.id}`} target="_blank" style={{ color: "var(--link)" }}>{p.no}</Link><div className="subline">{p.invoiceNo}</div></td>
                    <td>{p.customer}</td>
                    <td className="r">{p.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card paycard">
        <div className="card-head"><h2>{t("paidIn")}</h2></div>
        <div className="card-body">
          <input type="hidden" name="fee_mode" value={feeMode} />
          <div className="row">
            <div className="field">
              <label htmlFor="fee_mode">{t("courierFee")}</label>
              <select id="fee_mode" value={feeMode} onChange={(e) => { setFeeMode(e.target.value as typeof feeMode); setReceived(null); }}>
                <option value="DEDUCTED">{t("keptBack")}</option>
                <option value="BILLED">{t("billedLater")}</option>
              </select>
              <span className="hint">{feeMode === "BILLED"
                ? t("billedHint")
                : t("usualHint")}</span>
            </div>
            {feeMode === "DEDUCTED" && (
            <div className="field">
              <label htmlFor="fee">{t("feeKept")}</label>
              <MoneyInput id="fee" name="fee" min="0" placeholder="0" value={fee}
                onChange={(e) => { setFee(e.target.value); setReceived(null); }} />
              <span className="hint">{t("bookedTo")}</span>
            </div>
            )}
            <div className="field">
              <label htmlFor="received">{t("moneyReceived")}</label>
              <MoneyInput id="received" name="received" min="0" value={received ?? String(receivedN)}
                onChange={(e) => setReceived(e.target.value)} />
              <span className="hint">{t("whatArrived")}</span>
            </div>
          </div>
          <dl className="cod-remit-sum">
            <div><dt>{t("heldBy")}</dt><dd>{fmt(held)}</dd></div>
            {collecting > 0 && <div><dt>{t("collectedWith")}</dt><dd>{fmt(collecting)}</dd></div>}
            <div><dt>{t("receivedAndFee")}</dt><dd>{fmt(receivedN + feeN)}</dd></div>
            <div className={left < 0 ? "bad" : undefined}><dt>{left < 0 ? t("moreThanHolds") : t("stillWith")}</dt><dd><strong>{fmt(Math.abs(left))}</strong></dd></div>
          </dl>
        </div>
      </section>

      <div className="actions form-commit">
        {left < 0 && <span className="commit-hint" role="status">{t("tickParcels")}</span>}
        <button type="submit" disabled={pending || receivedN + feeN <= 0 || left < -0.005}>
          {pending ? t("posting") : t("post", { amount: fmt(receivedN) })}
        </button>
      </div>
    </form>
  );
}
