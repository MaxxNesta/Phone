"use client";

import { useEffect, useState } from "react";
import { HelpHint } from "./help-hint";
import { CircleSlash, Clock, FileText, Hash, Wallet } from "lucide-react";
import { PerUnitField, SpreadField, perUnit, perUnitTotal, postedSpread, type Spread } from "./spread-field";
import type { Carried } from "@/lib/pack-split";
import { MoneyInput } from "./money-input";

type Partner = { id: string; code?: string | null; name: string };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const fmtQty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * The courier's charge for bringing these goods in, on the receipt itself.
 * Starts on "bill comes later", which posts nothing here: the charge is
 * spread once the receipt is posted. On, it posts with the
 * receipt — Dr Carriage Inward / Cr Payable (Other) under the courier, then
 * spread onto the items — so they arrive at what they really cost.
 */
export function CarriageSection({ couriers, goods, base, onBlocked, paidFrom = [] }: {
  couriers: Partner[];
  /** Everything on the receipt in pieces, every product, not only phones with an IMEI. */
  goods: Carried[]; base: string; onBlocked: (why: string | null) => void;
  /** Cash and bank accounts, for a charge paid on the spot. */
  paidFrom?: { id: string; label: string }[];
}) {
  // The question the receiver can answer: is there a courier charge, and is its bill here?
  // Starts on "comes later" (owner, 2026-11-22): charges are usually spread after
  // the receipt posts, by Record carriage inward or a full landed cost.
  const [mode, setMode] = useState<"none" | "now" | "later">("later");
  const on = mode === "now";
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<Spread>("EQUAL");
  // "" = owed to the courier, paid later; otherwise the account it was paid from now.
  const [payment, setPayment] = useState("");
  const value = Number(amount) || 0;
  const units = goods.reduce((n, g) => n + g.qty, 0);
  const [picked, setPicked] = useState<string | null>(null);
  const per = perUnit(goods, picked);
  const total = method === "PER" ? perUnitTotal(goods, per.uomId, value) : value;
  const each = goods.some((g) => g.packs.length > 0) ? per.code ?? "piece" : null;
  const paidNow = payment !== "";

  // Said with the way out, so nobody is left guessing why Post is greyed out.
  const why = !on ? null
    : !(value > 0) ? "Carriage inward is set to “Bill is here now” but has no amount. Type the courier’s charge, or choose “Bill comes later” (record it after posting) or “No charge”."
    : units === 0 ? "There is nothing to spread the courier’s charge onto: no item on this receipt has a quantity. Add the items that arrived with a quantity above 0, or choose “Bill comes later” and record it with Record carriage inward once the goods are in."
    : null;
  useEffect(() => { onBlocked(why); }, [why, onBlocked]);

  return (
    <section className={`card carriage${on ? " on" : ""}`}>
      <input type="hidden" name="carriage_on" value={on ? "1" : ""} />
      <input type="hidden" name="carriage_paid" value={paidNow ? "1" : ""} />
      <input type="hidden" name="carriage_paid_from" value={payment} />
      <input type="hidden" name="carriage_amount" value={total > 0 ? String(method === "PER" && per.uomId ? value : total) : ""} />
      <input type="hidden" name="carriage_per_uom" value={method === "PER" ? per.uomId : ""} />
      <input type="hidden" name="carriage_method" value={postedSpread(method)} />
      <div className="carriage-head receive-row">
        <span className="receive-q" id="carriage-q">Carriage inward for these goods? <HelpHint label="What carriage inward covers">Carriage inward is everything paid to a third party to bring these goods in: the car or driver fee, and any freight, customs and clearance the forwarder handles and bills as one amount. It is added to the items’ cost and reaches cost of sales only as each item sells.</HelpHint></span>
        <div className="segmented" role="radiogroup" aria-labelledby="carriage-q">
          {([
            ["none", <CircleSlash key="i" size={16} aria-hidden="true" />, "No charge"],
            ["now", <FileText key="i" size={16} aria-hidden="true" />, "Bill is here now"],
            ["later", <Clock key="i" size={16} aria-hidden="true" />, "Bill comes later"],
          ] as const).map(([key, icon, title]) => (
            <button key={key} type="button" role="radio" aria-checked={mode === key}
              className={`seg${mode === key ? " on" : ""}`} onClick={() => setMode(key)}>
              {icon} {title}
            </button>
          ))}
        </div>
      </div>
      {mode === "later" && (
        <p className="receive-explain carriage-later">
          Post the receipt as it is. When the courier&rsquo;s bill arrives, open this receipt and choose
          <strong> Record carriage inward</strong>, or <strong>Add landed cost</strong> for duty, freight and other import bills; the charges are added to these items then.
        </p>
      )}

      {on && (
        <div className="card-body carriage-body">
          <div className="doc-fields">
            <SpreadField id="carriage_method" value={method} onChange={setMethod} />
            {method === "PER" && <PerUnitField id="carriage_per" goods={goods} value={per.uomId} onChange={setPicked} />}
            <div className="field">
              <label htmlFor="carriage_amount"><Hash size={13} aria-hidden="true" />{method === "PER" ? `Per ${each ?? "item"} (${base})` : `Total charge (${base})`}</label>
              <MoneyInput id="carriage_amount" min="0"
                value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={method === "PER" ? "e.g. 45000" : "e.g. 900000"} />
            </div>
            <div className="field">
              <label htmlFor="carriage_payment"><Wallet size={13} aria-hidden="true" />Payment</label>
              <select id="carriage_payment" value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option value="">Pay later · owed to courier</option>
                {paidFrom.map((a) => <option key={a.id} value={a.id}>Paid now · {a.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="carriage_reference"><Hash size={13} aria-hidden="true" />Slip no.</label>
              <input id="carriage_reference" name="carriage_reference" type="text" placeholder="Optional" />
            </div>
          </div>
          {/* One line: each item's share, and where the money goes. */}
          <p className="carriage-note">
            {value > 0 && units > 0 && <>{method === "PER"
              ? <><strong>{fmt(value)}</strong> × {fmtQty(per.count)} {each ?? (units === 1 ? "item" : "items")} = <strong>{fmt(total)}</strong></>
              : units === 1 ? <>All <strong>{fmt(value)}</strong> on the one item</>
              : method === "EQUAL" ? <>{fmt(value)} ÷ {fmtQty(units)} items = <strong>{fmt(value / units)}</strong> each</>
              : <>{fmt(value)} shared across {fmtQty(units)} items by what each {method === "WEIGHT" ? "weighs" : "cost"}</>} · </>}
            <span className="carriage-posts">{paidNow
              ? "Paid from the till now; nothing is owed."
              : "Owed to the courier until paid from Payables → Couriers."}</span>
          </p>
        </div>
      )}
    </section>
  );
}
